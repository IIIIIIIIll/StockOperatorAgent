// Electron main process (plain JS, zero TS imports; package.json type=module).
//
// Architecture: the Node backend runs in a self-spawned child
// (desktop/child.mjs) launched as ELECTRON_RUN_AS_NODE=1 with
// --experimental-strip-types (flag passed via argv, not env writes). Reason:
// the backend imports TS sources (src/store-node.ts), and whether the Electron
// main process can consume that flag is unproven — so the main process stays
// dependency-free of TS and merely relays IPC between renderer and child.
//
// Lifecycle: spawn child -> wait ready (port + settings) -> create window
// loading http://127.0.0.1:<port>/ ; window-all-closed (non-darwin) -> send
// shutdown -> child flushes + exits -> app.quit(); 3s SIGKILL fallback;
// unexpected child exit -> console.error + app.quit(). macOS: closing the
// window keeps app + backend child alive so dock 'activate' can re-create the
// window instantly; Cmd+Q takes the child down via 'before-quit'.
// Single instance: requestSingleInstanceLock() runs at import time, before any
// mkdir/spawn. A second launch quits immediately; the running instance focuses
// its window on 'second-instance'. Without the lock, two children would each
// hold an independent in-memory mirror and race whole-file rewrites of the
// same userData <ticker>.json / meta.json (lost updates + torn-write window).
//
// Run: first `cd app && npx expo export --platform web` to build dist, then
// `cd desktop && npm start`.
//
// IPC:
//   renderer -> main: invoke 'desktop:store-init' -> snapshot
//                     invoke 'desktop:store-op' (op, args) -> ack
//                     invoke 'desktop:settings-save-async' (json) -> cache + child
//                     sendSync 'desktop:settings-load' -> cached settings
//                     (load is cold-path only; save is async — sendSync in
//                     React event handlers intermittently deadlocks, see
//                     app/lib/desktopBridge.ts header)
//   main -> child: {type:'op', id, op, args} | {type:'snapshot', id}
//                  | {type:'settings-save', json} | {type:'settings-key', key}
//                  | {type:'shutdown'}
//   child -> main: {type:'ready', port, settings} | {type:'ack', id}
//                  | {type:'snapshot', id, snapshot} | {type:'settings-saved'}
//                  | {type:'settings-key-request'} | {type:'error', id?, message}

import { app, BrowserWindow, ipcMain, safeStorage } from 'electron';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHILD_PATH = fileURLToPath(new URL('./child.mjs', import.meta.url));
const PRELOAD_PATH = fileURLToPath(new URL('./preload.cjs', import.meta.url));
const CHILD_READY_TIMEOUT_MS = 15000;
const CHILD_KILL_GRACE_MS = 3000;
const QUIT_FALLBACK_MS = 5000;

// The 5 store mutators the renderer may forward (renderer input is not
// trusted: anything else is rejected before reaching the child).
const STORE_OPS = new Set([
  'putStock',
  'addDatas',
  'addPerformanceReports',
  'replaceDatas',
  'setMeta',
]);

let child = null;
let childPort = null; // backend HTTP port, filled on ready
let settingsCache = null; // settings JSON text, sendSync-served from cache
let onChildReady = null; // pending waitChildReady resolver
let quitting = false;
let msgId = 0;
const pendingOps = new Map(); // op id -> {resolve, reject}
const pendingSnapshots = new Map(); // snapshot id -> {resolve, reject}
const pendingSettings = new Map(); // settings-save id -> {resolve, reject}
let mainWindow = null; // BrowserWindow ref; focused by 'second-instance' below
// 设置加密 key(base64)。落盘时由 safeStorage(Keychain/DPAPI/libsecret) 封装 ——
// 明文设置文件从此只有回环的 child 能看到明文。null = 本平台无安全存储。
let settingsKeyB64 = null;

/** 32 字节设置加密 key:优先读 OS 安全存储封装的 <userData>/settings-key.bin,
 *  不存在(ENOENT)则生成。其他读取/解密错误保留原文件并返回 null,不覆盖旧 key。
 *  可直接返回内存里的 base64 —— 只有密文会落到磁盘。
 *  用异步 API(Electron 45 起 isEncryptionAvailable/encryptString/decryptString
 *  均已 deprecated)。 */
