// Yahoo 采集链单测:collectYahooForDevice(RN 直连)+ collectYahooViaProxy
// (浏览器代理传输)。fake fetch 注入(house style 无 mock 框架——对齐
// yahoo.test.ts 的 handler 路由模式;采集器用全局 fetch,vi.stubGlobal 注入)。
// Android 真机不可达 → 以本单测代替真机冒烟(PRD 验收注记)。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryStore } from '../src/store-memory.ts';
import type { StoreLike } from '../src/store.ts';
import { setYahooStore, applyYahooCollectedToStore, type YahooCollectedPayload } from '../src/yahoo/applyYahooCollectedToStore.ts';
import { encodeMeta, yahooAnnualKey } from '../src/metaKeys.ts';
import { readCapitalStructure, readOverviewStale, readYahooAnnualRows, readYahooProfile } from '../src/storeInputs.ts';
import { collectYahooForDevice, collectYahooPayload, obtainA3, getCachedA3, invalidateA3Cache } from '../src/yahoo/deviceYahooCollect.ts';
import { YahooClient, YAHOO_REQUEST_TIMEOUT_MS } from '../src/yahoo/yahooClient.ts';
import { collectYahooViaProxy } from '../src/yahoo/webYahooCollect.ts';
import { dailyFresh, marketToday } from '../src/gates.ts';
import { collectForWeb, store as runnerStore } from '../app/lib/runner.ts';
import { setStore } from '../app/lib/runner.ts';
import { FileStore } from '../src/store-file.ts';

interface FetchCall {
  url: string;
  init?: RequestInit;
}

interface Route {
  match: (url: string) => boolean;
  respond: (call: FetchCall) => Response | Promise<Response>;
}

function makeGlobalFetch(routes: Route[]): FetchCall[] {
  const calls: FetchCall[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    calls.push({ url: u, init });
    const route = routes.find((r) => r.match(u));
    if (!route) throw new Error(`unexpected fetch: ${u}`);
    return route.respond(calls[calls.length - 1]);
  }) as unknown as typeof fetch;
  vi.stubGlobal('fetch', fn);
  return calls;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body === undefined ? '' : JSON.stringify(body), { status, headers });
}

function textResponse(text: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(text, { status, headers });
}

function chartBody(symbol: string): unknown {
  return {
    chart: {
      result: [
        {
          meta: {
            symbol,
            regularMarketPrice: 400,
            regularMarketDayHigh: 405,
            regularMarketDayLow: 395,
            regularMarketDayOpen: 396,
            regularMarketVolume: 12_345_678,
            currency: 'HKD',
            exchangeTimezoneName: 'Asia/Hong_Kong',
            firstTradeDate: 1_087_344_000, // 2004-06-16(腾讯 IPO 日)→ 分页 3 个 10 年窗口
            regularMarketTime: 1_700_086_400, // 与末根同日 → prevClose 取倒数第二根
          },
          timestamp: [1_700_000_000, 1_700_086_400],
          indicators: {
            quote: [
              { open: [396, 400], high: [405, 406], low: [395, 394], close: [400, 401], volume: [12_345_678, 9_000_000] },
            ],
          },
        },
      ],
    },
  };
}

const ERROR_CHART_BODY = { chart: { error: { code: 'Not Found', description: 'No data found' } } };
// B4 边:IPO 日——窗口仅今日一根(无前收来源);regularMarketTime 与末根同日
// (时区 Asia/Hong_Kong)→ prevCloseOf 命中 lastIsToday && bars.length<2。
function singleBarTodayBody(symbol: string): unknown {
  return {
    chart: {
      result: [
        {
          meta: {
            symbol,
            regularMarketPrice: 400,
            regularMarketDayHigh: 401,
            regularMarketDayLow: 399,
            regularMarketDayOpen: 400,
            regularMarketVolume: 12_345_678,
            currency: 'HKD',
            exchangeTimezoneName: 'Asia/Hong_Kong',
            firstTradeDate: 1_700_086_400 - 86_400 * 2, // IPO 日:窗口内仅一根
            regularMarketTime: 1_700_086_400,
          },
          timestamp: [1_700_086_400],
          indicators: {
            quote: [{ open: [400], high: [401], low: [399], close: [400], volume: [12_345_678] }],
          },
        },
      ],
    },
  };
}

// CR-00 回归:构造 N 根日 K(收盘号递增)。firstTradeDate = 首根 → 单页窗口。
function chartBodyWithBars(symbol: string, closes: number[]): unknown {
  const start = Date.UTC(2026, 3, 1) / 1000; // 2026-04-01
  const timestamps = closes.map((_, i) => start + i * 86_400);
  const last = closes[closes.length - 1];
  return {
    chart: {
      result: [
        {
          meta: {
            symbol,
            regularMarketPrice: last,
            regularMarketTime: timestamps[timestamps.length - 1],
            currency: 'USD',
            exchangeTimezoneName: 'America/New_York',
            firstTradeDate: start,
          },
          timestamp: timestamps,
          indicators: {
            quote: [
              {
                open: closes,
                high: closes.map((c) => c + 1),
                low: closes.map((c) => c - 1),
                close: closes,
                volume: closes.map(() => 1000),
              },
            ],
          },
        },
      ],
    },
  };
}

// HK 实测形状(2026-08-20):quarterly 模块键名为 incomeStatementHistory(仅 4 期),
// 年度模块 incomeStatementHistory 另 4 期(重叠 1231)→ 三源合并供 compose。
const HK_QUOTE_BODY = {
  quoteSummary: {
    result: [
      {
        price: { longName: '腾讯控股有限公司', regularMarketChangePercent: { raw: 0.005 }, regularMarketChange: { raw: 2 } },
        summaryDetail: {},
        defaultKeyStatistics: { sharesOutstanding: { raw: 9_300_000_000 }, floatShares: { raw: 9_000_000_000 } },
        incomeStatementHistoryQuarterly: {
          incomeStatementHistory: [
            { endDate: { fmt: '2026-06-30' }, totalRevenue: { raw: 1.2e11 }, netIncome: { raw: 2.2e10 }, dilutedEPS: { raw: 2.2 }, grossProfit: { raw: 6e10 } },
            { endDate: { fmt: '2025-12-31' }, totalRevenue: { raw: 1.1e11 }, netIncome: { raw: 2e10 }, dilutedEPS: { raw: 2.1 }, grossProfit: { raw: 5.5e10 } },
          ],
        },
        incomeStatementHistory: {
          incomeStatementHistory: [
            { endDate: { fmt: '2024-12-31' }, totalRevenue: { raw: 1e11 }, netIncome: { raw: 1.9e10 }, dilutedEPS: { raw: 2 }, grossProfit: { raw: 5e10 } },
            { endDate: { fmt: '2025-12-31' }, totalRevenue: { raw: 1.1e11 }, netIncome: { raw: 2e10 }, dilutedEPS: { raw: 2.1 }, grossProfit: { raw: 5.5e10 } }, // 与 quarterly 重叠期
          ],
        },
        balanceSheetHistoryQuarterly: {
          balanceSheetStatements: [
            { endDate: { fmt: '2026-06-30' }, totalStockholderEquity: { raw: 6.2e11 } },
            { endDate: { fmt: '2025-12-31' }, totalStockholderEquity: { raw: 6e11 } },
          ],
        },
        cashflowStatementHistoryQuarterly: {
          cashflowStatements: [
            { endDate: { fmt: '2026-06-30' }, operatingCashFlow: { raw: 3.2e10 } },
            { endDate: { fmt: '2025-12-31' }, operatingCashFlow: { raw: 3e10 } },
          ],
        },
      },
    ],
  },
};

