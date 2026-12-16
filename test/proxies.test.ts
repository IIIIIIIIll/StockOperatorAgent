// /llm-proxy + /tdx-collect 共享实现(proxies.cjs,metro dev + 生产 server.mjs
// 双入口)——C2 SSRF 防线 / W2 body 上限 / W4 采集互斥。fetch/collect 注入点
// 为可选参数(house style 无 mock 框架)。
import { describe, expect, it, vi } from 'vitest';
import proxies from '../app/lib/proxies.cjs';
import { yahooMarketOfTicker } from '../src/yahoo/webYahooCollect.ts';

const {
  handleLlmProxy,
  handleTdxCollect,
  handleYahooCollect,
  handleTdxMcp,
  MAX_BODY_BYTES,
  COLLECT_TIMEOUT_MS,
  TDX_MCP_TARGET,
  TDX_MCP_TIMEOUT_MS,
  normalizeBaseUrl,
  isPrivateAddress,
  isFakeIpAddress,
  isPublicHost,
  pinPublicHost,
  isYahooMarket,
} = proxies;

interface FakeRes {
  headersSent: boolean;
  destroyed: boolean;
  calls: Array<{ status: number; body: string; headers?: Record<string, string> }>;
  writeHead(status: number, headers?: Record<string, string>): void;
  write(chunk: unknown): void;
  end(body?: unknown): void;
  destroy(): void;
}
function fakeRes(): FakeRes {
  const calls: Array<{ status: number; body: string; headers?: Record<string, string> }> = [];
  const res = {
    headersSent: false,
    destroyed: false,
    calls,
    writeHead(status: number, headers?: Record<string, string>) {
      res.headersSent = true;
      calls.push(headers ? { status, body: '', headers } : { status, body: '' });
    },
    // R4 流式透传:writeHead 后逐块累积(对齐真实 res.write 语义)
    write(chunk: unknown) {
      const last = calls[calls.length - 1];
      if (last) last.body += String(chunk);
    },
    // body 为 undefined(end() 空参,流式路径)时保留已 write 内容
    end(body?: unknown) {
      if (calls.length === 0) calls.push({ status: 200, body: '' });
      if (body !== undefined) calls[calls.length - 1].body = String(body);
    },
    // S9-1:断连兜底路径用(对齐真实 ServerResponse.destroy)
    destroy() {
      res.destroyed = true;
    },
  };
  return res;
}

/** 可迭代请求体 + headers + url(for-await 消费,对齐 Node IncomingMessage)。 */
function fakeReq(body: string, headers: Record<string, string> = {}, url = '/llm-proxy/chat/completions') {
  const chunks = body ? [Buffer.from(body)] : [];
  const it = (async function* () {
    for (const c of chunks) yield c;
  })();
  return { url, headers, [Symbol.asyncIterator]: () => it };
}

/** F02:两段式请求体——cutAt 为字节偏移,可从多字节字符中间切开(模拟 TCP 分包)。 */
function fakeReqSplit(body: string, cutAt: number, headers: Record<string, string> = {}, url = '/llm-proxy/chat/completions') {
  const buf = Buffer.from(body, 'utf8');
  const chunks = [buf.subarray(0, cutAt), buf.subarray(cutAt)];
  const it = (async function* () {
    for (const c of chunks) yield c;
  })();
  return { url, headers, [Symbol.asyncIterator]: () => it };
}

function fakeUpstream(status = 200) {
  return {
    status,
    headers: { get: (name: string) => (name === 'content-type' ? 'application/json' : null) },
    body: null,
  };
}

describe('proxies.cjs /llm-proxy(W2 body 上限)', () => {
  it('body > 1MB → 413,不转发', async () => {
    const res = fakeRes();
    let called = false;
    await handleLlmProxy(fakeReq('x'.repeat(MAX_BODY_BYTES + 1)), res, async () => {
      called = true;
      return fakeUpstream();
    });
    expect(res.calls[0].status).toBe(413);
    expect(JSON.parse(res.calls[0].body)).toHaveProperty('error');
    expect(called).toBe(false);
  });

  it('body 恰好 1MB → 不 413(纯 x 非法 JSON → 502 解析失败路径)', async () => {
    const res = fakeRes();
    await handleLlmProxy(fakeReq('x'.repeat(MAX_BODY_BYTES)), res, async () => fakeUpstream());
    expect(res.calls[0].status).toBe(502);
  });
});

