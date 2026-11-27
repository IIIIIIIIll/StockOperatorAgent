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

  it('无 key / 市场不符 → 早退不发请求(既有语义不受信号改动影响)', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    await expect(makeBillionsIntel('AAPL', null)).resolves.toBeUndefined();
    await expect(makeMcpIntel('600036', null)).resolves.toBeUndefined();
    await expect(makeNewsIntel('600036', 'cn')).resolves.toBeUndefined(); // cn 走 MCP,不抓新闻
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