async function loadOrCreateSettingsKey() {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return null;
  if (process.platform === 'linux') {
    // 诊断用:basic_text = 没有真钥匙串(值只是混淆,谈不上安全);
    // gnome_libsecret / kwallet* 才是真 OS 密钥库。
    console.log(`[main] 安全存储后端: ${safeStorage.getSelectedStorageBackend()}`);
  }
  const keyFile = path.join(app.getPath('userData'), 'settings-key.bin');
  try {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(readFileSync(keyFile));
    if (shouldReEncrypt) {
      // 系统换了 key 或升了安全等级 → 用新 key 重包一次(失败不影响本次启动)
      try {
        writeFileSync(keyFile, await safeStorage.encryptStringAsync(result), { mode: 0o600 });
      } catch (err) {
        console.error(`[main] 设置 key 重加密失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return result;
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined;
    // R4-31:仅「密钥文件不存在」(ENOENT)才重建。EACCES/EIO 等瞬时读错误或解密失败
    // 一律保留原文件并返回 null —— 重建会覆盖旧 key,让既有设置永久解不开。
    if (code !== 'ENOENT') {
      console.error(
        `[main] 读取或解密设置 key 失败(保留原文件,不重建): ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }
  const keyB64 = randomBytes(32).toString('base64');
  try {
    writeFileSync(keyFile, await safeStorage.encryptStringAsync(keyB64), { mode: 0o600 });
  } catch (err) {
    console.error(`[main] 设置加密 key 落盘失败: ${err instanceof Error ? err.message : String(err)}`);
    return null; // 不阻断启动:child 会退回明文并告警
  }
  return keyB64;
}

// --- single instance ---------------------------------------------------------
// Module scope = before whenReady/mkdir/spawn ever run (Electron standard
// pattern). The loser quits without creating dirs or spawning a child.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function nextId() {
  msgId += 1;
  return msgId;
}

function sendChild(msg) {
  if (child && child.connected) {
    try {
      child.send(msg);
    } catch {
      /* channel closing — ignore */
    }
  }
}

// --- child lifecycle -------------------------------------------------------

function spawnChild(storeDir, settingsDir, logDir) {
  child = spawn(
    process.execPath,
    [
      '--experimental-strip-types',
      CHILD_PATH,
      '--store-dir',
      storeDir,
      '--settings-dir',
      settingsDir,
      '--log-dir',
      logDir,
    ],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  child.stdout.on('data', (d) => process.stdout.write(`[child] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[child] ${d}`));

  child.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'ready': {
        childPort = msg.port;
        settingsCache = msg.settings;
        console.log(`[main] child ready: http://127.0.0.1:${childPort}`);
        if (onChildReady) {
          onChildReady();
          onChildReady = null;
        }
        break;
      }
      case 'settings-key-request': {
        // child 不自己保管钥匙:每次启动向主进程要一次(safeStorage 只能在主进程用)
        sendChild({ type: 'settings-key', key: settingsKeyB64 });
        break;
      }
      case 'ack': {
        const p = pendingOps.get(msg.id);
        if (p) {
          pendingOps.delete(msg.id);
          p.resolve();
        }
        break;
      }
      case 'snapshot': {
        const p = pendingSnapshots.get(msg.id);
        if (p) {
          pendingSnapshots.delete(msg.id);
          p.resolve(msg.snapshot);
        }
        break;
      }
      case 'error': {
        const p =
          pendingOps.get(msg.id) ?? pendingSnapshots.get(msg.id) ?? pendingSettings.get(msg.id);
        if (p) {
          pendingOps.delete(msg.id);
          pendingSnapshots.delete(msg.id);
          pendingSettings.delete(msg.id);
          p.reject(new Error(msg.message));
        } else {
          console.error(`[child] ${msg.message}`);
        }
        break;
      }
      case 'settings-saved': {
        // S6-2:只有 child 真正写盘后 renderer 的 invoke 才 resolve
        const p = pendingSettings.get(msg.id);
        if (p) {
          pendingSettings.delete(msg.id);
          p.resolve(true);
        }
        break;
      }
      default:
        break;
    }
  });

  child.on('exit', (code, signal) => {
    console.log(`[main] child exited (code=${code}, signal=${signal})`);
    child = null;
    const err = new Error('backend child exited');
    for (const [, p] of pendingOps) p.reject(err);
    pendingOps.clear();
    for (const [, p] of pendingSnapshots) p.reject(err);
    pendingSnapshots.clear();
    for (const [, p] of pendingSettings) p.reject(err);
    pendingSettings.clear();
    if (!quitting) console.error('[main] child exited unexpectedly — quitting');
    app.quit();
  });

  child.on('error', (err) => {
    console.error('[main] child spawn error:', err);
    app.quit();
  });
}