const QUOTE_BODY = {
  quoteSummary: {
    result: [
      {
        price: {
          longName: '腾讯控股有限公司',
          regularMarketChangePercent: { raw: 0.005 },
          regularMarketChange: { raw: 2 },
        },
        summaryDetail: { trailingPE: { raw: 20 } },
        defaultKeyStatistics: {
          sharesOutstanding: { raw: 9_300_000_000 },
          floatShares: { raw: 9_000_000_000 },
          marketCap: { raw: 3_720_000_000_000 },
        },
        incomeStatementHistoryQuarterly: {
          incomeStatementStatements: [
            { endDate: { raw: 1_706_000_000, fmt: '2024-03-31' }, totalRevenue: { raw: 1e11 }, netIncome: { raw: 2e10 }, dilutedEPS: { raw: 2.1 }, grossProfit: { raw: 5e10 } },
            { endDate: { raw: 1_686_000_000, fmt: '2023-12-31' }, totalRevenue: { raw: 9e10 }, netIncome: { raw: 1.8e10 }, dilutedEPS: { raw: 1.9 }, grossProfit: { raw: 4.5e10 } },
          ],
        },
        balanceSheetHistoryQuarterly: {
          balanceSheetStatements: [
            { endDate: { fmt: '2024-03-31' }, totalStockholderEquity: { raw: 6e11 } },
            { endDate: { fmt: '2023-12-31' }, totalStockholderEquity: { raw: 5.8e11 } },
          ],
        },
        cashflowStatementHistoryQuarterly: {
          cashflowStatements: [
            { endDate: { fmt: '2024-03-31' }, operatingCashFlow: { raw: 3e10 } },
            { endDate: { fmt: '2023-12-31' }, operatingCashFlow: { raw: 2.8e10 } },
          ],
        },
        // 公司画像/分析师预期模块（composeYahooProfile 消费；实测 0700.HK 形状）
        assetProfile: {
          sector: 'Communication Services',
          industry: 'Internet Content & Information',
          country: 'China',
          website: 'https://www.tencent.com',
          fullTimeEmployees: 105_417,
          longBusinessSummary: '腾讯控股有限公司是一家互联网增值服务提供商。',
        },
        calendarEvents: {
          earnings: {
            earningsDate: [{ raw: 1_794_989_400, fmt: '2026-11-18' }],
            isEarningsDateEstimate: false,
          },
        },
        earningsTrend: {
          trend: [
            { period: '0q', earningsEstimate: { avg: { raw: 6.78 } } },
            { period: '+1y', earningsEstimate: { avg: { raw: 32.5 } } },
          ],
        },
        financialData: {
          targetMeanPrice: { raw: 641.12 },
          targetHighPrice: { raw: 783.97 },
          targetLowPrice: { raw: 367.74 },
          recommendationKey: 'strong_buy',
          recommendationMean: { raw: 1.39535 },
          numberOfAnalystOpinions: { raw: 41 },
        },
        majorHoldersBreakdown: {
          insidersPercentHeld: { raw: 0.31727 },
          institutionsPercentHeld: { raw: 0.25082 },
        },
      },
    ],
  },
};

