// server.mjs serveStatic 单测(C1:畸形 URL → 400 不崩)+ createAppServer 路由/门禁。
// 隔离纪律(testing.md「no live port」/旧 8-6):
// - 不绑定真实端口:直接取 createAppServer() 的 request listener,用假 req/res 驱动。
// - 不写仓库 app/dist:静态 200/404 用例全部注入 mkdtemp 临时 dist 根。
import { afterAll, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { serveStatic, createAppServer, SEC_HEADERS } from '../app/server.mjs';
import proxies from '../app/lib/proxies.cjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const tempDirs: string[] = [];
function makeTempDist(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'soa-dist-'));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

interface StaticRes {
  calls: Array<{ status: number; body: string; headers?: Record<string, string> }>;
  writeHead(status: number, headers?: Record<string, string>): void;
  destroy?(): void;
  end(body?: unknown): void;
}
function fakeRes(): StaticRes {
  const calls: Array<{ status: number; body: string; headers?: Record<string, string> }> = [];
  return {
    calls,
    writeHead(status: number, headers?: Record<string, string>) {
      // 无 headers 的 writeHead 保持 {status, body} 形状(既有 400 深比较契约)
      calls.push(headers ? { status, body: '', headers } : { status, body: '' });
    },
    destroy() {},
    end(body?: unknown) {
      if (calls.length === 0) calls.push({ status: 200, body: '' });
      calls[calls.length - 1].body = body === undefined ? '' : String(body);
    },
  };
}

interface DispatchResult {
  status: number;
  headers: Record<string, string>;
  body: string;
}
type RequestListener = (req: unknown, res: unknown) => void;
type AppServer = { listeners(event: string): RequestListener[] };

/** 驱动 createAppServer() 的 request listener —— 假 req/res,无真实端口。 */
function dispatch(
  server: AppServer,
  opts: { method?: string; url: string; headers?: Record<string, string>; body?: string },
): Promise<DispatchResult> {
  const handler = server.listeners('request')[0];
  let resolve!: (r: DispatchResult) => void;
  let settled = false;
  const done = new Promise<DispatchResult>((r) => {
    resolve = r;
  });
  const chunks = opts.body ? [Buffer.from(opts.body)] : [];
  const res = {
    headersSent: false,
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: '',
    writeHead(status: number, headers?: Record<string, string>) {
      res.headersSent = true;
      res.statusCode = status;
      res.headers = headers ?? {};
    },
    write(chunk: unknown) {
      res.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      return true;
    },
    end(chunk?: unknown) {
      if (chunk !== undefined) res.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      if (!settled) {
        settled = true;
        resolve({ status: res.statusCode || 200, headers: res.headers, body: res.body });
      }
    },
    once() {},
    on() {},
    destroy() {
      if (!settled) {
        settled = true;
        resolve({ status: res.statusCode || 0, headers: res.headers, body: res.body });
      }
    },
  };
  const req = {
    method: opts.method ?? 'GET',
    url: opts.url,
    headers: { host: '127.0.0.1:8090', ...(opts.headers ?? {}) },
    socket: { localAddress: '127.0.0.1' },
    destroyed: false,
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c;
    },
  };
  handler(req, res);
  return done;
}