function waitChildReady(timeoutMs) {
  return new Promise((resolve, reject) => {
    if (childPort !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      onChildReady = null;
      reject(new Error(`child not ready within ${timeoutMs}ms`));
    }, timeoutMs);
    onChildReady = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}

// Graceful teardown: ask child to flush + exit, SIGKILL after grace, and never
// leave the app alive without a backend.
function shutdownChild() {
  if (quitting) return;
  quitting = true;
  // S6-5(评审 2026-11-08):已排队/在飞的写先落地再 shutdown —— 旧实现直接发
  // shutdown,渲染层已镜像但未落盘的 mutation 随着 child 退出静默丢失
  // (app/ 里也没有 beforeunload/pagehide 可拦)。上限复用 ready 超时。
  const pendingCount = () => pendingOps.size + pendingSettings.size + pendingSnapshots.size;
  const deadline = Date.now() + CHILD_READY_TIMEOUT_MS;
  const drain = () => {
    if (pendingCount() === 0 || Date.now() >= deadline) {
      console.log(`[main] shutting down backend child (pending=${pendingCount()})`);
      sendChild({ type: 'shutdown' });
      return;
    }
    setTimeout(drain, 25).unref?.();
  };
  drain();
  const killTimer = setTimeout(() => {
    if (child && child.exitCode === null && child.signalCode === null) {
      console.error('[main] child did not exit within 3s; sending SIGKILL');
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }, CHILD_KILL_GRACE_MS);
  killTimer.unref?.();
  const quitTimer = setTimeout(() => {
    console.error('[main] child never exited; quitting anyway');
    app.quit();
  }, QUIT_FALLBACK_MS);
  quitTimer.unref?.();
}

// --- IPC bridge (renderer <-> child) ----------------------------------------

function registerIpc() {
  ipcMain.handle('desktop:store-init', () => {
    if (!child) throw new Error('backend child not running');
    const id = nextId();
    return new Promise((resolve, reject) => {
      pendingSnapshots.set(id, { resolve, reject });
      sendChild({ type: 'snapshot', id });
      const timer = setTimeout(() => {
        if (pendingSnapshots.delete(id)) reject(new Error('snapshot request timed out'));
      }, CHILD_READY_TIMEOUT_MS);
      timer.unref?.();
    });
  });

  ipcMain.handle('desktop:store-op', (_event, op, args) => {
    if (!STORE_OPS.has(op)) throw new Error(`unsupported store op: ${op}`);
    if (!Array.isArray(args)) throw new Error('store-op args must be an array');
    if (!child) throw new Error('backend child not running');
    const id = nextId();
    return new Promise((resolve, reject) => {
      pendingOps.set(id, { resolve, reject });
      sendChild({ type: 'op', id, op, args });
      // Rare IPC loss must surface as an error, never hang the renderer queue.
      const timer = setTimeout(() => {
        if (pendingOps.delete(id)) reject(new Error(`store op timed out: ${op}`));
      }, CHILD_READY_TIMEOUT_MS);
      timer.unref?.();
    });
  });

  ipcMain.on('desktop:settings-load', (event) => {
    event.returnValue = settingsCache;
  });

  // async on purpose: sendSync in renderer event handlers intermittently
  // deadlocks (08-16-desktop-app empirical finding); invoke never blocks.
  ipcMain.handle('desktop:settings-save-async', (_event, json) => {
    const text = typeof json === 'string' ? json : JSON.stringify(json);
    settingsCache = text; // cache first so a subsequent sync load sees it
    // S6-2:旧实现发完就 return true —— child 写盘失败时只在本进程 console.error
    // (error 回包没 id,匹配不到 pending),renderer 的 .catch 永不触发,API key
    // 静默丢失。现带 id 等 ack:落盘成功才 resolve,失败/超时 reject(invoke 是
    // 异步的,不会像 sendSync 那样卡死 renderer)。
    return new Promise((resolve, reject) => {
      const id = nextId();
      pendingSettings.set(id, { resolve, reject });
      try {
        sendChild({ type: 'settings-save', id, json: text });
      } catch (err) {
        pendingSettings.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      const timer = setTimeout(() => {
        if (pendingSettings.delete(id)) reject(new Error('settings save timed out'));
      }, CHILD_READY_TIMEOUT_MS);
      timer.unref?.();
    });
  });
}

// --- window -----------------------------------------------------------------

function createWindow(port) {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // F09:打包版禁用 DevTools(F12/Ctrl+Shift+I 与默认菜单项均失效);
      // 开发运行(app.isPackaged=false)保留,便于调试。
      devTools: !app.isPackaged,
    },
  });
  // Security baseline: the SPA must never navigate away from the app origin
  // and must not open any new windows (only the initial loadURL is allowed).
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Relay renderer console to stdout (packaged app has devtools disabled — F09).
  // Electron 43 emits (event, messageDetails: {level, message, ...}) — the old
  // positional (event, level, message) signature is gone (electron.d.ts).
  win.webContents.on('console-message', (_e, { level, message }) => {
    console.log(`[renderer:${level}] ${message}`);
  });
  win.on('closed', () => {
    mainWindow = null; // let 'second-instance' know the window is gone
  });
  mainWindow = win;
  // P2（评审 2026-11-21）：loadURL 失败（后端还没起、渲染进程崩）此前是「白窗且无痕迹」。
  // 补 catch + did-fail-load，至少给用户一行可读原因。
  const loadFailed = (reason) => {
    void win.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        `<body style="font:14px system-ui;padding:24px;color:#333"><h3>后端未就绪</h3><p>${reason}</p><p>请关闭窗口后重试；若持续失败，查看日志目录。</p></body>`,
      )}`,
    );
  };
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error(`[main] loadURL 失败 code=${code} desc=${desc}`);
    if (!win.isDestroyed()) loadFailed(`加载失败：${desc}（${code}）`);
  });
  void win
    .loadURL(`http://127.0.0.1:${port}/`)
    .catch((err) => {
      console.error(`[main] loadURL 抛错: ${err instanceof Error ? err.message : String(err)}`);
      if (!win.isDestroyed()) loadFailed('无法连接本地服务');
    });
}