describe('collectYahooForDevice(RN 直连,fake fetch)', () => {
  let store: StoreLike;

  beforeEach(() => {
    store = new InMemoryStore();
    setYahooStore(store);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers(); // F55:分页用例钉死时钟(vi.useFakeTimers 同文件其余 describe 亦复用)
  });

  it('0700.HK 全链:候选 chart → 市场时区 bars/快照/quoteSummary 合成 → 入库(名称/概览/报告/日期戳)', async () => {
    // F55:分页窗口数由 now-firstTradeDate 推导(10 年窗口),真实时钟 ~2034-06 翻
    // 4 窗口 → 断言失效;钉死 2026-08-20(与下方 collectForWeb 用例同款)。
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-20T02:00:00Z'));
    const calls = makeGlobalFetch([
      { match: (u) => u.startsWith('https://fc.yahoo.com'), respond: () => jsonResponse({}, 200, { 'set-cookie': 'A3=device-a3; Path=/' }) },
      {
        match: (u) => u.includes('/v8/finance/chart/'),
        respond: (c) => jsonResponse(chartBody(c.url.split('/chart/')[1].split('?')[0])),
      },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse(QUOTE_BODY) },
    ]);
    const out = await collectYahooForDevice('0700.HK');
    expect(out.f10Text).toBeNull();
    expect(out.name).toBe('腾讯控股有限公司');
    expect(out.snapshot?.price).toBe(400);
    // meta 无 previousClose → 由 bars 推算(末根为当日 → 倒数第二根收盘 400)
    expect((out.snapshot as { prevClose?: number } | null)?.prevClose).toBe(400);
    expect(out.capital?.zongguben).toBe(9_300_000_000);
    const stock = store.getStock('0700.HK');
    expect(stock?.name).toBe('腾讯控股有限公司');
    expect(stock?.overview?.currency).toBe('HKD');
    expect(stock?.overviewLastUpdate).toBe(marketToday('hk'));
    // 日期戳 = **末根 bar 的日期**（P1 2026-11-21）：旧实现无条件盖"今天"，而本
    // 夹具末根是 2023-11-16 —— 盘前/跨日补采时盖今天会让当天剩余的 run 判
    // dailyFresh → skipDaily → 当天真正的 bar 永远进不了库（报告变成
    // "今天的价 + 昨天的 MA/RSI"）。戳必须忠于库里实际的最后一根。
    expect(stock?.lastDataUpdate).toBe('2023-11-16');
    const bars = store.getDatas('0700.HK');
    expect(bars).toHaveLength(2);
    expect(bars[0].date).toBe('2023-11-15'); // unix 秒 → 市场时区(Asia/Hong_Kong)
    expect(bars[0].volume).toBe(12_345_678); // volume 原样股数
    expect(store.getPerformanceReports('0700.HK')).toHaveLength(2);
    // 公司画像/股本写入 hk/us 专属 meta 键（DataScreen 与 pipeline 块 1.5 读）
    // 2026-11-28 起这些键存的是信封 {v,data} —— 测试走读取面，不自己拆信封。
    const profileMeta = readYahooProfile(store, '0700.HK');
    expect(profileMeta?.industry).toBe('Internet Content & Information');
    expect(profileMeta?.targetMeanPrice).toBe(641.12);
    expect(profileMeta?.recommendationKey).toBe('strong_buy');
    // HK 分母 = 已发行股份（sharesOutstanding）：capital.liutongguben 与 zongguben 同值
    expect(readCapitalStructure(store, '0700.HK')).toEqual({
      zongguben: 9_300_000_000,
      liutongguben: 9_300_000_000,
    });
    // 涨速/5分钟涨跌：盘中 5 分钟K 现算（本 mock 复用日K体 → 末两根收盘 400→401）
    expect(stock?.overview?.momentum).toBeCloseTo(((401 - 400) / 400) * 100, 6);
    expect(stock?.overview?.change_percent_5min).toBeCloseTo(((401 - 400) / 400) * 100, 6);
    // 存储形 '.HK' → 原符号优先试探 1 次(range=5d);全量日K period 分页 3 窗口;
    // 盘中 5 分钟K 1 次(涨速/5分钟涨跌)
    expect(calls.filter((c) => c.url.includes('/v8/finance/chart/'))).toHaveLength(5);
  });

  it('CR-25:chart volume 缺失(停牌/半日市)→ bars.volume = null 未知，不伪造 0', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-20T02:00:00Z'));
    const body = chartBody('0700.HK') as {
      chart: { result: Array<{ indicators: { quote: Array<{ volume: unknown[] }> } }> };
    };
    body.chart.result[0].indicators.quote[0].volume = [null, null];
    makeGlobalFetch([
      { match: (u) => u.startsWith('https://fc.yahoo.com'), respond: () => jsonResponse({}, 200, { 'set-cookie': 'A3=device-a3; Path=/' }) },
      { match: (u) => u.includes('/v8/finance/chart/'), respond: () => jsonResponse(body) },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse(QUOTE_BODY) },
    ]);
    await collectYahooForDevice('0700.HK');
    const bars = store.getDatas('0700.HK');
    expect(bars).toHaveLength(2);
    expect(bars.map((b) => b.volume)).toEqual([null, null]); // 旧行为:两者均为 0
  });

  it('CR-00:change_percent_60d 取最近 61 根收盘,不是上市首日累计涨幅', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-20T02:00:00Z'));
    const closes = Array.from({ length: 80 }, (_, i) => 100 + i); // 100..179
    makeGlobalFetch([
      { match: (u) => u.startsWith('https://fc.yahoo.com'), respond: () => jsonResponse({}, 200, { 'set-cookie': 'A3=device-a3; Path=/' }) },
      { match: (u) => u.includes('/v8/finance/chart/'), respond: () => jsonResponse(chartBodyWithBars('AAPL', closes)) },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse(QUOTE_BODY) },
    ]);
    await collectYahooForDevice('AAPL');
    const overview = store.getStock('AAPL')!.overview!;
    // 最后 61 根 = closes[19..79] = 119 → 179
    expect(overview.change_percent_60d).toBeCloseTo(((179 - 119) / 119) * 100, 6);
    expect(store.getDatas('AAPL')).toHaveLength(80);
  });

  it('US 真机全链 chart 形状:无候选试探、单符号 AAPL、1 试探 + 3 分页 + 1 盘中 = 5 次', async () => {
    // 2026-11-19 删 Finnhub 后重建:原先这组形状断言夹在「E4 device×finnhub」用例里
    // (同一用例既验 Finnhub 合并又验 us chart 形状),删 Finnhub 时连带消失。
    // 剩余 us device 用例只验 60 日涨跌幅/名称,不验调用形状。
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-20T02:00:00Z'));
    const calls = makeGlobalFetch([
      { match: (u) => u.startsWith('https://fc.yahoo.com'), respond: () => jsonResponse({}, 200, { 'set-cookie': 'A3=device-a3; Path=/' }) },
      { match: (u) => u.includes('/v8/finance/chart/'), respond: (c) => jsonResponse(chartBody(c.url.split('/chart/')[1].split('?')[0])) },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse(QUOTE_BODY) },
    ]);
    const out = await collectYahooForDevice('AAPL');
    const chartCalls = calls.filter((c) => c.url.includes('/v8/finance/chart/'));
    expect(chartCalls).toHaveLength(5); // probe(5d) 1 + 全量分页 3 + 盘中 5 分钟K 1
    expect(chartCalls.every((c) => c.url.includes('/chart/AAPL?'))).toBe(true); // us 无候选互探:原样单符号
    expect(out.name).not.toBe('');
  });

  it('quoteSummary crumb 失败 → warn 降级:概览仅 chart meta 字段、reports 空,不抛错', async () => {
    const calls = makeGlobalFetch([
      { match: (u) => u.startsWith('https://fc.yahoo.com'), respond: () => jsonResponse({}, 200, { 'set-cookie': 'A3=device-a3; Path=/' }) },
      { match: (u) => u.includes('/v8/finance/chart/'), respond: () => jsonResponse(chartBody('0700.HK')) },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      // 401 恒失败:client 清 crumb 刷新重试一次后抛 YahooApiError → 调用方降级
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse({ error: { code: 'Unauthorized' } }, 401) },
    ]);
    const out = await collectYahooForDevice('0700.HK'); // 不抛(分析继续)
    const stock = store.getStock('0700.HK');
    expect(stock?.overview?.currency).toBe('HKD'); // chart meta 可映射字段仍在
    expect(Number.isNaN(stock?.overview?.pe_dynamic)).toBe(true); // summary 缺失 → NaN(InMemory 不序列化)
    expect(store.getPerformanceReports('0700.HK')).toHaveLength(0);
    expect(store.getDatas('0700.HK')).toHaveLength(2); // 日K 不受影响
    expect(out.name).toBeNull();
    expect(calls.filter((c) => c.url.includes('/v10/finance/quoteSummary/'))).toHaveLength(2); // 401 → 刷新重试
  });
  it('B4:今日单 bar(IPO 日边,无前收来源)→ prevClose 不注入 → change_percent/prev_close NaN(与 CN 一致)', async () => {
    makeGlobalFetch([
      { match: (u) => u.startsWith('https://fc.yahoo.com'), respond: () => jsonResponse({}, 200, { 'set-cookie': 'A3=device-a3; Path=/' }) },
      { match: (u) => u.includes('/v8/finance/chart/'), respond: () => jsonResponse(singleBarTodayBody('0700.HK')) },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      // quoteSummary 401 → 降级(无 price.regularMarketChangePercent)→ change_pct 仅能由 prevClose
      // 推算:正是 B4 单 bar 边暴露面(修复前 prevClose=今日收盘 400 → change_pct=0,不对称)
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse({ error: { code: 'Unauthorized' } }, 401) },
    ]);
    const out = await collectYahooForDevice('0700.HK');
    expect((out.snapshot as { prevClose?: number } | null)?.prevClose).toBeNaN(); // 不注入今日收盘
    const overview = store.getStock('0700.HK')?.overview;
    expect(Number.isNaN(overview?.change_percent)).toBe(true); // divide(NaN) → NaN,对齐 CN bars<2
    expect(Number.isNaN(overview?.prev_close)).toBe(true);
    expect(Number.isNaN(overview?.change_amount)).toBe(true);
    expect(Number.isNaN(overview?.amplitude)).toBe(true);
  });

  it('B4 回归:双 bar 今日末根 → 倒数第二根注入,降级路径 change_percent 仍有限', async () => {
    makeGlobalFetch([
      { match: (u) => u.startsWith('https://fc.yahoo.com'), respond: () => jsonResponse({}, 200, { 'set-cookie': 'A3=device-a3; Path=/' }) },
      { match: (u) => u.includes('/v8/finance/chart/'), respond: () => jsonResponse(chartBody('0700.HK')) },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse({ error: { code: 'Unauthorized' } }, 401) },
    ]);
    const out = await collectYahooForDevice('0700.HK');
    expect((out.snapshot as { prevClose?: number } | null)?.prevClose).toBe(400); // 倒数第二根收盘
    const overview = store.getStock('0700.HK')?.overview;
    expect(overview?.prev_close).toBe(400);
    expect(overview?.change_percent).toBe(0); // (400-400)/400×100:有限值而非 NaN
  });

  it('HK 候选全败(无效符号 chart error 壳)→ 抛 无法解析港股代码', async () => {
    const calls = makeGlobalFetch([
      { match: (u) => u.includes('/v8/finance/chart/'), respond: () => jsonResponse(ERROR_CHART_BODY) },
    ]);
    await expect(collectYahooForDevice('00700')).rejects.toThrow('无法解析港股代码');
    // '00700' → 候选 ['0700.HK', '00700.HK', '700.HK(零剥离)'] 逐个试探
    expect(calls.filter((c) => c.url.includes('/v8/finance/chart/'))).toHaveLength(3);
  });

  it('F35:US 候选全败 → 抛 无法解析美股代码(共享链文案按市场区分)', async () => {
    const calls = makeGlobalFetch([
      { match: (u) => u.includes('/v8/finance/chart/'), respond: () => jsonResponse(ERROR_CHART_BODY) },
    ]);
    await expect(collectYahooForDevice('ZZZZ')).rejects.toThrow('无法解析美股代码');
    expect(calls.filter((c) => c.url.includes('/v8/finance/chart/'))).toHaveLength(1); // US 无候选试探
  });

  it('HK 形状收入表(quarterly 键名 incomeStatementHistory + 年度模块)→ 合并入 payload;store PK 去重后唯一', async () => {
    const store = new InMemoryStore();
    setYahooStore(store);
    makeGlobalFetch([
      {
        match: (u) => u.includes('/v8/finance/chart/'),
        respond: (c) => jsonResponse(chartBody(c.url.split('/chart/')[1].split('?')[0])),
      },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse(HK_QUOTE_BODY) },
    ]);
    const client = new YahooClient(undefined, () => 'fake-a3'); // cookieProvider 注入,免 fc 请求
    const payload = await collectYahooPayload(client, '0700.HK');
    // 2 quarterly + 2 annual(含 1 重叠期)→ 8 行契约同源合并(不去重,store PK 幂等)
    expect(payload.reports).toHaveLength(4);
    expect(payload.reports.map((r) => r.report_date)).toEqual(['20241231', '20251231', '20251231', '20260630']);
    const out = applyYahooCollectedToStore(store, payload, 'hk');
    expect(out.capital?.zongguben).toBe(9_300_000_000);
    // 2026-11-19 起：年度行→ yahoo-annual: meta（与季度行同日在 performance_reports
    // 的 PK 上相撞），季度行仍按 report_date 去重入库。
    const stored = store.getPerformanceReports('0700.HK');
    expect(stored.map((r) => r.report_date)).toEqual(['20251231', '20260630']);
    expect(readYahooAnnualRows(store, '0700.HK').map((r) => r.report_date)).toEqual([
      '20241231',
      '20251231',
    ]);
  });

  // P2（评审 2026-11-21）：年度行以前是**整段替换**。quoteSummary 的年度模块是
  // 固定 ~4 期窗口，一次截断/降级的 200 响应会把更早的 FY 行永久抹掉。
  it('年度行按 report_date 与既有 meta 合并:不丢更早的 FY', async () => {
    const store = new InMemoryStore();
    // 盘上已有两期更早的年度行(模拟上一轮采集存下的)
    store.setMeta(
      yahooAnnualKey('0700.HK'),
      encodeMeta([
        { report_date: '20231231', fields: { period_kind: 'FY', revenue: 1 } },
        { report_date: '20241231', fields: { period_kind: 'FY', revenue: 2 } },
      ]),
    );
    const payload: YahooCollectedPayload = {
      ticker: '0700.HK',
      name: '腾讯控股',
      bars: [],
      snapshot: null,
      overview: {},
      // 本轮只回了 1 期年度(降级:窗口被截)
      reports: [{ report_date: '20251231', fields: { period_kind: 'FY', revenue: 3 } }],
      profile: null,
      capital: { zongguben: 9_300_000_000, liutongguben: 9_000_000_000 },
    };
    applyYahooCollectedToStore(store, payload, 'hk');
    expect(readYahooAnnualRows(store, '0700.HK').map((r) => r.report_date)).toEqual([
      '20231231',
      '20241231',
      '20251231',
    ]);
  });

  it('年度行同日期被新值覆盖(合并时 incoming 胜)', async () => {
    const store = new InMemoryStore();
    store.setMeta(
      yahooAnnualKey('0700.HK'),
      encodeMeta([{ report_date: '20251231', fields: { period_kind: 'FY', revenue: 1 } }]),
    );
    applyYahooCollectedToStore(
      store,
      {
        ticker: '0700.HK',
        name: '腾讯控股',
        bars: [],
        snapshot: null,
        overview: {},
        reports: [{ report_date: '20251231', fields: { period_kind: 'FY', revenue: 999 } }],
        profile: null,
        capital: { zongguben: 9_300_000_000, liutongguben: 9_000_000_000 },
      },
      'hk',
    );
    const rows = readYahooAnnualRows(store, '0700.HK');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.fields.revenue).toBe(999);
  });

  it('HK 5 位输入:09988 → 首候选 9988.HK(官方 4 位码)命中;5 位原样形不再试探', async () => {
    vi.useFakeTimers(); // F55:同 0700.HK 全链用例,分页窗口数钉死于 2026-08-20
    vi.setSystemTime(new Date('2026-08-20T02:00:00Z'));
    const store = new InMemoryStore();
    setYahooStore(store);
    const calls = makeGlobalFetch([
      {
        match: (u) => u.includes('/v8/finance/chart/'),
        respond: (c) => {
          const sym = c.url.split('/chart/')[1].split('?')[0];
          if (sym === '9988.HK') return jsonResponse(chartBody(sym));
          return jsonResponse({ chart: { error: { code: 'Not Found' } } }, 404);
        },
      },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse(QUOTE_BODY) },
    ]);
    const client = new YahooClient(undefined, () => 'fake-a3');
    const payload = await collectYahooPayload(client, '09988');
    expect(payload.ticker).toBe('9988.HK'); // 4 位官方码 = store 键(normalizeTicker 首候选一致)
    // 试探 1 次(9988.HK 首候选即命中)+ 全量日K 分页 3 窗口 + 盘中 5 分钟K 1 次
    expect(calls.filter((c) => c.url.includes('/v8/finance/chart/'))).toHaveLength(5);
    expect(calls[0].url).toContain('/chart/9988.HK?');
    expect(applyYahooCollectedToStore(store, payload, 'hk').name).toBe('腾讯控股有限公司');
  });

  it('skipDaily(同日已采集)→ bars 置空且保留既有日K/概览仍入库', async () => {
    const before = new InMemoryStore();
    setYahooStore(before);
    // 预置既有日K + 同日戳(触发 resolveSkipGates skipDaily;addDatas 会重写
    // lastDataUpdate 为末根日期,故先 addDatas 再 putStock 覆盖为今天)
    before.addDatas('0700.HK', [{ date: '2024-01-02', open: 1, close: 2, high: 3, low: 1, volume: 100 }]);
    before.putStock({
      ticker: '0700.HK',
      name: '腾讯',
      overview: null,
      overviewLastUpdate: null,
      lastDataUpdate: marketToday('hk'),
    });
    const calls = makeGlobalFetch([
      { match: (u) => u.startsWith('https://fc.yahoo.com'), respond: () => jsonResponse({}, 200, { 'set-cookie': 'A3=device-a3; Path=/' }) },
      { match: (u) => u.includes('/v8/finance/chart/'), respond: () => jsonResponse(chartBody('0700.HK')) },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse(QUOTE_BODY) },
    ]);
    await collectYahooForDevice('0700.HK');
    // chart 仍拉(快照/meta/概览部分 fresh)+ 盘中 5 分钟K,bars 置空 → 既有日K 不清空
    expect(calls.filter((c) => c.url.includes('/v8/finance/chart/'))).toHaveLength(2);
    expect(before.getDatas('0700.HK')).toHaveLength(1);
    expect(before.getDatas('0700.HK')[0].date).toBe('2024-01-02');
    expect(before.getStock('0700.HK')?.overview?.currency).toBe('HKD');
    expect(before.getStock('0700.HK')?.lastDataUpdate).toBe(marketToday('hk'));
  });
  // R4-01:skipDaily 时 bars 未更新,payload 不得带 unadjusted:null(否则
  // applyCollected 按「已复权」写空串,清掉既有未复权警告而旧 bars 未更新)。
  it('R4-01:skipDaily 不清除既有 unadjusted 标记,且 payload 省略 unadjusted 字段', async () => {
    const store = new InMemoryStore();
    setYahooStore(store);
    store.addDatas('0700.HK', [{ date: '2024-01-02', open: 1, close: 2, high: 3, low: 1, volume: 100 }]);
    store.putStock({
      ticker: '0700.HK',
      name: '腾讯',
      overview: null,
      overviewLastUpdate: null,
      lastDataUpdate: marketToday('hk'),
    });
    store.setMeta('unadjusted:0700.HK', '既有未复权原因');
    makeGlobalFetch([
      { match: (u) => u.startsWith('https://fc.yahoo.com'), respond: () => jsonResponse({}, 200, { 'set-cookie': 'A3=device-a3; Path=/' }) },
      { match: (u) => u.includes('/v8/finance/chart/'), respond: () => jsonResponse(chartBody('0700.HK')) },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse(QUOTE_BODY) },
    ]);
    await collectYahooForDevice('0700.HK');
    expect(store.getMeta('unadjusted:0700.HK')).toBe('既有未复权原因');

    const client = new YahooClient(undefined, () => 'fake-a3');
    const payload = await collectYahooPayload(client, '0700.HK', { skipDaily: true });
    expect(payload.unadjusted).toBeUndefined();
    expect('unadjusted' in payload).toBe(false);
  });

  // backlog #3:分页窗口 200 + error 壳被静默丢弃 → 截断序列覆盖全量历史;
  // 全部分页窗口皆空时还会让 unadjusted 按已复权清掉既有标记。
  it('backlog#3:分页窗口 error 壳 → 抛错且不覆盖既有日K(不静默截断)', async () => {
    const store = new InMemoryStore();
    setYahooStore(store);
    store.addDatas('0700.HK', [
      { date: '2024-01-02', open: 1, close: 2, high: 3, low: 1, volume: 100 },
      { date: '2024-01-03', open: 1, close: 2, high: 3, low: 1, volume: 100 },
    ]);
    let pagingCalls = 0;
    makeGlobalFetch([
      { match: (u) => u.startsWith('https://fc.yahoo.com'), respond: () => jsonResponse({}, 200, { 'set-cookie': 'A3=device-a3; Path=/' }) },
      {
        match: (u) => u.includes('/v8/finance/chart/'),
        respond: (c) => {
          if (c.url.includes('period1=')) {
            pagingCalls += 1;
            if (pagingCalls === 1) return jsonResponse(ERROR_CHART_BODY);
          }
          return jsonResponse(chartBody('0700.HK'));
        },
      },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse(QUOTE_BODY) },
    ]);
    await expect(collectYahooForDevice('0700.HK')).rejects.toThrow(/分页窗口无效/);
    expect(store.getDatas('0700.HK')).toHaveLength(2);
  });

  it('backlog#3:全部分页窗口 error 壳 → 抛错且不清既有 unadjusted 标记', async () => {
    const store = new InMemoryStore();
    setYahooStore(store);
    store.addDatas('0700.HK', [{ date: '2024-01-02', open: 1, close: 2, high: 3, low: 1, volume: 100 }]);
    store.setMeta('unadjusted:0700.HK', '旧未复权原因');
    makeGlobalFetch([
      { match: (u) => u.startsWith('https://fc.yahoo.com'), respond: () => jsonResponse({}, 200, { 'set-cookie': 'A3=device-a3; Path=/' }) },
      {
        match: (u) => u.includes('/v8/finance/chart/'),
        respond: (c) => jsonResponse(c.url.includes('period1=') ? ERROR_CHART_BODY : chartBody('0700.HK')),
      },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse(QUOTE_BODY) },
    ]);
    await expect(collectYahooForDevice('0700.HK')).rejects.toThrow(/分页窗口无效/);
    expect(store.getMeta('unadjusted:0700.HK')).toBe('旧未复权原因');
    expect(store.getDatas('0700.HK')).toHaveLength(1);
  });

  // S2-1(评审 2026-11-08):skipDaily 时 bars 为空、prevClose 无从推算,chart meta 的
  // chartPreviousClose 是「5 日窗口之前」的收盘(≠ 昨收);旧实现直接回退并把
  // ≈5 个交易日陈旧的值覆盖进 store(mergeOverview 只在非有限值时才保留旧值)。
  it('S2-1:skipDaily 且 meta 无 previousClose → 不把 chartPreviousClose 写进概览', async () => {
    const before = new InMemoryStore();
    setYahooStore(before);
    before.putStock({
      ticker: '0700.HK',
      name: '腾讯',
      overview: { prev_close: 100 } as never,
      overviewLastUpdate: null,
      lastDataUpdate: marketToday('hk'),
    });
    makeGlobalFetch([
      { match: (u) => u.startsWith('https://fc.yahoo.com'), respond: () => jsonResponse({}, 200, { 'set-cookie': 'A3=device-a3; Path=/' }) },
      {
        match: (u) => u.includes('/v8/finance/chart/'),
        respond: () => {
          const body = chartBody('0700.HK') as { chart: { result: Array<{ meta: Record<string, unknown> }> } };
          body.chart.result[0].meta['chartPreviousClose'] = 50; // 5 日窗口前的收盘
          return jsonResponse(body);
        },
      },
      { match: (u) => u.includes('/v1/test/getcrumb'), respond: () => textResponse('crumb-abc') },
      { match: (u) => u.includes('/v10/finance/quoteSummary/'), respond: () => jsonResponse(QUOTE_BODY) },
    ]);
    await collectYahooForDevice('0700.HK');
    // 保守旧值:旧实现会写成 50(5 个交易日陈旧,且比真值更「新」所以 merge 不拦)
    expect(before.getStock('0700.HK')?.overview?.prev_close).toBe(100);
  });

});