describe('proxies.cjs /llm-proxy(C2 SSRF)', () => {
  it('scheme 非 http(s) → 400,不转发', async () => {
    for (const base of ['ftp://api.deepseek.com/v1', 'javascript:alert(1)', 'file:///etc/passwd', 'ws://x.com']) {
      const res = fakeRes();
      let called = false;
      await handleLlmProxy(
        fakeReq(JSON.stringify({ base, model: 'm' })),
        res,
        async () => {
          called = true;
          return fakeUpstream();
        },
      );
      expect(res.calls[0].status, base).toBe(400);
      expect(called, base).toBe(false);
    }
  });

  it('含 userinfo → 400', async () => {
    const res = fakeRes();
    let called = false;
    await handleLlmProxy(
      fakeReq(JSON.stringify({ base: 'https://user:pass@api.deepseek.com/v1' })),
      res,
      async () => {
        called = true;
        return fakeUpstream();
      },
    );
    expect(res.calls[0].status).toBe(400);
    expect(called).toBe(false);
  });

  it('fake-IP 占位段(198.18/15)放行:本机 fake-ip 代理环境下 LLM 端点不再被误拦', async () => {
    // 2026-11-04 实证:Clash fake-ip 把 ark.cn-beijing.volces.com 解成 198.18.18.50,
    // 旧逻辑当保留段拒发 → 用户侧看到「认证失败 HTTP 403」但请求未出本机。
    const res = fakeRes();
    const targets: string[] = [];
    await handleLlmProxy(
      fakeReq(JSON.stringify({ base: 'https://198.18.18.50/v1', model: 'm' })),
      res,
      async (url: string) => {
        targets.push(url);
        return fakeUpstream();
      },
    );
    expect(res.calls[0].status).toBe(200);
    expect(targets).toEqual(['https://198.18.18.50/v1/chat/completions']);
  });

  it('isFakeIpAddress:仅 198.18/15(含 IPv4-mapped 形),其余仍按私网规则判定', () => {
    for (const ip of ['198.18.0.1', '198.19.255.255', '::ffff:198.18.18.50']) {
      expect(isFakeIpAddress(ip), ip).toBe(true);
    }
    for (const ip of ['198.17.255.255', '198.20.0.1', '10.0.0.5', '127.0.0.1', '::1', '8.8.8.8']) {
      expect(isFakeIpAddress(ip), ip).toBe(false);
    }
    // 私网黑名单本身不变(fake-IP 只在 pin 环节豁免)
    expect(isPrivateAddress('198.18.18.50')).toBe(true);
    expect(isPrivateAddress('10.0.0.5')).toBe(true);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
  });

  // R-25:hex 形 IPv4-mapped 必须与 dotted 形同判(::ffff:c612:1232 = 198.18.18.50)
  it('isFakeIpAddress:hex 形 IPv4-mapped 与 dotted 形等价', () => {
    expect(isFakeIpAddress('::ffff:c612:1232')).toBe(true); // 198.18.18.50
    expect(isFakeIpAddress('::ffff:c613:0a01')).toBe(true); // 198.19.10.1
    expect(isFakeIpAddress('0:0:0:0:0:ffff:198.18.18.50')).toBe(true);
    expect(isFakeIpAddress('::ffff:2606:4700')).toBe(false); // 38.6.71.0(公网,非 fake)
    expect(isFakeIpAddress('::c612:1232')).toBe(true); // compatible 形亦归一
    // 私网判定同一把尺子:hex 形 mapped 到 127.0.0.1 仍是私网
    expect(isPrivateAddress('::ffff:7f00:1')).toBe(true);
    expect(isPrivateAddress('::ffff:c612:1232')).toBe(true); // 198.18/15 在 IPv4 黑名单里
  });

  // R-26:pinPublicHost 的 lookup 可注入 —— PRD「混合应答按最严」终于有测试
  it('pinPublicHost:混合应答按最严(fake-IP 放行、真私网拒发)', async () => {
    const u = new URL('https://ark.example.com/api/v3');
    const lookupOf = (addresses: string[]) => async () => addresses.map((address) => ({ address, family: 4 }));

    // 全公网 → 放行
    expect(await pinPublicHost(u, lookupOf(['38.6.71.1']))).not.toBeNull();
    // fake-IP + 公网 → 放行(占位地址不提供目的地信息)
    expect(await pinPublicHost(u, lookupOf(['198.18.18.50', '38.6.71.1']))).not.toBeNull();
    // fake-IP(hex 形) + 公网 → 同样放行
    expect(await pinPublicHost(u, lookupOf(['::ffff:c612:1232', '38.6.71.1']))).not.toBeNull();
    // 混入真私网 → 按最严拒发
    expect(await pinPublicHost(u, lookupOf(['38.6.71.1', '10.0.0.5']))).toBeNull();
    expect(await pinPublicHost(u, lookupOf(['198.18.18.50', '127.0.0.1']))).toBeNull();
    // 空应答 / 解析失败 → 拒发
    expect(await pinPublicHost(u, lookupOf([]))).toBeNull();
    expect(
      await pinPublicHost(u, async () => {
        throw new Error('ENOTFOUND');
      }),
    ).toBeNull();
  });

  it('内网/环回/链路本地 host → 403,不转发(含 DNS 解析后内网)', async () => {
    const bases = [
      'http://127.0.0.1:11434/v1',
      'http://localhost:11434/v1',
      'http://10.0.0.5/v1',
      'http://172.16.0.1/v1',
      'http://172.31.255.255/v1',
      'http://192.168.1.10/v1',
      'http://169.254.169.254/latest/meta-data',
      'http://0.0.0.0:8080/v1',
    ];
    for (const base of bases) {
      const res = fakeRes();
      let called = false;
      await handleLlmProxy(
        fakeReq(JSON.stringify({ base, model: 'm' })),
        res,
        async () => {
          called = true;
          return fakeUpstream();
        },
      );
      expect(res.calls[0].status, base).toBe(403);
      expect(called, base).toBe(false);
    }
  });

  it('公网目标放行:X-LLM-Base 头优先于 body.base,转发路径正确,base 不进 payload', async () => {
    const res = fakeRes();
    const targets: string[] = [];
    let sentBody = '';
    await handleLlmProxy(
      fakeReq(JSON.stringify({ base: 'https://1.2.3.4/v1', model: 'm', messages: [] }), {
        'x-llm-base': 'https://8.8.8.8/v1',
      }),
      res,
      async (url: string, init?: unknown) => {
        targets.push(url);
        sentBody = (init as { body?: string } | undefined)?.body ?? '';
        return fakeUpstream();
      },
    );
    expect(res.calls[0].status).toBe(200);
    expect(targets).toEqual(['https://8.8.8.8/v1/chat/completions']);
    expect(JSON.parse(sentBody)).not.toHaveProperty('base');
  });

  it('无头时用 body.base(公网);base 尾斜杠不产生双斜杠', async () => {
    const res = fakeRes();
    const targets: string[] = [];
    await handleLlmProxy(
      fakeReq(JSON.stringify({ base: 'https://8.8.8.8/v1/', model: 'm' })),
      res,
      async (url: string) => {
        targets.push(url);
        return fakeUpstream();
      },
    );
    expect(res.calls[0].status).toBe(200);
    expect(targets).toEqual(['https://8.8.8.8/v1/chat/completions']);
  });

  it('F02 两段式请求体:CJK 多字节字符跨块边界 → 转发内容完整(逐块拼接会乱码)', async () => {
    const res = fakeRes();
    const content = '分析 你好世界 股票走势';
    const body = JSON.stringify({ base: 'https://8.8.8.8/v1', messages: [{ role: 'user', content }] });
    // 从「好」的第二字节切开:UTF-8 单字 3 字节,indexOf 是字符下标,前缀字节数
    // 即「好」首字节偏移,+1 落到其中间
    const cutAt = Buffer.byteLength(body.slice(0, body.indexOf('好'))) + 1;
    let sentBody = '';
    await handleLlmProxy(
      fakeReqSplit(body, cutAt),
      res,
      async (_url: string, init?: unknown) => {
        sentBody = (init as { body?: string } | undefined)?.body ?? '';
        return fakeUpstream();
      },
    );
    expect(res.calls[0].status).toBe(200);
    const forwarded = JSON.parse(sentBody) as { messages: Array<{ content: string }> };
    expect(forwarded.messages[0].content).toBe(content); // CJK 完整往返
  });

  it('S3:重定向目标内网(302 → 127.0.0.1)→ 502 拒发,不跟随', async () => {
    const res = fakeRes();
    const targets: string[] = [];
    await handleLlmProxy(
      fakeReq(JSON.stringify({ base: 'https://8.8.8.8/v1', model: 'm' })),
      res,
      async (url: string) => {
        targets.push(url);
        return {
          status: 302,
          headers: { get: (name: string) => (name === 'location' ? 'http://127.0.0.1:11434/v1/chat' : null) },
          body: null,
        } as Response;
      },
    );
    expect(res.calls[0].status).toBe(502);
    expect(res.calls[0].body).toContain('重定向目标被拒');
    expect(targets).toHaveLength(1); // 未跟随到内网
  });

  it('M2:3xx → redirect:manual + 公网目标手动跟随(单跳,302 → 200);跨 origin 剥离 Authorization', async () => {
    const res = fakeRes();
    const redirects: Array<string | undefined> = [];
    const auths: Array<string | undefined> = [];
    let calls = 0;
    await handleLlmProxy(
      fakeReq(JSON.stringify({ base: 'https://8.8.8.8/v1', model: 'm' }), { authorization: 'Bearer secret-key' }),
      res,
      async (_url: string, init?: unknown) => {
        calls += 1;
        const initObj = init as { redirect?: string; headers?: Record<string, string> } | undefined;
        redirects.push(initObj?.redirect);
        auths.push(initObj?.headers?.Authorization);
        if (calls === 1) {
          return {
            status: 302,
            headers: { get: (name: string) => (name === 'location' ? 'https://9.9.9.9/v1/chat' : null) },
            body: null,
          } as Response;
        }
        return fakeUpstream();
      },
    );
    expect(res.calls[0].status).toBe(200);
    expect(calls).toBe(2);
    expect(redirects).toEqual(['manual', 'manual']); // 每跳都禁自动跟随
    // CR-08:首跳带用户 key,跨 origin 跳转必须剥离(否则 key 落到未配置的第三方)
    expect(auths).toEqual(['Bearer secret-key', '']);
  });

  it('M2 补漏:重定向断链(缺 Location/Location 非法/非 http(s))→ 502 JSON,不透传 3xx', async () => {
    const cases: Array<[string, string | null]> = [
      ['缺 Location', null],
      ['Location 非法', 'http://[::1'],
      ['非 http(s) 协议', 'ftp://8.8.8.8/v1/chat'],
    ];
    for (const [name, location] of cases) {
      const res = fakeRes();
      let calls = 0;
      await handleLlmProxy(
        fakeReq(JSON.stringify({ base: 'https://8.8.8.8/v1', model: 'm' })),
        res,
        async () => {
          calls += 1;
          return {
            status: 302,
            headers: { get: (h: string) => (h === 'location' ? location : null) },
            body: null,
          } as Response;
        },
      );
      expect(res.calls[0].status, name).toBe(502);
      expect(JSON.parse(res.calls[0].body), name).toHaveProperty('error.message');
      expect(calls, name).toBe(1); // 未跟随
    }
  });

  it('M2 补漏:超 5 跳 → 502 JSON(不再透传无 Location 的 3xx 后 destroy 半截响应)', async () => {
    const res = fakeRes();
    let calls = 0;
    await handleLlmProxy(
      fakeReq(JSON.stringify({ base: 'https://8.8.8.8/v1', model: 'm' })),
      res,
      async () => {
        calls += 1;
        return {
          status: 302,
          headers: { get: (h: string) => (h === 'location' ? 'https://8.8.8.8/v1/chat' : null) },
          body: null,
        } as Response;
      },
    );
    expect(res.calls[0].status).toBe(502);
    expect(res.calls[0].body).toContain('超 5 跳');
    expect(calls).toBe(6); // 初始 + 5 跳后仍 302,第 6 次进循环判 hops>=5 拒发
  });

  it('S6:X-SOA-Token 不随转发携带(forwardOpts 白名单仅 Content-Type/Authorization,不泄漏给 LLM 上游)', async () => {
    const res = fakeRes();
    let sentInit: { headers?: Record<string, string> } | undefined;
    await handleLlmProxy(
      fakeReq(JSON.stringify({ base: 'https://8.8.8.8/v1', model: 'm' }), {
        'x-soa-token': 'soa-gate-secret',
      }),
      res,
      async (_url: string, init?: unknown) => {
        sentInit = init as { headers?: Record<string, string> } | undefined;
        return fakeUpstream();
      },
    );
    expect(res.calls[0].status).toBe(200);
    const forwarded = Object.fromEntries(
      Object.entries(sentInit?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    );
    expect(forwarded['x-soa-token']).toBeUndefined();
    expect(forwarded['authorization']).toBe(''); // 白名单本身仅 Content-Type/Authorization 两键
  });

  it('S5:代理响应带 CSP/nosniff/no-store 头(400 与 200 路径)', async () => {
    const res400 = fakeRes();
    await handleLlmProxy(fakeReq(JSON.stringify({ base: 'ftp://x.com/v1' })), res400, async () => fakeUpstream());
    const h400 = res400.calls[0].headers ?? {};
    expect(h400['X-Content-Type-Options']).toBe('nosniff');
    expect(h400['Cache-Control']).toBe('no-store');
    expect(h400['Content-Security-Policy']).toContain("default-src 'self'");
    expect(h400['Content-Security-Policy']).toContain("connect-src 'self' https:");
    expect(h400['Content-Security-Policy']).toContain("frame-ancestors 'self'");

    const res200 = fakeRes();
    await handleLlmProxy(
      fakeReq(JSON.stringify({ base: 'https://8.8.8.8/v1', model: 'm' })),
      res200,
      async () => fakeUpstream(),
    );
    const h200 = res200.calls[0].headers ?? {};
    expect(h200['X-Content-Type-Options']).toBe('nosniff');
    expect(h200['Cache-Control']).toBe('no-store');
  });

  it('R4-29:流式转发尊重 res.write() 背压 —— 返回 false 后等 drain 再写下一块', async () => {
    const base = fakeRes();
    const writes: string[] = [];
    let drainCb: (() => void) | undefined;
    const res = Object.assign(base, {
      write(chunk: unknown) {
        writes.push(String(chunk));
        return writes.length > 1; // 第一块返 false(触发背压),释放后第二块 true
      },
      once(event: string, cb: () => void) {
        if (event === 'drain') drainCb = cb;
      },
    });
    const chunks = [Buffer.from('data: 1\n\n'), Buffer.from('data: 2\n\n')];
    const upstream = {
      status: 200,
      headers: { get: (name: string) => (name === 'content-type' ? 'text/event-stream' : null) },
      body: (async function* () {
        for (const c of chunks) yield c;
      })(),
    };
    const p = handleLlmProxy(fakeReq(JSON.stringify({ base: 'https://8.8.8.8/v1', model: 'm' })), res, async () => upstream);
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    expect(drainCb, 'write() 返 false 后必须注册 drain 监听').toBeTypeOf('function');
    expect(writes).toEqual(['data: 1\n\n']); // 未 drain 前不得写第二块
    drainCb!();
    await p;
    expect(writes).toEqual(['data: 1\n\n', 'data: 2\n\n']);
  });

  it('R5-06:背压等待期间客户端断开（close）→ 终止转发并取消上游，不挂起', async () => {
    const base = fakeRes();
    const writes: string[] = [];
    const listeners: Record<string, (() => void) | undefined> = {};
    const res = Object.assign(base, {
      write(chunk: unknown) {
        writes.push(String(chunk));
        return false; // 每块都触发背压
      },
      once(event: string, cb: () => void) {
        listeners[event] = cb;
      },
      removeListener(event: string) {
        delete listeners[event];
      },
    });
    let canceled = false;
    const upstream = {
      status: 200,
      headers: { get: (name: string) => (name === 'content-type' ? 'text/event-stream' : null) },
      body: (async function* () {
        try {
          yield Buffer.from('data: 1\n\n');
          yield Buffer.from('data: 2\n\n'); // 断开后不得再写
        } finally {
          canceled = true;
        }
      })(),
    };
    const p = handleLlmProxy(
      fakeReq(JSON.stringify({ base: 'https://8.8.8.8/v1', model: 'm' })),
      res,
      async () => upstream,
    );
    await vi.waitFor(() => expect(listeners.close, '必须注册 close 逃逸监听').toBeTypeOf('function'));
    listeners.close!();
    await p; // 旧实现只监听 drain → 此处永久挂起
    expect(writes).toEqual(['data: 1\n\n']);
    expect(canceled).toBe(true);
  });
});

describe('proxies.cjs F30(畸形 req.url → 400 不崩)', () => {
  it('handleTdxCollect:new URL 抛错 → 400,不触采集', async () => {
    const res = fakeRes();
    let called = false;
    await handleTdxCollect({ url: 'http://[::1' }, res, async () => {
      called = true;
      return {};
    });
    expect(res.calls[0].status).toBe(400);
    expect(called).toBe(false);
  });

  it('handleWebSearch:new URL 抛错 → 400,不触 searcher', async () => {
    const res = fakeRes();
    let called = false;
    await proxies.handleWebSearch({ url: 'http://[::1' }, res, async () => {
      called = true;
      return { results: [] };
    });
    expect(res.calls[0].status).toBe(400);
    expect(called).toBe(false);
  });
});

describe('proxies.cjs /tdx-collect(W4 互斥)', () => {
  it('无效 ticker → 400(不触网)', async () => {
    const res = fakeRes();
    await handleTdxCollect({ url: '/tdx-collect?ticker=abc' }, res);
    expect(res.calls[0].status).toBe(400);
  });

  it('C8 freshness:skipDaily/skipF10 查询参数透传 _collect(缺省全量)', async () => {
    const okResult = { ticker: '600036', name: '招商银行', bars: [], snapshot: null, f10Text: '', capitalText: '' };
    // 全量(无跳过参数)
    const res1 = fakeRes();
    let args1: unknown;
    await handleTdxCollect({ url: '/tdx-collect?ticker=600036' }, res1, async (...a: unknown[]) => {
      args1 = a;
      return okResult;
    });
    expect(res1.calls[0].status).toBe(200);
    expect(args1).toEqual(['600036', { skipDaily: false, skipF10: false }]);
    // 同日/同季跳过 → 标记透传;非 '1' 值不生效
    const res2 = fakeRes();
    let args2: unknown;
    await handleTdxCollect(
      { url: '/tdx-collect?ticker=600036&skipDaily=1&skipF10=1' },
      res2,
      async (...a: unknown[]) => {
        args2 = a;
        return okResult;
      },
    );
    expect(res2.calls[0].status).toBe(200);
    expect(args2).toEqual(['600036', { skipDaily: true, skipF10: true }]);
    const res3 = fakeRes();
    let args3: unknown;
    await handleTdxCollect({ url: '/tdx-collect?ticker=600036&skipDaily=yes&skipF10=0' }, res3, async (...a: unknown[]) => {
      args3 = a;
      return okResult;
    });
    expect(args3).toEqual(['600036', { skipDaily: false, skipF10: false }]);
  });

  it('超时回包后锁保持,后台真正 settle 才释放(不泄漏并发采集)', async () => {
    vi.useFakeTimers();
    try {
      let resolveWork!: (v: unknown) => void;
      const work = new Promise<unknown>((r) => {
        resolveWork = r;
      });
      const okResult = { ticker: '600036', name: '招商银行', bars: [], snapshot: null, f10Text: '', capitalText: '' };

      // 第一发:doCollect 挂起(注入 fake)
      const res1 = fakeRes();
      const p1 = handleTdxCollect({ url: '/tdx-collect?ticker=600036' }, res1, () => work);
      await vi.advanceTimersByTimeAsync(COLLECT_TIMEOUT_MS);
      expect(res1.calls[0].status).toBe(504); // 45s 超时已回包

      // 锁未释放 → 第二发 429(修复前:超时后 finally 已放锁,此处会并发执行)
      const res2 = fakeRes();
      await handleTdxCollect({ url: '/tdx-collect?ticker=600036' }, res2, () => Promise.resolve(okResult));
      expect(res2.calls[0].status).toBe(429);

      // 后台真正 settle → 锁释放 → 第三发可进(200)
      resolveWork(okResult);
      await p1;
      const res3 = fakeRes();
      await handleTdxCollect({ url: '/tdx-collect?ticker=600036' }, res3, () => Promise.resolve(okResult));
      expect(res3.calls[0].status).toBe(200);
      expect(JSON.parse(res3.calls[0].body)).toMatchObject({ ticker: '600036' });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('proxies.cjs C2 校验工具', () => {
  it('normalizeBaseUrl:http(s) 通过;其他 scheme/userinfo/空/非法 → null', () => {
    expect(normalizeBaseUrl('https://api.deepseek.com/v1')).toBeInstanceOf(URL);
    expect(normalizeBaseUrl('http://x.com:8080/v1')).toBeInstanceOf(URL);
    for (const bad of [
      'ftp://x.com',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://user:pass@x.com/v1',
      '',
      'not a url',
      undefined,
      null,
      42,
    ]) {
      expect(normalizeBaseUrl(bad as unknown as string), String(bad)).toBeNull();
    }
  });

  it('isPrivateAddress:私网/环回/链路本地/保留段 → true;公网 → false', () => {
    const priv = [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '0.0.0.0',
      '100.64.0.1',
      '198.18.0.1',
      '::1',
      'fe80::1',
      'fc00::1',
      'fd12::1',
      '::ffff:127.0.0.1',
      // S3:隧道/保留段扩展 —— 6to4 2002::/16、Teredo 2001::/32(含压缩形)、
      // 文档 2001:db8::/32、NAT64 64:ff9b::/96
      '2002::1',
      '2002:c000:201::1',
      '2001::1',
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
      '2001::4136:e378:8000:63bf:3fff:fdd2', // 压缩形(第二组 0 被压缩)
      '2001:db8::1',
      '64:ff9b::1',
      '64:ff9b:1::8080',
    ];
    for (const ip of priv) expect(isPrivateAddress(ip), ip).toBe(true);
    expect(isPrivateAddress('172.32.0.1')).toBe(false); // 172.32 不在 172.16-31 段
    for (const ip of ['8.8.8.8', '1.1.1.1', '114.114.114.114', '2606:4700:4700::1111', '2001:4860:4860::8888']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it('S3 补漏:hex 形 IPv4-mapped IPv6(::ffff:0:0/96)按内嵌 IPv4 判定,不再只认 dotted-quad', () => {
    const priv = [
      '::ffff:7f00:1', // 127.0.0.1
      '::ffff:0:7f00:1', // 宽容变体(内嵌位仍在末 32 位)
      '::ffff:a00:1', // 10.0.0.1
      '::ffff:c0a8:101', // 192.168.1.1
      '::ffff:a9fe:a9fe', // 169.254.169.254(云 metadata)
      '::ffff:0:0', // 0.0.0.0
      '0:0:0:0:0:ffff:7f00:1', // 未压缩全写形同样在内
      '0:0:0:0:0:ffff:127.0.0.1', // 全写形 + 内嵌 dotted-quad 私网(2026-08-28)
    ];
    for (const ip of priv) expect(isPrivateAddress(ip), ip).toBe(true);
    // 内嵌公网 IPv4 不得误封:8.8.8.8 的 hex/dotted-quad/全写形
    for (const ip of ['::ffff:808:808', '::ffff:8.8.8.8', '0:0:0:0:0:ffff:808:808', '0:0:0:0:0:ffff:8.8.8.8']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
    expect(isPrivateAddress('2002::1')).toBe(true); // 原生 IPv6 前缀回归不受影响
  });

  it('N-12:IPv4-compatible ::/96 按内嵌 IPv4 判定,不再是公网放行缺口', () => {
    const priv = [
      '::7f00:1', // 127.0.0.1
      '::a00:1', // 10.0.0.1
      '::c0a8:101', // 192.168.1.1
      '::a9fe:a9fe', // 169.254.169.254(云 metadata)
      '0:0:0:0:0:0:7f00:1', // 未压缩全写形同样在内
      '::192.168.1.1', // dotted-quad 尾形(N-12 同款,防 NaN→0.0.0.0 兜底误判)
    ];
    for (const ip of priv) expect(isPrivateAddress(ip), ip).toBe(true);
    // 公网内嵌地址不得误封 —— 不整段封 ::/96(hex + dotted-quad 尾形)
    for (const ip of ['::808:808', '::101:101', '::8.8.8.8']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
    // 回归:mappedStd/mappedLoose 仍按内嵌 IPv4 判定,不被 ::/96 分支遮蔽
    expect(isPrivateAddress('::ffff:7f00:1')).toBe(true);
    expect(isPrivateAddress('::ffff:0:7f00:1')).toBe(true);
    expect(isPrivateAddress('::ffff:808:808')).toBe(false);
  });

  it('isPublicHost:localhost → false;公网 IP 字面 → true(不触网)', async () => {
    expect(await isPublicHost(new URL('http://localhost/v1'))).toBe(false);
    expect(await isPublicHost(new URL('https://8.8.8.8/v1'))).toBe(true);
  });
});

describe('handleWebSearch q 校验(08-16-desktop-app:多词查询须放行)', () => {
  function req(url: string): { url: string } {
    return { url };
  }
  async function statusFor(url: string): Promise<number> {
    const res = fakeRes();
    await proxies.handleWebSearch(req(url), res, async () => ({ results: [] }));
    return res.calls[0]?.status ?? 200;
  }

  it('多词查询(含空格,分析师模板 "600036 最新新闻") → 放行到 searcher', async () => {
    expect(await statusFor(`/web-search?q=${encodeURIComponent('600036 最新新闻')}`)).toBe(200);
  });

  it('空 q → 400,不触 searcher', async () => {
    expect(await statusFor('/web-search?q=')).toBe(400);
    expect(await statusFor('/web-search')).toBe(400);
  });

  it('>200 字符 → 400', async () => {
    expect(await statusFor(`/web-search?q=${'a'.repeat(201)}`)).toBe(400);
  });

  it('控制字符 → 400', async () => {
    expect(await statusFor(`/web-search?q=${encodeURIComponent('abc\ndef')}`)).toBe(400);
  });
});

describe('proxies.cjs /web-search region 白名单(旧 bug #4)', () => {
  it('缺省/合法 region 透传 _ddg 第二参;非法 region → 400 不触 _ddg', async () => {
    const seen: Array<{ q: string; region: string }> = [];
    const ddg = async (q: string, region?: string) => {
      seen.push({ q, region: region ?? '' });
      return [];
    };
    const cases: Array<[string, string]> = [
      ['/web-search?q=x', 'cn-zh'],
      ['/web-search?q=x&region=cn-zh', 'cn-zh'],
      ['/web-search?q=x&region=hk-tc', 'hk-tc'],
      ['/web-search?q=x&region=us-en', 'us-en'],
    ];
    for (const [url, expected] of cases) {
      const res = fakeRes();
      await proxies.handleWebSearch({ url }, res, ddg);
      expect(res.calls[0]?.status, url).toBe(200);
      expect(seen[seen.length - 1], url).toEqual({ q: 'x', region: expected });
    }
    for (const bad of ['xx-yy', 'cn-zh&foo=1', 'CN-ZH', 'hk-tc ']) {
      const res = fakeRes();
      let called = false;
      await proxies.handleWebSearch({ url: `/web-search?q=x&region=${encodeURIComponent(bad)}` }, res, async () => {
        called = true;
        return [];
      });
      expect(res.calls[0]?.status, bad).toBe(400);
      expect(called, bad).toBe(false);
    }
  });
});
describe('proxies.cjs /yahoo-collect gate(E9:isYahooMarket 与 yahooMarketOfTicker 单源)', () => {
  it('布尔谓词:仅 hk/us → true;cn/非法/未判定 → false', () => {
    const table: Array<[string, boolean]> = [
      // hk/us 合法形
      ['AAPL', true],
      ['BRK.B', true],
      ['BF-B', true],
      ['700.HK', true],
      ['0700.HK', true],
      ['09988.HK', true],
      ['00988', true], // 5 位数字 → hk
      // 非法/非港美股 → false
      ['600036', false], // 6 位 CN
      ['430001', false], // 6 位 4 开头 → null
      ['666666.HK', false], // 6 位数字不匹配 strip 正则(不剥)→ detectMarket null
      ['123456.HK', false],
      ['', false],
      ['非港美股', false],
      ['APL?', false],
    ];
    for (const [ticker, expected] of table) {
      expect(isYahooMarket(ticker), ticker).toBe(expected);
    }
  });

  it('与 yahooMarketOfTicker 一致性:抛错 ⇔ false(去重后行为全等)', () => {
    const probes = ['AAPL', 'BRK.B', '0700.HK', '600036', '430001', '123456.HK', '00988', '', '非港美股'];
    for (const ticker of probes) {
      let classifierThrows = false;
      try {
        yahooMarketOfTicker(ticker);
      } catch {
        classifierThrows = true;
      }
      expect(isYahooMarket(ticker), ticker).toBe(!classifierThrows);
    }
  });

  it('gate 集成:非法 ticker → 400 不触 _collect;合法 → 200 且参数透传', async () => {
    // 400 路径(正则/谓词双校验任一不过 → 拒;不触收集)
    const resBad = fakeRes();
    let calledBad = false;
    // '1A' 过正则不过谓词(双校验第二分支可达)——同样 400 不触收集
    await handleYahooCollect(
      fakeReq(JSON.stringify({ ticker: '1A' }), {}, '/yahoo-collect'),
      resBad,
      async () => {
        calledBad = true;
        return {};
      },
    );
    expect(resBad.calls[0].status).toBe(400);
    expect(calledBad).toBe(false);
    // 200 路径(注入 _collect,不触网):ticker 与 skipDaily 标记透传
    const resOk = fakeRes();
    let argsOk: unknown;
    await handleYahooCollect(
      fakeReq(JSON.stringify({ ticker: 'AAPL' }), {}, '/yahoo-collect'),
      resOk,
      async (...a: unknown[]) => {
        argsOk = a;
        return { ticker: 'AAPL', name: 'Apple' };
      },
    );
    expect(resOk.calls[0].status).toBe(200);
    expect(argsOk).toEqual(['AAPL', { skipDaily: false }]);
  });
});

// S9-1(评审 2026-11-08):/yahoo-collect 的 body 读取曾裸露在 try 之外。客户端
// 谎报 Content-Length 后断开 → req 迭代器 reject → 调用点 `void handleYahoo
// Collect(...)` 无人接 → Node ≥15 默认 unhandled rejection 终止进程。
describe('proxies.cjs /yahoo-collect 断连兜底(S9-1)', () => {
  it('req 迭代器抛错(客户端中途断开)→ 400 且 handler 自身不 reject', async () => {
    const res = fakeRes();
    const req = {
      url: '/yahoo-collect',
      headers: {},
      destroyed: false,
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(Object.assign(new Error('aborted'), { code: 'ECONNRESET' })),
      }),
    };
    let collected = false;
    await expect(
      handleYahooCollect(
        req,
        res,
        async () => {
          collected = true;
          return {};
        },
      ),
    ).resolves.toBeUndefined(); // 关键:不向外抛(调用点 `void ...` 无 catch)
    expect(collected).toBe(false);
    expect(res.calls[0].status).toBe(400);
    expect(res.calls[0].body).toContain('读取 Yahoo 采集请求体失败');
  });

  it('客户端已 destroy → 只 destroy 响应,不再 writeHead(无对端可回包)', async () => {
    const res = fakeRes();
    const req = {
      url: '/yahoo-collect',
      headers: {},
      destroyed: true,
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new Error('aborted')),
      }),
    };
    await expect(handleYahooCollect(req, res, async () => ({}))).resolves.toBeUndefined();
    expect(res.calls).toHaveLength(0);
    expect(res.destroyed).toBe(true);
  });
});

describe('proxies.cjs /tdx-mcp(F2 同源代理)', () => {  it('固定目标转发:URL 恒为 TDX_MCP_TARGET,POST + redirect manual + body Buffer 原样', async () => {
    const res = fakeRes();
    let sentUrl = '';
    let sentInit: { method?: string; redirect?: string; body?: unknown; headers?: Record<string, string> } | undefined;
    const body = JSON.stringify({ jsonrpc: '2.0', method: 'tools/call' });
    await handleTdxMcp(
      fakeReq(body, { 'tdx-api-key': 'k' }, '/tdx-mcp'),
      res,
      async (url: string, init?: unknown) => {
        sentUrl = url;
        // 注入的 fake fetch 第二参即我们自己的 forwardOpts(结构已知,非外部数据)
        const initObj = init as { method?: string; redirect?: string; body?: unknown; headers?: Record<string, string> } | undefined;
        sentInit = initObj;
        return fakeUpstream();
      },
    );
    expect(res.calls[0].status).toBe(200);
    expect(sentUrl).toBe(TDX_MCP_TARGET);
    expect(sentUrl).toContain('mcp.tdx.com.cn:3001/mcp'); // 固定目标(零 SSRF 面)
    expect(sentInit?.method).toBe('POST');
    expect(sentInit?.redirect).toBe('manual');
    expect(Buffer.isBuffer(sentInit?.body)).toBe(true);
    expect(String(sentInit?.body)).toBe(body); // Buffer 原样转发
  });

  it('请求头白名单:tdx-api-key/content-type/accept/mcp-session-id 透传;authorization/x-soa-token/x-random 不转发', async () => {
    const res = fakeRes();
    let sentHeaders: Record<string, string> = {};
    await handleTdxMcp(
      fakeReq('{}', {
        'tdx-api-key': 'secret-key',
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'Mcp-Session-Id': 'sess-1',
        Authorization: 'Bearer xyz',
        'X-SOA-Token': 'soa-gate',
        'X-Random': 'nope',
      }, '/tdx-mcp'),
      res,
      async (_url: string, init?: unknown) => {
        // 同上:fake fetch 捕获 handler 构造的 forwardOpts,形状受控
        const initObj = init as { headers?: Record<string, string> } | undefined;
        sentHeaders = initObj?.headers ?? {};
        return fakeUpstream();
      },
    );
    expect(res.calls[0].status).toBe(200);
    const forwarded = Object.fromEntries(
      Object.entries(sentHeaders).map(([k, v]) => [k.toLowerCase(), v]),
    );
    expect(forwarded['tdx-api-key']).toBe('secret-key');
    expect(forwarded['content-type']).toBe('application/json');
    expect(forwarded['accept']).toBe('text/event-stream');
    expect(forwarded['mcp-session-id']).toBe('sess-1');
    expect(forwarded['authorization']).toBeUndefined();
    expect(forwarded['x-soa-token']).toBeUndefined();
    expect(forwarded['x-random']).toBeUndefined();
  });

  it('SSE 流式透传:upstream body 两段 async iterable → 逐块 res.write;Content-Type 透传', async () => {
    const res = fakeRes();
    const chunks = [Buffer.from('data: {"a":1}\n\n'), Buffer.from('data: {"b":2}\n\n')];
    const it = (async function* () {
      for (const c of chunks) yield c;
    })();
    const upstream = {
      status: 200,
      headers: { get: (name: string) => (name === 'content-type' ? 'text/event-stream' : null) },
      body: it,
    };
    await handleTdxMcp(fakeReq('{}', {}, '/tdx-mcp'), res, async () => upstream);
    expect(res.calls[0].status).toBe(200);
    expect(res.calls[0].headers?.['Content-Type']).toBe('text/event-stream');
    expect(res.calls[0].body).toBe('data: {"a":1}\n\ndata: {"b":2}\n\n'); // 逐块内容完整
  });

  it('R5-06:/tdx-mcp 背压期间客户端断开（error）→ 终止转发并取消上游', async () => {
    const base = fakeRes();
    const writes: string[] = [];
    const listeners: Record<string, (() => void) | undefined> = {};
    const res = Object.assign(base, {
      write(chunk: unknown) {
        writes.push(String(chunk));
        return false;
      },
      once(event: string, cb: () => void) {
        listeners[event] = cb;
      },
      removeListener(event: string) {
        delete listeners[event];
      },
    });
    let canceled = false;
    const upstream = {
      status: 200,
      headers: { get: (name: string) => (name === 'content-type' ? 'text/event-stream' : null) },
      body: (async function* () {
        try {
          yield Buffer.from('data: 1\n\n');
          yield Buffer.from('data: 2\n\n');
        } finally {
          canceled = true;
        }
      })(),
    };
    const p = handleTdxMcp(fakeReq('{}', {}, '/tdx-mcp'), res, async () => upstream);
    await vi.waitFor(() => expect(listeners.error, '必须注册 error 逃逸监听').toBeTypeOf('function'));
    listeners.error!();
    await p;
    expect(writes).toEqual(['data: 1\n\n']);
    expect(canceled).toBe(true);
  });

  it('Mcp-Session-Id 响应头透传(有则带,无则不带)', async () => {
    const resWith = fakeRes();
    await handleTdxMcp(
      fakeReq('{}', {}, '/tdx-mcp'),
      resWith,
      async () => ({
        status: 200,
        headers: {
          get: (name: string) => {
            if (name === 'content-type') return 'application/json';
            if (name === 'Mcp-Session-Id') return 'sess-42';
            return null;
          },
        },
        body: null,
      }),
    );
    expect(resWith.calls[0].headers?.['Mcp-Session-Id']).toBe('sess-42');

    const resWithout = fakeRes();
    await handleTdxMcp(fakeReq('{}', {}, '/tdx-mcp'), resWithout, async () => fakeUpstream());
    expect(resWithout.calls[0].headers?.['Mcp-Session-Id']).toBeUndefined();
  });

  it('body > 1MB → 413,不转发', async () => {
    const res = fakeRes();
    let called = false;
    await handleTdxMcp(fakeReq('x'.repeat(MAX_BODY_BYTES + 1), {}, '/tdx-mcp'), res, async () => {
      called = true;
      return fakeUpstream();
    });
    expect(res.calls[0].status).toBe(413);
    expect(JSON.parse(res.calls[0].body)).toHaveProperty('error');
    expect(called).toBe(false);
  });

  it('upstream 抛错(网络失败)→ 502 TDX MCP 转发失败', async () => {
    const res = fakeRes();
    await handleTdxMcp(fakeReq('{}', {}, '/tdx-mcp'), res, async () => {
      throw new TypeError('fetch failed');
    });
    expect(res.calls[0].status).toBe(502);
    expect(JSON.parse(res.calls[0].body)).toHaveProperty('error.message');
    expect(res.calls[0].body).toContain('TDX MCP 转发失败');
  });

  it('60s 超时:未 writeHead → 提前回 504,不打断 in-flight(真正 settle 后不再 writeHead)', async () => {
    vi.useFakeTimers();
    try {
      let resolveUpstream!: (v: unknown) => void;
      const pending = new Promise<unknown>((r) => {
        resolveUpstream = r;
      });
      const res = fakeRes();
      const p = handleTdxMcp(fakeReq('{}', {}, '/tdx-mcp'), res, () => pending);
      await vi.advanceTimersByTimeAsync(TDX_MCP_TIMEOUT_MS);
      expect(res.calls[0].status).toBe(504); // 60s 超时已回包
      resolveUpstream(fakeUpstream()); // in-flight 不被取消,后台真正 settle
      await p;
      expect(res.calls).toHaveLength(1); // 504 已回,不再 writeHead 透传
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('proxies.cjs /billions-proxy(F5 亿信 CORS 根治)', () => {
  const { handleBillionsProxy, BILLIONS_TARGET_ORIGIN } = proxies;

  it('CR-54:query string 原样转发(不再只取 pathname)', async () => {
    const res = fakeRes();
    let url = '';
    await handleBillionsProxy(
      fakeReq('{}', { 'x-api-key': 'k' }, '/billions-proxy/api/v1/fin_db?limit=5&page=2'),
      res,
      async (u: unknown) => {
        url = String(u);
        return { status: 200, headers: { get: (n: string) => (n === 'content-type' ? 'application/json' : null) }, body: null, text: async () => '{}' };
      },
    );
    expect(url).toBe(`${BILLIONS_TARGET_ORIGIN}/api/v1/fin_db?limit=5&page=2`);
  });

  it('固定 host + 白名单 path 转发:POST/头白名单/body 原样', async () => {
    const res = fakeRes();
    let captured: { url: string; init: RequestInit } | null = null;
    await handleBillionsProxy(
      fakeReq('{"keyword":"600036"}', { 'x-api-key': 'k123', authorization: 'Bearer secret', 'content-type': 'application/json' }, '/billions-proxy/api/v2/search'),
      res,
      async (url: unknown, init: unknown) => {
        captured = { url: String(url), init: init as RequestInit };
        return { status: 200, headers: { get: (n: string) => (n === 'content-type' ? 'application/json' : null) }, body: null, text: async () => '{"ok":true}' };
      },
    );
    expect(captured!.url).toBe(`${BILLIONS_TARGET_ORIGIN}/api/v2/search`);
    const fwd = captured!.init.headers as Record<string, string>;
    expect(fwd['x-api-key']).toBe('k123');
    expect(fwd['content-type']).toBe('application/json');
    expect(fwd['authorization']).toBeUndefined(); // 白名单外拒绝
    expect(String(captured!.init.body)).toBe('{"keyword":"600036"}');
    expect(res.calls[0].status).toBe(200);
    expect(res.calls[0].body).toBe('{"ok":true}');
  });

  it('非白名单 path → 403 不触网', async () => {
    const res = fakeRes();
    let called = false;
    await handleBillionsProxy(fakeReq('{}', {}, '/billions-proxy/api/v9/admin'), res, async () => {
      called = true;
      return { status: 200, headers: { get: () => null }, body: null, text: async () => '' };
    });
    expect(res.calls[0].status).toBe(403);
    expect(called).toBe(false);
  });

  it('body > 1MB → 413 不触网', async () => {
    const res = fakeRes();
    let called = false;
    await handleBillionsProxy(fakeReq('x'.repeat(MAX_BODY_BYTES + 1), {}, '/billions-proxy/api/v2/search'), res, async () => {
      called = true;
      return { status: 200, headers: { get: () => null }, body: null, text: async () => '' };
    });
    expect(res.calls[0].status).toBe(413);
    expect(called).toBe(false);
  });

  it('upstream 抛错 → 502 归一化', async () => {
    const res = fakeRes();
    await handleBillionsProxy(fakeReq('{}', {}, '/billions-proxy/api/v1/fin_db'), res, async () => {
      throw new Error('ECONNREFUSED');
    });
    expect(res.calls[0].status).toBe(502);
    expect(JSON.parse(res.calls[0].body)).toHaveProperty('error.message');
    expect(res.calls[0].body).toContain('亿信代理转发失败');
  });

  it('超时按路径：fin_db/search/graph 125s、fetch 95s、findataea 300s（原全局 25s 会撞断 fin_db deep）', async () => {
    const captured: number[] = [];
    const orig = AbortSignal.timeout;
    const never = new AbortController().signal;
    AbortSignal.timeout = (ms: number) => { captured.push(ms); return never; };
    try {
      const ok = async () => ({ status: 200, headers: { get: () => 'application/json' }, body: null, text: async () => '{}' });
      for (const p of [
        '/billions-proxy/api/v1/fin_db',
        '/billions-proxy/api/v2/search',
        '/billions-proxy/api/v2/fetch',
        '/billions-proxy/api/v2/ominigraphsearch/query',
        '/billions-proxy/api/v2/findataea/extract_and_align',
      ]) {
        const res = fakeRes();
        await handleBillionsProxy(fakeReq('{}', { 'x-api-key': 'k' }, p), res, ok);
        // 同时翊住白名单：两条新路径若未列入会在更早处 403
        expect(res.calls[0].status).toBe(200);
      }
    } finally {
      AbortSignal.timeout = orig;
    }
    expect(captured).toEqual([125_000, 125_000, 95_000, 125_000, 300_000]);
  });
});

describe('proxies.cjs /news-feed(Google News RSS 同源代理)', () => {
  const { handleNewsFeed } = proxies;

  it('q 校验：空/超长/控制字符 → 400，不触 _fetchNews；多词查询放行', async () => {
    let called = 0;
    const news = async () => {
      called += 1;
      return [];
    };
    const statusOf = async (url: string) => {
      const res = fakeRes();
      await handleNewsFeed({ url }, res, news);
      return res.calls[0]?.status ?? 200;
    };
    expect(await statusOf('/news-feed?q=')).toBe(400);
    expect(await statusOf('/news-feed')).toBe(400);
    expect(await statusOf(`/news-feed?q=${encodeURIComponent('a'.repeat(201))}`)).toBe(400);
    expect(await statusOf(`/news-feed?q=${encodeURIComponent('a\nb')}`)).toBe(400);
    expect(called).toBe(0);

    // 多词/引号/OR 查询（newsQueryFor 产物）正常放行
    const res = fakeRes();
    await handleNewsFeed({ url: `/news-feed?q=${encodeURIComponent('"0700.HK" OR "Tencent"')}&market=hk` }, res, news);
    expect(res.calls[0]?.status).toBe(200);
    expect(called).toBe(1);
  });

  it('market：hk 透传；缺失/非法 → us 兜底', async () => {
    const seen: string[] = [];
    const news = async (_q: string, market: string) => {
      seen.push(market);
      return [];
    };
    for (const url of ['/news-feed?q=x&market=hk', '/news-feed?q=x', '/news-feed?q=x&market=zzz']) {
      await handleNewsFeed({ url }, fakeRes(), news);
    }
    expect(seen).toEqual(['hk', 'us', 'us']);
  });

  it('正常 → 200 {items}；_fetchNews 抛错 → 502；超时 → 504', async () => {
    const ok = fakeRes();
    await handleNewsFeed({ url: '/news-feed?q=x&market=hk' }, ok, async () => [
      { title: 'T', link: 'L', published: 'Tue, 18 Nov 2026 09:00:00 GMT', source: 'S' },
    ]);
    expect(ok.calls[0]?.status).toBe(200);
    expect(JSON.parse(ok.calls[0]!.body)).toEqual({
      items: [{ title: 'T', link: 'L', published: 'Tue, 18 Nov 2026 09:00:00 GMT', source: 'S' }],
    });

    const bad = fakeRes();
    await handleNewsFeed({ url: '/news-feed?q=x' }, bad, async () => {
      throw new Error('boom');
    });
    expect(bad.calls[0]?.status).toBe(502);
    expect(bad.calls[0]!.body).toContain('新闻获取失败');

    // 超时：_fetchNews 永不 settle → 20s race 后 504（fake timers 快进）
    vi.useFakeTimers();
    try {
      const slow = fakeRes();
      const pending = handleNewsFeed({ url: '/news-feed?q=x' }, slow, () => new Promise(() => {}));
      await vi.advanceTimersByTimeAsync(20_001);
      await pending;
      expect(slow.calls[0]?.status).toBe(504);
    } finally {
      vi.useRealTimers();
    }
  });
});
