// 东财 kline 客户端单测 —— 只验纯函数(secid 映射 / 解析 / 合并)，网络路径
// 由 tools/probe.mts 与 E2E 覆盖(免 mock 框架，house style)。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAmountByDate, mergeAmounts, parseEmKlineAmounts, secidCandidates } from '../src/eastmoney/klineClient.ts';

describe('secidCandidates(东财市场号映射)', () => {
  it('港股 → 116 + 5 位补零(0700.HK → 116.00700)', () => {
    expect(secidCandidates('hk', '0700.HK')).toEqual(['116.00700']);
    expect(secidCandidates('hk', '9988.HK')).toEqual(['116.09988']);
  });

  it('美股 → NASDAQ/NYSE/AMEX 三个前缀各试一次', () => {
    expect(secidCandidates('us', 'AAPL')).toEqual(['105.AAPL', '106.AAPL', '107.AAPL']);
    // 存储形带 '-' 的股份类别(AAPL 无，BRK-B 有)→ 原样透传，东财无则降级
    expect(secidCandidates('us', 'brk-b')).toEqual(['105.BRK-B', '106.BRK-B', '107.BRK-B']);
  });

  it('cn → 空(cn 走 TDX，有真成交额，不该走本模块)', () => {
    expect(secidCandidates('cn', '600036')).toEqual([]);
  });

  it('无可用数字/符号 → 空', () => {
    expect(secidCandidates('hk', 'ABC.HK')).toEqual([]);
    expect(secidCandidates('us', '   ')).toEqual([]);
  });
});

describe('parseEmKlineAmounts(响应解析)', () => {
  const line = (date: string, amount: string) => `${date},1,2,3,0.5,100,${amount}`;

  it('f51 日期 + f57 成交额 → Map(保留前 10 位日期)', () => {
    const m = parseEmKlineAmounts({
      data: { klines: [line('2026-11-18', '12076857600'), line('2026-11-19', '17599113472')] },
    });
    expect([...m.entries()]).toEqual([
      ['2026-11-18', 12076857600],
      ['2026-11-19', 17599113472],
    ]);
  });

  it('data:null(东财无该符号) → 空 Map', () => {
    expect(parseEmKlineAmounts({ rc: 102, data: null }).size).toBe(0);
  });

  it('缺列/非数值/非正成交额 → 跳过该行，不抛', () => {
    const m = parseEmKlineAmounts({
      data: {
        klines: [
          '2026-11-19,1,2',
          line('2026-11-18', ''),
          line('2026-11-17', '0'),
          line('2026-11-16', 'abc'),
          line('2026-11-15', '1000'),
        ],
      },
    });
    expect([...m.keys()]).toEqual(['2026-11-15']);
  });

  it('非对象/无 data/klines 非数组 → 空 Map', () => {
    expect(parseEmKlineAmounts(null).size).toBe(0);
    expect(parseEmKlineAmounts('x').size).toBe(0);
    expect(parseEmKlineAmounts({}).size).toBe(0);
    expect(parseEmKlineAmounts({ data: { klines: 'x' } }).size).toBe(0);
  });
});

describe('mergeAmounts(按日合并)', () => {
  const amounts = new Map([
    ['2026-11-18', 100],
    ['2026-11-19', 200],
  ]);

  it('null 成交额按日期填真值，其余不变', () => {
    const bars = [
      { date: '2026-11-18', close: 1, amount: null },
      { date: '2026-11-19', close: 2, amount: null },
    ];
    expect(mergeAmounts(bars, amounts).map((b) => b.amount)).toEqual([100, 200]);
  });

  it('已有成交额不覆盖(CN/TDX 真值优先)', () => {
    const bars = [{ date: '2026-11-18', close: 1, amount: 999 }];
    expect(mergeAmounts(bars, amounts)[0]!.amount).toBe(999);
  });

  it('日期不在表里 → 保持原值(undefined 不被写成 NaN)', () => {
    const bars: Array<{ date: string; close: number; amount?: number | null }> = [
      { date: '2020-01-02', close: 1 },
    ];
    expect(mergeAmounts(bars, amounts)[0]!.amount).toBeUndefined();
  });

  it('空表 → 浅拷贝，不共享引用', () => {
    const bars = [{ date: '2026-11-18', close: 1, amount: null }];
    const out = mergeAmounts(bars, new Map());
    expect(out[0]).not.toBe(bars[0]);
    expect(out[0]!.amount).toBeNull();
  });

  it('不改写入参', () => {
    const bars = [{ date: '2026-11-18', close: 1, amount: null }];
    mergeAmounts(bars, amounts);
    expect(bars[0]!.amount).toBeNull();
  });
});


const KLINE_OK = JSON.stringify({
  data: { klines: ['2026-11-18,1,2,3,0.5,100,12076857600'] },
});

function urlOf(input: string | URL | Request): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

describe('fetchAmountByDate 网络路径（D3/D4/R4-09）', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('D4 第一候选失败 → 继续尝试下一候选（不提前 return 空 Map）', async () => {
    const calls: string[] = [];
    const fn = (async (url: string | URL | Request) => {
      const u = urlOf(url);
      calls.push(u);
      if (u.includes('secid=105.AAPL')) throw new Error('ECONNRESET');
      return new Response(KLINE_OK, { status: 200 });
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fn);
    const amounts = await fetchAmountByDate('us', 'AAPL');
    expect(amounts.get('2026-11-18')).toBe(12076857600);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('secid=105.AAPL');
    expect(calls[1]).toContain('secid=106.AAPL');
  });

  it('D3 请求腿挂起 8s → abort 请求并继续下一候选（不再永久悬挂）', async () => {
    vi.useFakeTimers();
    const calls: Array<{ url: string; signal: AbortSignal | null | undefined }> = [];
    const fn = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = urlOf(url);
      calls.push({ url: u, signal: init?.signal });
      if (calls.length === 1) {
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return new Response(KLINE_OK, { status: 200 });
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fn);
    const p = fetchAmountByDate('us', 'AAPL');
    const assertion = expect(p).resolves.toEqual(new Map([['2026-11-18', 12076857600]]));
    await vi.advanceTimersByTimeAsync(8_000);
    await assertion;
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toContain('secid=105.AAPL');
    expect(calls[1]!.url).toContain('secid=106.AAPL');
    expect(calls[0]!.signal?.aborted).toBe(true);
  });

  it('R4-09 响应体挂起 → 8s body 超时并继续下一候选', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const fn = (async (url: string | URL | Request) => {
      const u = urlOf(url);
      calls.push(u);
      if (calls.length === 1) {
        return {
          ok: true,
          status: 200,
          json: () => new Promise<unknown>(() => {}),
        } as unknown as Response;
      }
      return new Response(KLINE_OK, { status: 200 });
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fn);
    const p = fetchAmountByDate('us', 'AAPL');
    const assertion = expect(p).resolves.toEqual(new Map([['2026-11-18', 12076857600]]));
    await vi.advanceTimersByTimeAsync(8_000);
    await assertion;
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('secid=105.AAPL');
    expect(calls[1]).toContain('secid=106.AAPL');
  });

  it('全部候选失败 → 尝试完 105/106/107 后降级为空 Map（不抛）', async () => {
    const calls: string[] = [];
    const fn = (async (url: string | URL | Request) => {
      calls.push(urlOf(url));
      throw new Error('network down');
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fn);
    const amounts = await fetchAmountByDate('us', 'AAPL');
    expect(amounts.size).toBe(0);
    expect(calls).toHaveLength(3);
  });
});