describe('C3 A3 缓存对(getCachedA3/invalidateA3Cache)+ device 接线吊销自愈', () => {
  let store: StoreLike;

  beforeEach(() => {
    invalidateA3Cache(); // 模块级缓存跨用例残留清零(隔离)
    store = new InMemoryStore();
    setYahooStore(store);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('obtainA3 回填缓存 → getCachedA3 命中;invalidate 后重读 null,下次加载取新值', async () => {
    let fcCalls = 0;
    makeGlobalFetch([
      {
        match: (u) => u.startsWith('https://fc.yahoo.com'),
        respond: () => {
          fcCalls += 1;
          return jsonResponse({}, 200, { 'set-cookie': `A3=cached-${fcCalls}; Path=/` });
        },
      },
    ]);
    expect(await obtainA3()).toBe('cached-1');
    expect(getCachedA3()).toBe('cached-1'); // 同步 getter 读到回填值
    invalidateA3Cache();
    expect(getCachedA3()).toBeNull(); // 失效即重读为 null(getter 语义)
    expect(await obtainA3()).toBe('cached-2'); // 下次加载重新取新 A3
    expect(fcCalls).toBe(2);
  });

  it('A3 吊销场景(device 接线):首链 401 → 失效钩子 → 刷新走新 A3 → 全链成功入库', async () => {
    let fcCalls = 0;
    let crumbCalls = 0;
    let qsCalls = 0;
    const calls = makeGlobalFetch([
      {
        match: (u) => u.startsWith('https://fc.yahoo.com'),
        respond: () => {
          fcCalls += 1;
          return jsonResponse({}, 200, { 'set-cookie': `A3=device-${fcCalls}; Path=/` });
        },
      },
      { match: (u) => u.includes('/v8/finance/chart/'), respond: () => jsonResponse(chartBody('AAPL')) },
      {
        match: (u) => u.includes('/v1/test/getcrumb'),
        respond: () => {
          crumbCalls += 1;
          return textResponse(`crumb-${crumbCalls}`);
        },
      },
      {
        match: (u) => u.includes('/v10/finance/quoteSummary/'),
        respond: () => {
          qsCalls += 1;
          return qsCalls === 1 ? jsonResponse({ error: { code: 'Unauthorized' } }, 401) : jsonResponse(QUOTE_BODY);
        },
      },
    ]);
    await obtainA3(); // 预热缓存(模拟上一轮 collect 留下的旧 A3='device-1')
    const out = await collectYahooForDevice('AAPL');
    expect(out.name).toBe('腾讯控股有限公司'); // 吊销自愈后全链成功
    const crumbCookies = calls
      .filter((c) => c.url.includes('/v1/test/getcrumb'))
      .map((c) => (c.init?.headers as Record<string, string> | undefined)?.['Cookie']);
    // 首链用预热旧值;吊销失效后**不得复用旧 A3**——真机走 cookie jar 模式
    // (RN/XHR 读不到 Set-Cookie),刷新链不带 Cookie 头,由 native jar 提供新值
    // (fc 重取 1 次见下)。header 模式下的「新 A3 上链」由 test/yahoo.test.ts 覆盖。
    expect(crumbCookies).toEqual(['A3=device-1', undefined]);
    expect(fcCalls).toBe(2); // 预热 1 次 + 吊销后重取恰 1 次(无双发)
    expect(qsCalls).toBe(2); // 401 → 刷新重试一次
    expect(store.getStock('AAPL')?.overview?.currency).toBe('HKD');
    expect(store.getPerformanceReports('AAPL')).toHaveLength(2);
  });
});

describe('collectYahooViaProxy(浏览器 → /yahoo-collect)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('CR-10:200 + HTML 非 JSON → 可读错误(不抛 Cannot read properties of null)', async () => {
    makeGlobalFetch([{ match: () => true, respond: () => textResponse('<html>proxy crashed</html>', 200) }]);
    await expect(collectYahooViaProxy('AAPL', 'https://app.example.com')).rejects.toThrow(/非预期载荷/);
  });

  it('POST body {ticker} + skipDaily 查询参数 → payload 入库 → WebCollectResult', async () => {
    const store = new InMemoryStore();
    setYahooStore(store);
    const payload = {
      ticker: 'AAPL',
      name: 'Apple Inc.',
      bars: [{ date: '2024-01-02', open: 190, close: 191, high: 192, low: 189, volume: 50_000_000 }],
      snapshot: { price: 191, high: 192, low: 189, open: 190, volume: 50_000_000, amount: NaN, prevClose: 190 },
      overview: { ticker: 'AAPL', name: 'Apple Inc.', currency: 'USD' },
      reports: [{ report_date: '20240331', fields: { eps: 1.5 } }],
      capital: { zongguben: 1.5e10, liutongguben: 1.4e10 },
      skipDaily: true,
    };
    const calls: FetchCall[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return jsonResponse(payload);
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fakeFetch);
    const out = await collectYahooViaProxy('AAPL', 'http://localhost:8090', { skipDaily: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://localhost:8090/yahoo-collect?skipDaily=1');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ ticker: 'AAPL' });
    expect(out.name).toBe('Apple Inc.');
    expect(out.f10Text).toBeNull();
    expect(out.capital?.zongguben).toBe(1.5e10);
    const stock = store.getStock('AAPL');
    expect(stock?.name).toBe('Apple Inc.');
    expect(stock?.overview?.currency).toBe('USD');
    expect(stock?.overviewLastUpdate).toBe(marketToday('us'));
    expect(stock?.lastDataUpdate).toBe(marketToday('us'));
    expect(store.getDatas('AAPL')).toHaveLength(1);
    expect(store.getPerformanceReports('AAPL')).toHaveLength(1);
  });

  it('缺省不带查询参数 = 全量', async () => {
    const store = new InMemoryStore();
    setYahooStore(store);
    const calls: FetchCall[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return jsonResponse({
        ticker: 'AAPL', name: null, bars: [], snapshot: null, overview: { ticker: 'AAPL', currency: 'USD' },
        reports: [], capital: { zongguben: NaN, liutongguben: NaN },
      });
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fakeFetch);
    await collectYahooViaProxy('AAPL', 'http://localhost:8090');
    expect(calls[0].url).toBe('http://localhost:8090/yahoo-collect');
  });

  it('S6:EXPO_PUBLIC_SOA_ACCESS_TOKEN 已设 → /yahoo-collect 带 X-SOA-Token(Content-Type 不变)', async () => {
    const store = new InMemoryStore();
    setYahooStore(store);
    const calls: FetchCall[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return jsonResponse({
        ticker: 'AAPL', name: null, bars: [], snapshot: null, overview: { ticker: 'AAPL', currency: 'USD' },
        reports: [], capital: { zongguben: NaN, liutongguben: NaN },
      });
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fakeFetch);
    const old = process.env.EXPO_PUBLIC_SOA_ACCESS_TOKEN;
    try {
      process.env.EXPO_PUBLIC_SOA_ACCESS_TOKEN = 'sekrit';
      await collectYahooViaProxy('AAPL', 'http://localhost:8090');
      const headers = (calls[0].init?.headers ?? {}) as Record<string, string>;
      expect(headers['X-SOA-Token']).toBe('sekrit');
      expect(headers['Content-Type']).toBe('application/json');
    } finally {
      if (old === undefined) delete process.env.EXPO_PUBLIC_SOA_ACCESS_TOKEN;
      else process.env.EXPO_PUBLIC_SOA_ACCESS_TOKEN = old;
    }
  });

  it('HTTP 非 2xx → 解析 {error} 抛 Error(对齐 collectViaProxy 语义)', async () => {
    vi.stubGlobal(
      'fetch',
      (async () => jsonResponse({ error: '非法代码' }, 400)) as unknown as typeof fetch,
    );
    await expect(collectYahooViaProxy('AAPL', 'http://localhost:8090')).rejects.toThrow(
      'Yahoo 采集失败(400):非法代码',
    );
  });

  it('CN ticker 进 Yahoo 链 → 抛(接线兜底,不发请求)', async () => {
    const fn = vi.fn();
    vi.stubGlobal('fetch', fn);
    await expect(collectYahooViaProxy('600036', 'http://localhost:8090')).rejects.toThrow(
      '非港美股代码:600036',
    );
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('collectForWeb 市场分派(runner 接线:us → /yahoo-collect + 同日跳过门)', () => {
  beforeEach(() => {
    // F10:close() 为终态(排空 pending 写 + 禁后续写穿)——复位须换新实例;
    // setStore live binding:runnerStore 绑定同步指向新实例,与 yahoo store 同实例
    runnerStore.close();
    setStore(new FileStore());
    setYahooStore(runnerStore); // 与 runner 模块级 store 同实例(生产接线一致)
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    runnerStore.close();
  });

  it('us 同日已采集 → skipDaily=1 查询参数(不重拉日K);概览仍入库', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-20T02:00:00Z')); // 纽约今天 2026-08-19
    runnerStore.putStock({
      ticker: 'AAPL',
      name: 'Apple',
      overview: null,
      overviewLastUpdate: null,
      lastDataUpdate: marketToday('us'),
    });
    const payload = {
      ticker: 'AAPL',
      name: 'Apple Inc.',
      bars: [],
      snapshot: null,
      overview: { ticker: 'AAPL', name: 'Apple Inc.', currency: 'USD', pe_dynamic: 30 },
      reports: [],
      capital: { zongguben: 1.5e10, liutongguben: 1.4e10 },
      skipDaily: true,
    };
    const calls: FetchCall[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.includes('/yahoo-collect')) return jsonResponse(payload);
      throw new Error(`unexpected url: ${url}`);
    }) as unknown as typeof fetch;
    vi.stubGlobal('location', { origin: 'http://test' });
    vi.stubGlobal('fetch', fakeFetch);
    const out = await collectForWeb('AAPL', { market: 'us' });
    expect(calls[0].url).toBe('http://test/yahoo-collect?skipDaily=1');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ ticker: 'AAPL' });
    expect(calls).toHaveLength(1); // 单次代理请求(无外部增强源)
    expect(out.name).toBe('Apple Inc.');
    // 同日跳过:既有日K 保留、lastDataUpdate 维持今天;概览/名称仍入库
    expect(runnerStore.getDatas('AAPL')).toHaveLength(0);
    expect(runnerStore.getStock('AAPL')?.lastDataUpdate).toBe(marketToday('us'));
    expect(runnerStore.getStock('AAPL')?.overview?.pe_dynamic).toBe(30);
    expect(runnerStore.getStock('AAPL')?.overviewLastUpdate).toBe(marketToday('us'));
  });

  it('跨日 us:全量路径(无跳过参数),且只发一次代理请求', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-20T02:00:00Z'));
    runnerStore.putStock({
      ticker: 'AAPL',
      name: 'Apple',
      overview: null,
      overviewLastUpdate: null,
      lastDataUpdate: '2026-08-18', // 跨日 → skipDaily false
    });
    const payload = {
      ticker: 'AAPL',
      name: 'Apple Inc.',
      bars: [{ date: '2024-01-02', open: 190, close: 191, high: 192, low: 189, volume: 50_000_000 }],
      snapshot: null,
      overview: { ticker: 'AAPL', name: 'Apple Inc.', currency: 'USD' },
      reports: [],
      capital: { zongguben: 1.5e10, liutongguben: 1.4e10 },
    };
    const calls: FetchCall[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.includes('/yahoo-collect')) return jsonResponse(payload);
      throw new Error(`unexpected url: ${url}`);
    }) as unknown as typeof fetch;
    vi.stubGlobal('location', { origin: 'http://test' });
    vi.stubGlobal('fetch', fakeFetch);
    await collectForWeb('AAPL', { market: 'us' });
    expect(calls[0].url).toBe('http://test/yahoo-collect'); // 全量,无跳过参数
    expect(calls).toHaveLength(1); // 单次代理请求(无外部增强源)
    expect(runnerStore.getDatas('AAPL')).toHaveLength(1);
  });
});