describe('server.mjs serveStatic(C1 畸形 URL)', () => {
  it('/%ZZ → 400 Bad Request,不抛异常(进程存活)', () => {
    const res = fakeRes();
    expect(() => serveStatic({ url: '/%ZZ' }, res)).not.toThrow();
    expect(res.calls).toEqual([{ status: 400, body: 'Bad Request' }]);
  });

  it('/% → 400(截断百分号序列)', () => {
    const res = fakeRes();
    expect(() => serveStatic({ url: '/%' }, res)).not.toThrow();
    expect(res.calls[0].status).toBe(400);
  });

  it('/%E0%A4%A → 400(不完整 UTF-8 序列)', () => {
    const res = fakeRes();
    expect(() => serveStatic({ url: '/%E0%A4%A' }, res)).not.toThrow();
    expect(res.calls[0].status).toBe(400);
  });

  it('F28:双重编码点段逃逸到兄弟 distX 目录 → 403(裸 startsWith 前缀误放行)', () => {
    // '/..%2f..%2f…':URL 解析器不把含 %2f 的段当点段归一化,decodeURIComponent
    // 后得 '/../../distX-etc/passwd' → path.join 归一到 DIST 兄弟目录;旧
    // startsWith(DIST) 与 '/a/distX/…' 共享 '/a/dist' 字符串前缀 → 误放行,
    // 锚定 DIST+sep 后 403。(纯 '%2e' 点段会被 URL 归一化,不构成逃逸。)
    const res = fakeRes();
    serveStatic({ url: '/..%2f..%2fdistX-etc/passwd' }, res, makeTempDist());
    expect(res.calls).toEqual([{ status: 403, body: 'Forbidden' }]);
  });

  // S7-5(评审 2026-11-08):旧用例 `it.skipIf(existsSync(index.html))` —— 只要本机
  // 有真实 expo export 产物就永远跳过,等于这条回归门在开发者机器上不存在。
  // 现注入临时 dist 根,两条分支在任何环境都真跑。
  it('fallback 缺文件 → 404 带安全头而非 destroy 半截连接', () => {
    const emptyDist = makeTempDist();
    // 08-29 CI 实证:旧实现 fallback 缺文件时 createReadStream 异步 error →
    // res.destroy(),客户端 fetch 收 UND_ERR_SOCKET: other side closed。
    const res = fakeRes();
    serveStatic({ url: '/__soa-missing-404-probe__' }, res, emptyDist);
    expect(res.calls).toHaveLength(1); // 必有响应:destroy 旧路径会留下空记录
    expect(res.calls[0].status).toBe(404);
    const h = res.calls[0].headers ?? {};
    expect(h['Content-Security-Policy']).toContain("default-src 'self'");
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(res.calls[0].body).toBe('Not Found');
  });

  it('同一入口:dist 里有 index.html 时走 200(不依赖真实 expo export 产物)', () => {
    const filledDist = makeTempDist({ 'index.html': '<!doctype html><html><body>fixture</body></html>' });
    const res = fakeRes();
    serveStatic({ url: '/__soa-spa-fallback-probe__' }, res, filledDist);
    expect(res.calls[0].status).toBe(200); // SPA fallback 命中
    expect(res.calls[0].headers?.['Cache-Control']).toBe('no-cache');
  });

  it('S5:静态 200 响应带 CSP/nosniff/cache 头(index.html no-cache)', () => {
    const filledDist = makeTempDist({ 'index.html': '<!doctype html><html><body>fixture</body></html>' });
    const res = fakeRes();
    serveStatic({ url: '/index.html' }, res, filledDist);
    expect(res.calls[0].status).toBe(200);
    const h = res.calls[0].headers ?? {};
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['Cache-Control']).toBe('no-cache');
    expect(h['Content-Security-Policy']).toContain("default-src 'self'");
    expect(h['Content-Security-Policy']).toContain("connect-src 'self' https:");
    // 与 proxies.cjs SEC_HEADERS 同值防漂移:frame-ancestors 'self'(clickjacking)
    expect(h['Content-Security-Policy']).toContain("frame-ancestors 'self'");
  });
});

