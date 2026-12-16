// 设置加密 key 的读取/重建逻辑 —— 纯 Node 模块，Electron 主进程只注入
// safeStorage 与 userData 路径。抽出来是为了 R5-09：ENOENT 重建 vs 读取/
// 解密失败保留原文件的判定必须有自动化护栏。
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { readFileSync as fsReadFileSync, writeFileSync as fsWriteFileSync } from 'node:fs';

export const SETTINGS_KEY_FILE = 'settings-key.bin';

/** 读取/解密 key 文件失败的错误分类：仅 ENOENT 允许重建，其余一律保留原文件。 */
export function classifySettingsKeyReadError(err) {
  const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined;
  return code === 'ENOENT' ? 'missing' : 'unreadable';
}

/** 32 字节设置加密 key（base64）。返回 { key, reason }：
 *  - 'ok'：key 有效（读取或新建）
 *  - 'unavailable'：无 OS 安全存储（safeStorage 不可用）→ 调用方可退回明文
 *  - 'read-failed'：key 文件存在但读取/解密失败 → 保留原文件，禁止重建
 *  - 'write-failed'：新建 key 落盘失败
 *  只有 'unavailable' / 'write-failed' 允许明文回退；'read-failed' 时 child
 *  若发现既有加密设置必须备份而非覆盖（R5-01）。 */
export async function loadOrCreateSettingsKey({
  safeStorage,
  userDataDir,
  platform = process.platform,
  readFileSync = fsReadFileSync,
  writeFileSync = fsWriteFileSync,
  randomBytes: makeRandomBytes = randomBytes,
  log = console,
}) {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    return { key: null, reason: 'unavailable' };
  }
  if (platform === 'linux') {
    // 诊断用:basic_text = 没有真钥匙串(值只是混淆,谈不上安全);
    // gnome_libsecret / kwallet* 才是真 OS 密钥库。
    log.log(`[main] 安全存储后端: ${safeStorage.getSelectedStorageBackend()}`);
  }
  const keyFile = path.join(userDataDir, SETTINGS_KEY_FILE);
  try {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(readFileSync(keyFile));
    if (shouldReEncrypt) {
      // 系统换了 key 或升了安全等级 → 用新 key 重包一次(失败不影响本次启动)
      try {
        writeFileSync(keyFile, await safeStorage.encryptStringAsync(result), { mode: 0o600 });
      } catch (err) {
        log.error(`[main] 设置 key 重加密失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { key: result, reason: 'ok' };
  } catch (err) {
    // R4-31:仅「密钥文件不存在」(ENOENT)才重建。EACCES/EIO 等瞬时读错误或解密失败
    // 一律保留原文件 —— 重建会覆盖旧 key,让既有设置永久解不开。
    if (classifySettingsKeyReadError(err) === 'unreadable') {
      log.error(
        `[main] 读取或解密设置 key 失败(保留原文件,不重建): ${err instanceof Error ? err.message : String(err)}`,
      );
      return { key: null, reason: 'read-failed' };
    }
  }
  const keyB64 = makeRandomBytes(32).toString('base64');
  try {
    writeFileSync(keyFile, await safeStorage.encryptStringAsync(keyB64), { mode: 0o600 });
  } catch (err) {
    log.error(`[main] 设置加密 key 落盘失败: ${err instanceof Error ? err.message : String(err)}`);
    return { key: null, reason: 'write-failed' }; // 不阻断启动:child 会退回明文并告警
  }
  return { key: keyB64, reason: 'ok' };
}