describe('Yahoo 链超时(B1:AbortController 40s < 代理 504 定时器 45s;Hermes 兼容手写 setTimeout+abort)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** 永不 settle 的 fetch:signal 被 abort(超时)时拒绝 —— 模拟挂死的网络。
   *  记录器暴露最后一次 init.signal(断言被 abort 而非等回调超时)。 */
  function hangingFetch(): { fn: typeof fetch; signal: { current: AbortSignal | undefined } } {
    const recorder = { current: undefined as AbortSignal | undefined };
    const fn = (async (_url: string | URL | Request, init?: RequestInit) => {
      recorder.current = init?.signal ?? undefined;
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }) as unknown as typeof fetch;
    return { fn, signal: recorder };
  }

  it('client.chart 挂起 → 超时 abort → YahooApiError(code=timeout),链不再悬挂', async () => {
    vi.useFakeTimers();
    const { fn, signal } = hangingFetch();
    const client = new YahooClient(fn, () => 'fake-a3');
    const p = collectYahooPayload(client, 'AAPL');
    const assertion = expect(p).rejects.toMatchObject({
      name: 'YahooApiError',
      code: 'timeout',
      status_code: null,
    });
    await vi.advanceTimersByTimeAsync(YAHOO_REQUEST_TIMEOUT_MS);
    await assertion;
    expect(signal.current?.aborted).toBe(true); // 请求被 abort,不是等回调超时
  });

  it('全量日K分页挂起(fetchChartWindow 裸 fetch)→ 相同 timeout 语义', async () => {
    vi.useFakeTimers();
    // 按 URL 记录 signal：2026-11-19 起采集链会并行发一条东财 kline 请求（无
    // signal），单槽 recorder 会被它覆盖成 undefined → 断言须按 URL 取分页请求。
    const signals = new Map<string, AbortSignal | undefined>();
    const fn = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      signals.set(u, init?.signal ?? undefined);
      // 候选试探(range=5d)命中;分页(period1/period2)永不 settle
      if (u.includes('range=5d')) return jsonResponse(chartBody('AAPL'));
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }) as unknown as typeof fetch;
    vi.stubGlobal('fetch', fn); // fetchChartWindow 走全局 fetch(device 路径)
    const client = new YahooClient(fn, () => 'fake-a3');
    const p = collectYahooPayload(client, 'AAPL');
    const assertion = expect(p).rejects.toMatchObject({ name: 'YahooApiError', code: 'timeout' });
    await vi.advanceTimersByTimeAsync(YAHOO_REQUEST_TIMEOUT_MS);
    await assertion;
    const paging = [...signals.entries()].filter(([u]) => u.includes('period1='));
    expect(paging.length).toBeGreaterThan(0);
    for (const [u, signal] of paging) expect(signal?.aborted, u).toBe(true);
  });
});

