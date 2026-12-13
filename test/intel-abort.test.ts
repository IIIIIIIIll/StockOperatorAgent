// §9.4 子改动 3:情报预查询尊重取消信号。
//
// 缺口:三条预查询(亿信金融问数 / TDX MCP / Google News)在 controller 的
// fetchIntel 阶段跑,而 `fetchIntel` 原本拿不到任何取消通道 —— 用户取消或看门狗
// 到期后,它们照样把外网请求发出去(白烧额度),回来还要往已作废的那一轮上下文里
// 注入陈旧情报。
//
// 这里钉住的判据是「取消后不发请求」,不是「参数存在」:fetch 用 spy 顶替,
// 断言调用次数为 0。反面基线(未取消照常请求)也在,防止把函数改成恒 undefined
// 也能"通过"。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeBillionsIntel, makeMcpIntel, makeNewsIntel } from '../app/lib/runner.ts';

function abortedSignal(): AbortSignal {
  const c = new AbortController();
  c.abort();
  return c.signal;
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.TDX_API_KEY;
  delete process.env.BILLIONS_FINDB_MODE;
});

describe('取消信号 → 情报预查询不再发请求', () => {
  it('亿信金融问数:已取消 → 不发 fetch,返回 undefined(该段不进上下文)', async () => {
    const fetchSpy = vi.fn(async () => new Response('{"result":[]}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    await expect(makeBillionsIntel('AAPL', 'key', abortedSignal())).resolves.toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('TDX MCP:已取消 → 不发 fetch', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    await expect(makeMcpIntel('600036', 'key', abortedSignal())).resolves.toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('Google News:已取消 → 不发 fetch', async () => {
    const fetchSpy = vi.fn(async () => new Response('<rss></rss>', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    await expect(makeNewsIntel('AAPL', 'us', abortedSignal())).resolves.toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('基线:未取消 → 亿信金融问数照常发请求并产出闭包(防「恒 undefined」假通过)', async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ result: [{ content: '营收 100 亿' }] }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const out = await makeBillionsIntel('AAPL', 'key');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(typeof out).toBe('function');
    expect(out?.('AAPL')).toContain('【亿信金融数据库】');
  });

  it('BILLIONS_FINDB_MODE=deep → fin_db payload 带 mode:deep（12-13 接通死参数）', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ result: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    process.env.BILLIONS_FINDB_MODE = 'deep';
    await makeBillionsIntel('AAPL', 'key');
    const body = JSON.parse(String((fetchSpy.mock.calls[0] as unknown[])[1] && ((fetchSpy.mock.calls[0] as unknown[])[1] as RequestInit).body));
    expect(body).toMatchObject({ mode: 'deep' });
  });

  it('fast 未匹配模板库（failure_code=not_matched）→ 自动补一次 deep', async () => {
    const bodies: unknown[] = [];
    const fetchSpy = vi.fn(async (_url: unknown, init: unknown) => {
      bodies.push(JSON.parse(String((init as RequestInit).body)));
      if (bodies.length === 1) {
        return new Response(JSON.stringify({
          success: false, result: [], desc: 'fast 模式未匹配到支持模板快速执行的数据库，可改用 deep 模式',
          result_state: 'failed', failure_code: 'not_matched', retryable: false,
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, result: [{ content: '营收 100 亿' }] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const out = await makeBillionsIntel('600036', 'key');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(bodies[0]).not.toHaveProperty('mode');
    expect(bodies[1]).toMatchObject({ mode: 'deep' });
    expect(out?.('600036')).toContain('【亿信金融数据库】');
  });

  it('其他失败不补试（只有 not_matched 才改档）', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ error: 'SERVER_ERROR' }), { status: 500 }));
    vi.stubGlobal('fetch', fetchSpy);
    const out = await makeBillionsIntel('600036', 'key');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(out?.('600036')).toContain('亿信金融数据库');
  });

  it('BILLIONS_FINDB_MODE=deep 下失败不再补试（已经是 deep）', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({
      success: false, result: [], failure_code: 'not_matched', desc: '未匹配',
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    process.env.BILLIONS_FINDB_MODE = 'deep';
    await makeBillionsIntel('600036', 'key');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('BILLIONS_FINDB_MODE 缺省/非法值 → payload 不带 mode（不猜档位）', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ result: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    await makeBillionsIntel('AAPL', 'key');
    process.env.BILLIONS_FINDB_MODE = 'DEEP';
    await makeBillionsIntel('AAPL', 'key');
    process.env.BILLIONS_FINDB_MODE = '';
    await makeBillionsIntel('AAPL', 'key');
    for (const call of fetchSpy.mock.calls) {
      const body = JSON.parse(String(((call as unknown[])[1] as RequestInit).body));
      expect(body).not.toHaveProperty('mode');
    }
  });

  it('无 key / 市场不符 → 早退不发请求(既有语义不受信号改动影响)', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    await expect(makeBillionsIntel('AAPL', null)).resolves.toBeUndefined();
    await expect(makeMcpIntel('600036', null)).resolves.toBeUndefined();
    await expect(makeNewsIntel('600036', 'cn')).resolves.toBeUndefined(); // cn 走 MCP,不抓新闻
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