// --- app lifecycle -----------------------------------------------------------

app
  .whenReady()
  .then(async () => {
    if (!gotSingleInstanceLock) return; // lock loser: app.quit() already requested — never mkdir/spawn
    const userData = app.getPath('userData');
    const storeDir = path.join(userData, 'store');
    const settingsDir = path.join(userData, 'settings');
    const logDir = path.join(userData, 'logs');
    for (const dir of [storeDir, settingsDir, logDir]) mkdirSync(dir, { recursive: true });

    settingsKeyB64 = await loadOrCreateSettingsKey();
    spawnChild(storeDir, settingsDir, logDir);
    registerIpc();

    try {
      await waitChildReady(CHILD_READY_TIMEOUT_MS);
    } catch (err) {
      console.error(`[main] ${err.message}`);
      if (child) {
        try {
          child.kill();
        } catch {
          /* already gone */
        }
      }
      app.exit(1);
      return;
    }
    createWindow(childPort);
  })
  .catch((err) => {
    // R4-15:启动链抛错必须记日志并退出,否则变成无窗口、无日志的 unhandled rejection。
    console.error(
      `[main] 启动失败: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
    );
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    }
    app.exit(1);
  });

app.on('window-all-closed', () => {
  // macOS keeps the app (and its backend child) alive with no windows so the
  // dock 'activate' below can re-create the window instantly; everywhere else
  // the close of the last window starts the graceful shutdown -> quit path.
  if (process.platform !== 'darwin') shutdownChild();
});

// macOS Cmd+Q must still take the backend down — window close no longer does
// on darwin. Flush + exit the child before the app quits, or it would orphan
// and keep racing userData writes across app restarts. No-op on non-darwin,
// where every quit path already ran shutdownChild (idempotent via `quitting`).
app.on('before-quit', () => {
  if (process.platform === 'darwin') shutdownChild();
});

// macOS: clicking the dock icon re-creates the window if it was closed. The
// child kept running, so childPort is intact and the window loads instantly.
app.on('activate', () => {
  if (mainWindow === null && childPort !== null) createWindow(childPort);
});

// Termination signals: route into the same graceful path (flush + close +
// exit) so kill -TERM / Ctrl+C never loses writes and exits cleanly (0).
// Without this, a process-tree kill takes the child down mid-write and the
// wrapper reports a non-zero exit.
process.on('SIGTERM', () => shutdownChild());
process.on('SIGINT', () => shutdownChild());