describe('applyYahooCollectedToStore B3:字段级合并(降级不覆盖既有好数据)', () => {
  function seedStock(store: InMemoryStore, overview: Record<string, number | string>): void {
    store.putStock({
      ticker: '0700.HK',
      name: '腾讯控股',
      overview,
      overviewLastUpdate: '2026-08-21',
      lastDataUpdate: '2026-08-21',
    });
  }

  function payload(
    overview: Record<string, number | string>,
    name: string | null = null,
  ): YahooCollectedPayload {
    return {
      ticker: '0700.HK',
      name,
      bars: [],
      snapshot: null,
      overview,
      reports: [],
      profile: null,
      capital: { zongguben: 9_300_000_000, liutongguben: 9_000_000_000 },
    };
  }

  it('前复权降级标记:unadjusted 写/清/缺省不动(§8.1)', () => {
    const store = new InMemoryStore();
    const base = payload({ latest_price: 400 });
    // 未复权 → 写原因
    applyYahooCollectedToStore(store, { ...base, unadjusted: '全序列缺 adjclose(2 根)' }, 'hk');
    expect(store.getMeta('unadjusted:0700.HK')).toBe('全序列缺 adjclose(2 根)');
    // 已复权 → 写空串清掉旧标记(StoreLike 无 deleteMeta)
    applyYahooCollectedToStore(store, { ...base, unadjusted: null }, 'hk');
    expect(store.getMeta('unadjusted:0700.HK')).toBe('');
    // 字段缺省(skipDaily:本次未碰 bars)→ 不得抹掉既有标记
    applyYahooCollectedToStore(store, { ...base, unadjusted: '旧原因' }, 'hk');
    applyYahooCollectedToStore(store, base, 'hk');
    expect(store.getMeta('unadjusted:0700.HK')).toBe('旧原因');
  });

  it('NaN/空串 payload 不覆盖数值齐全旧槽(逐字段保留),name 同规则', () => {
    const store = new InMemoryStore();
    seedStock(store, {
      ticker: '0700.HK',
      name: '腾讯控股',
      latest_price: 400,
      prev_close: 398,
      pe_dynamic: 12.5,
      pb: 1.8,
      change_percent_60d: -12.5,
      currency: 'HKD',
    });
    applyYahooCollectedToStore(
      store,
      payload(
        {
          ticker: '0700.HK',
          name: '',
          latest_price: NaN,
          prev_close: NaN,
          pe_dynamic: NaN,
          pb: NaN,
          change_percent_60d: NaN,
          currency: '',
        },
        '',
      ),
      'hk',
    );
    const overview = store.getStock('0700.HK')?.overview;
    expect(overview?.latest_price).toBe(400);
    expect(overview?.prev_close).toBe(398);
    expect(overview?.pe_dynamic).toBe(12.5);
    expect(overview?.pb).toBe(1.8);
    expect(overview?.change_percent_60d).toBe(-12.5);
    expect(overview?.currency).toBe('HKD');
    expect(overview?.name).toBe('腾讯控股');
    expect(store.getStock('0700.HK')?.name).toBe('腾讯控股');
  });

  it('陈旧槽标记:沿用旧值时写「哪个槽 / 哪天」,全有效则清空(§8 登记项 2)', () => {
    // 为什么要单独一个键:overviewLastUpdate 只能盖一个日期,而合并后同一个概览
    // 里可能混着几天前的值 —— 不区分的话「保留」会被读者当成「当日」。
    const store = new InMemoryStore();
    // seedStock 把旧值记在 2026-08-21
    seedStock(store, { latest_price: 400, pe_dynamic: 12.5, pb: 1.8, volume: 1_000_000 });
    // 本次采集(日期不同)把 latest_price/volume 弄成无效 → 沿用旧值并记陈旧
    applyYahooCollectedToStore(
      store,
      payload({ latest_price: NaN, pe_dynamic: 14.2, pb: 2.0, volume: NaN }),
      'hk',
      new Date('2026-09-01T02:00:00Z'),
    );
    const stale = readOverviewStale(store, '0700.HK');
    expect(stale.latest_price).toBe('2026-08-21');
    expect(stale.volume).toBe('2026-08-21');
    // 本次提供了有效值的槽不算陈旧
    expect(stale.pe_dynamic).toBeUndefined();
    expect(stale.pb).toBeUndefined();
    // 值本身照旧保留(标记不等于丢数据)
    expect(store.getStock('0700.HK')?.overview?.latest_price).toBe(400);

    // 下一次采集全部有效 → 陈旧标记必须被清掉(否则永久报警)
    applyYahooCollectedToStore(
      store,
      payload({ latest_price: 410, pe_dynamic: 15, pb: 2.2, volume: 2_000_000 }),
      'hk',
      new Date('2026-09-02T02:00:00Z'),
    );
    expect(store.getMeta('overview-stale:0700.HK')).toBe('');
  });

  it('同日沿用旧值不算陈旧(同一天重采 → 不报警)', () => {
    const store = new InMemoryStore();
    seedStock(store, { latest_price: 400, pe_dynamic: 12.5 });
    // 与 overviewLastUpdate 同一天
    applyYahooCollectedToStore(
      store,
      payload({ latest_price: NaN, pe_dynamic: 12.5 }),
      'hk',
      new Date('2026-08-21T02:00:00Z'),
    );
    expect(store.getMeta('overview-stale:0700.HK')).toBe('');
  });

  // R4-08:overviewLastUpdate 每次采集都写回 today,旧实现同日二次降级
  // existingAsOf === today → stale 为空清掉标记;跨天则把原始陈旧日期漂移。
  it('R4-08:多次降级保留 overview-stale 原 asOf,同日不清空、跨天不漂移', () => {
    const store = new InMemoryStore();
    seedStock(store, { latest_price: 400, pe_dynamic: 12.5, volume: 1_000_000 });
    const degraded = payload({ latest_price: NaN, pe_dynamic: NaN, volume: NaN });
    // 首次降级(2026-09-01):三槽沿用 2026-08-21 旧值
    applyYahooCollectedToStore(store, degraded, 'hk', new Date('2026-09-01T02:00:00Z'));
    expect(readOverviewStale(store, '0700.HK')).toEqual({
      latest_price: '2026-08-21',
      pe_dynamic: '2026-08-21',
      volume: '2026-08-21',
    });
    // 同日第二次降级:保留原 asOf,不得清空
    applyYahooCollectedToStore(store, degraded, 'hk', new Date('2026-09-01T03:00:00Z'));
    expect(readOverviewStale(store, '0700.HK')).toEqual({
      latest_price: '2026-08-21',
      pe_dynamic: '2026-08-21',
      volume: '2026-08-21',
    });
    // 跨天再降级:原 asOf 仍是 2026-08-21,不得漂移成 2026-09-01
    applyYahooCollectedToStore(store, degraded, 'hk', new Date('2026-09-02T02:00:00Z'));
    expect(readOverviewStale(store, '0700.HK')).toEqual({
      latest_price: '2026-08-21',
      pe_dynamic: '2026-08-21',
      volume: '2026-08-21',
    });
  });

  it('新有效值(有限数值/非空字符串)覆盖旧值', () => {
    const store = new InMemoryStore();
    seedStock(store, { latest_price: 400, pe_dynamic: 12.5, pb: 1.8, currency: 'HKD' });
    applyYahooCollectedToStore(
      store,
      payload({ latest_price: 402, pe_dynamic: 15, pb: 2.1, currency: 'USD' }),
      'hk',
    );
    const overview = store.getStock('0700.HK')?.overview;
    expect(overview?.latest_price).toBe(402);
    expect(overview?.pe_dynamic).toBe(15);
    expect(overview?.pb).toBe(2.1);
    expect(overview?.currency).toBe('USD');
  });

  it('0 是合法数值:新值 0 覆盖旧值(勿把 0 判无效)', () => {
    const store = new InMemoryStore();
    seedStock(store, { pb: 1.8, volume: 12_345_678 });
    applyYahooCollectedToStore(store, payload({ pb: 0, volume: 0 }), 'hk');
    const overview = store.getStock('0700.HK')?.overview;
    expect(overview?.pb).toBe(0);
    expect(overview?.volume).toBe(0);
  });

  it('新 payload 缺失字段(60d)→ 保留既有有效值;新字段照常入库', () => {
    const store = new InMemoryStore();
    seedStock(store, { change_percent_60d: -12.5, dividend_yield: 0.05 });
    applyYahooCollectedToStore(store, payload({ change_percent: 1.2 }), 'hk');
    const overview = store.getStock('0700.HK')?.overview;
    expect(overview?.change_percent_60d).toBe(-12.5);
    expect(overview?.dividend_yield).toBe(0.05);
    expect(overview?.change_percent).toBe(1.2);
  });
});