describe('server.mjs S2(代理端点 Origin 允许列表)', () => {
  it('跨站 Origin → 403 且零 CORS 头;同站 Origin → 放行到路由;Origin:null → 403(R4-16)', async () => {
    const server = createAppServer({ host: '127.0.0.1' }) as unknown as AppServer;
    // 跨站(带 Origin)→ 403,无 access-control-allow-origin(读不到响应)
    const cross = await dispatch(server, {
      method: 'POST',
      url: '/llm-proxy/chat/completions',
      headers: { origin: 'http://evil.example' },
      body: '{}',
    });
    expect(cross.status).toBe(403);
    expect(cross.headers['access-control-allow-origin']).toBeUndefined();
    expect(cross.body).toBe('Forbidden');

    // 同站 Origin → 进入 llm-proxy 路由(body 非法 JSON → 502,而非 403)
    const same = await dispatch(server, {
      method: 'POST',
      url: '/llm-proxy/chat/completions',
      headers: { origin: 'http://127.0.0.1:8090' },
      body: 'not-json',
    });
    expect(same.status).toBe(502);

    // R4-16:Origin: null(沙箱 iframe)→ 403,不再放行到路由
    const nul = await dispatch(server, {
      method: 'POST',
      url: '/llm-proxy/chat/completions',
      headers: { origin: 'null' },
      body: 'not-json',
    });
    expect(nul.status).toBe(403);
    expect(nul.body).toBe('Forbidden');
  });

  it('无 Origin 的 GET 简单请求不受 Origin 门控(落到路由/静态面,非 403)', async () => {
    const server = createAppServer({ host: '127.0.0.1' }) as unknown as AppServer;
    // GET /web-search 无 Origin(script/img 等简单请求形态)→ 非 403(空 q → 400)
    const get = await dispatch(server, { method: 'GET', url: '/web-search?q=' });
    expect(get.status).not.toBe(403);
    expect(get.status).toBe(400);
    // 无 Origin 的 GET /llm-proxy/…(简单请求)不被门控(落到静态/SPA 面)
    const getProxy = await dispatch(server, { method: 'GET', url: '/llm-proxy/whatever' });
    expect(getProxy.status).not.toBe(403);
  });

  // CR-53:跨站简单请求带 Sec-Fetch-Site: cross-site → 403(无 Origin 不再放行)。
  it('cross-site Sec-Fetch-Site 的 GET 代理请求 → 403', async () => {
    const server = createAppServer({ host: '127.0.0.1' }) as unknown as AppServer;
    const res = await dispatch(server, {
      method: 'GET',
      url: '/web-search?q=x',
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(res.status).toBe(403);
  });

  // CR-51:安全头单源 —— server.mjs 与 proxies.cjs 引用同一实现(值相等;
  // vitest 的 CJS interop 可能给不同模块副本,故用 toEqual 而非 toBe)。
  it('SEC_HEADERS 与 proxies.cjs 取值一致(单源防漂移)', () => {
    expect(SEC_HEADERS).toEqual(proxies.SEC_HEADERS);
  });
});

describe('server.mjs S6(非回环监听 X-SOA-Token 门)', () => {
  // HOST/SOA_ACCESS_TOKEN 在模块加载期读入(模块级 HOST 常量)——
  // 每次用例 resetModules + stubEnv 后动态 import,取全新模块实例。
  // createAppServer({host}) 选项按**有效监听地址**判定 requireToken(缺省回退
  // 模块级 HOST env),host 选项可经第三参注入。
  async function withFreshServer(
    env: Record<string, string>,
    fn: (server: AppServer) => Promise<void>,
    createOpts: { host?: string } = {},
  ): Promise<void> {
    vi.resetModules();
    vi.stubEnv('HOST', '0.0.0.0');
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const mod = await import('../app/server.mjs');
    const server = mod.createAppServer(createOpts) as unknown as AppServer;
    try {
      await fn(server);
    } finally {
      vi.unstubAllEnvs();
    }
  }

  it('非回环监听 + 未设 token → 代理端点 401(安全默认:宁缺勿开)', async () => {
    await withFreshServer({}, async (server) => {
      const res = await dispatch(server, { method: 'GET', url: '/tdx-collect?ticker=bad' });
      expect(res.status).toBe(401);
      expect(res.body).toContain('X-SOA-Token');
      // 5 个代理端点统一设门:/logs 同样 401
      const logs = await dispatch(server, { method: 'POST', url: '/logs', body: '{}' });
      expect(logs.status).toBe(401);
    });
  });

  it('非回环监听 + X-SOA-Token 缺失/不匹配 → 401;匹配 → 放行到路由', async () => {
    await withFreshServer({ SOA_ACCESS_TOKEN: 'sekrit' }, async (server) => {
      // 头缺失 → 401(裸 Authorization 不算数,见下一条)
      const none = await dispatch(server, { method: 'GET', url: '/tdx-collect?ticker=bad' });
      expect(none.status).toBe(401);

      const bad = await dispatch(server, {
        method: 'GET',
        url: '/tdx-collect?ticker=bad',
        headers: { 'x-soa-token': 'wrong' },
      });
      expect(bad.status).toBe(401);

      // 过门后进路由:非法 ticker → 400(而非 401,证明门已放行)
      const good = await dispatch(server, {
        method: 'GET',
        url: '/tdx-collect?ticker=bad',
        headers: { 'x-soa-token': 'sekrit' },
      });
      expect(good.status).toBe(400);
    });
  });

  it('门不消费 Authorization(LLM 供应商 key 槽位):仅 Bearer 无 X-SOA-Token → 401', async () => {
    await withFreshServer({ SOA_ACCESS_TOKEN: 'sekrit' }, async (server) => {
      // Authorization 头是 /llm-proxy 上游透传的 LLM key,与门头互不干扰:
      // 只有 Authorization、没有 X-SOA-Token → 仍 401
      const authOnly = await dispatch(server, {
        method: 'POST',
        url: '/llm-proxy/chat/completions',
        headers: { authorization: 'Bearer sekrit' },
        body: 'not-json',
      });
      expect(authOnly.status).toBe(401);
      // 双头齐备 → 过门进 llm-proxy 路由(body 非法 JSON → 502,证明门放行且
      // Authorization 透传路径未被门改动)
      const both = await dispatch(server, {
        method: 'POST',
        url: '/llm-proxy/chat/completions',
        headers: { 'x-soa-token': 'sekrit', authorization: 'Bearer llm-key' },
        body: 'not-json',
      });
      expect(both.status).toBe(502);
    });
  });

  it('有效监听地址决定门:createAppServer({host: 127.0.0.1}) 在 HOST=0.0.0.0 env 下不要求 token', async () => {
    await withFreshServer(
      { SOA_ACCESS_TOKEN: 'sekrit' },
      async (server) => {
        // host 选项回环 → 无门:无 token 直接进路由(非法 ticker → 400,而非 401)
        const res = await dispatch(server, { method: 'GET', url: '/tdx-collect?ticker=bad' });
        expect(res.status).toBe(400);
      },
      { host: '127.0.0.1' },
    );
  });

  it('非回环监听:静态面不要求 token(仅代理/日志端点设门)', async () => {
    await withFreshServer({}, async (server) => {
      const res = await dispatch(server, { method: 'GET', url: '/index.html' });
      expect(res.status).not.toBe(401); // 静态/SPA fallback 面,非 401
    });
  });

  it('回环监听(默认)不要求 token:代理端点无 token 直接进路由', async () => {
    // 显式 HOST=127.0.0.1 走 withFreshServer(resetModules + stubEnv 后动态
    // import):不依赖 dev shell 的 ambient HOST(如 HOST=0.0.0.0 导出会使旧
    // 顶层实例 requireToken=true → 误 401)。
    await withFreshServer({ HOST: '127.0.0.1' }, async (server) => {
      const res = await dispatch(server, { method: 'GET', url: '/tdx-collect?ticker=bad' });
      expect(res.status).toBe(400); // 非法 ticker 判定,而非 401
    });
  });

  it('bind host ::1(IPv6 回环)同样不要求 token', async () => {
    await withFreshServer({ HOST: '::1' }, async (server) => {
      const res = await dispatch(server, { method: 'GET', url: '/tdx-collect?ticker=bad' });
      expect(res.status).toBe(400); // 裸 IPv6 回环 bind 串不入门(2026-08-28)
    });
  });
});

// R4-14:unhandledRejection 兜底必须在模块顶层注册 —— desktop/child.mjs 经
// createAppServer() 运行(isMain === false),旧实现只在 if (isMain) 内注册,
// 子进程一崩 main.mjs 直接 app.quit()。用子进程真实验证「非主模块 import 后
// 未处理 rejection 不终止进程且打印堆栈」。
describe('server.mjs R4-14(unhandledRejection 兜底覆盖桌面 child 非主入口)', () => {
  it('isMain === false 的 import 也会捕获未处理 rejection 并继续运行', () => {
    const serverUrl = pathToFileURL(join(REPO_ROOT, 'app', 'server.mjs')).href;
    const script =
      `import(${JSON.stringify(serverUrl)}).then(() => { ` +
      `Promise.reject(new Error('r4-14-sentinel')); ` +
      `setTimeout(() => process.stdout.write('still-alive'), 100); });`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 15_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0); // 旧实现会 unhandled exit 1
    expect(result.stdout).toContain('still-alive');
    expect(result.stderr).toContain('未处理的 Promise rejection');
    expect(result.stderr).toContain('r4-14-sentinel');
  });

  it('测试进程里服务端模块不残留重复监听(多次 resetModules import 只注册一次)', async () => {
    const before = process.listenerCount('unhandledRejection');
    vi.resetModules();
    await import('../app/server.mjs');
    expect(process.listenerCount('unhandledRejection')).toBe(before);
  });
});