// ─── P1-7(评审 2026-11-09):盘中残缺 bar 不得盖上"今天已更新"戳 ────────────────
// lastDataUpdate 是 dailyFresh 的唯一依据。盘中采到的末根 close=当时价、量未累计
// 完;若照样盖今天的戳,收盘后的分析会按 skipDaily 复用这根 bar 一整天。
describe('P1-7 盘中 bar 与 lastDataUpdate 戳', () => {
  // 冻结时钟:2026-08-20T02:00Z = 港市周四 10:00(交易日盘中)。
  // 旧用例只钉"时刻"不钉"日期"(today 取自**真实** marketToday),而
  // marketSessionClosed 周末恒 true → 周六/周日跑测试时盘中分支不可达,本块必有两条红。
  const NOW_INTRADAY = new Date('2026-08-20T02:00:00Z'); // 港市 10:00,盘中
  const NOW_AFTER_CLOSE = new Date('2026-08-20T08:30:00Z'); // 港市 16:30,已收盘
  const TODAY = '2026-08-20';
  const YESTERDAY = '2026-08-19';
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW_INTRADAY); });
  afterEach(() => { vi.useRealTimers(); });

  const bar = (date: string) => ({ date, open: 10, high: 11, low: 9, close: 10.5, volume: 100 });

  function payloadWith(bars: ReturnType<typeof bar>[]): YahooCollectedPayload {
    return {
      ticker: '0700.HK',
      name: '腾讯控股',
      bars,
      snapshot: null,
      overview: {},
      reports: [],
      profile: null,
      capital: { zongguben: 9_300_000_000, liutongguben: 9_000_000_000 },
    };
  }

  it('盘中(未到收盘)采到的当日 bar:不推进戳,下次仍会重取', () => {
    const store = new InMemoryStore();
    const out = applyYahooCollectedToStore(store, payloadWith([bar(TODAY)]), 'hk', NOW_INTRADAY);
    expect(out.ticker).toBe('0700.HK');
    expect(store.getStock('0700.HK')?.lastDataUpdate).toBeNull();
    // 数据本身照样入库(不因不盖戳而丢 bar)
    expect(store.getDatas('0700.HK')).toHaveLength(1);
  });

  it('盘中采集保留既有戳(不前进):已有一更早的戳时不改成今天', () => {
    const store = new InMemoryStore();
    store.putStock({
      ticker: '0700.HK',
      name: '腾讯控股',
      overview: {},
      overviewLastUpdate: '2026-01-05',
      lastDataUpdate: '2026-01-05',
    });
    applyYahooCollectedToStore(store, payloadWith([bar(TODAY)]), 'hk', NOW_INTRADAY);
    expect(store.getStock('0700.HK')?.lastDataUpdate).toBe('2026-01-05');
  });

  it('收盘后采到的当日 bar:照常推进到今天', () => {
    const store = new InMemoryStore();
    applyYahooCollectedToStore(store, payloadWith([bar(TODAY)]), 'hk', NOW_AFTER_CLOSE);
    expect(store.getStock('0700.HK')?.lastDataUpdate).toBe(TODAY);
  });

  // P1(评审 2026-11-21):旧实现无条件盖"今天",盘前采集(HK 08:30 / 美股盘前的
  // 22:00 HKT)末根还是昨天的 bar → 当天收盘后的 run 被判 dailyFresh → skipDaily
  // → 当天那根完整 bar 永远进不了库,报告 = "今天的价 + 昨天的 MA/RSI"。
  it('末根不是今天(盘前/隔日补采):戳 = 末根日期,不盖今天', () => {
    const store = new InMemoryStore();
    applyYahooCollectedToStore(store, payloadWith([bar(YESTERDAY)]), 'hk', NOW_INTRADAY);
    expect(store.getStock('0700.HK')?.lastDataUpdate).toBe(YESTERDAY);
  });

  it('盘前采集后当日收盘再采集:当天那根 bar 必须真正入库(不被 skipDaily 挡掉)', () => {
    const store = new InMemoryStore();
    // 1) 盘前 08:00:末根 = 昨天
    const preOpen = new Date('2026-08-20T00:00:00Z'); // 港市 08:00
    applyYahooCollectedToStore(store, payloadWith([bar(YESTERDAY)]), 'hk', preOpen);
    // 2) 收盘后 16:30:当天那根完整 bar 必须能进来 —— 门必须判"不新鲜"
    const stamp = store.getStock('0700.HK')?.lastDataUpdate ?? null;
    expect(dailyFresh(stamp, TODAY)).toBe(false);
    applyYahooCollectedToStore(store, payloadWith([bar(YESTERDAY), bar(TODAY)]), 'hk', NOW_AFTER_CLOSE);
    expect(store.getStock('0700.HK')?.lastDataUpdate).toBe(TODAY);
    expect(store.getDatas('0700.HK')).toHaveLength(2);
  });

  it('完全没采到 bar(首次采集返回空):不盖今天的戳,下次重试', () => {
    const store = new InMemoryStore();
    applyYahooCollectedToStore(store, payloadWith([]), 'hk', NOW_AFTER_CLOSE);
    expect(store.getStock('0700.HK')?.lastDataUpdate).toBeNull();
  });
});
