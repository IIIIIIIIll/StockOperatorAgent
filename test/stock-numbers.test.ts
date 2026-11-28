// 单一推导出口的对等断言(2026-11-27 公理化分析 §9.5)。
//
// 这一层存在的目的是「提示词与界面用同一个公式来源」,所以本文件钉的不是某个具体
// 数字,而是**等价性**:computeStockNumbers 的每一项都必须与直接调原函数逐位相等。
// 一旦有人在 computeStockNumbers 里偷偷改成另一套算法(或漏传某个参数),这里立刻
// 红 —— 否则「单一出口」就退化成第三套算法,比原来更糟。
//
// 第二组断言钉的是**三个故意保留的差异**,它们是画面上看得见的数字:
//   1. indicatorShares 传与不传 → TURNOVER_RATE 数字 vs null;
//   2. snapshot 传与不传 → latest_price 快照价 vs 日K末根;
//   3. 画像/年度只在 hk/us 解析(cn 恒 null/[],不消费)。
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import type { DailyBar } from '../src/store.ts';
import { composeOverview } from '../src/overview.ts';
import { computeAll } from '../src/indicators.ts';
import { parseIndicatorSection } from '../src/f10.ts';
import { financialTrendSeries } from '../src/chartData.ts';
import { changePercentSeries, turnoverPct, computeStockNumbers, indicatorSharesOf } from '../src/stockNumbers.ts';

const fixtureRaw = JSON.parse(fs.readFileSync('test/fixtures/600036_daily.json', 'utf8')).raw as DailyBar[];
const bars = fixtureRaw.map((b) => ({ ...b, date: b.date.replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3') }));
const f10Text = fs.readFileSync('test/fixtures/f10_tdx.txt', 'utf8');
const CAPITAL = { zongguben: 2.5e10, liutongguben: 2.0e10 };
const ELSE = '2026-11-26';
const REPORTS = [
  { report_date: '20260331', fields: { eps: 1.49, net_profit: 1.52e10, net_profit_YoY_rate: 8.5 } },
  { report_date: '20260630', fields: { eps: 2.9, net_profit: 3.1e10, net_profit_YoY_rate: 9.8 } },
] as never;

describe('computeStockNumbers 与直接调原函数逐位相等', () => {
  const n = computeStockNumbers({
    ticker: '600036', name: '招商银行', market: 'cn',
    bars, reports: REPORTS, capital: CAPITAL, snapshot: null,
    f10Text, today: ELSE,
    indicatorShares: indicatorSharesOf(CAPITAL, 'cn'),
  });

  it('overview = composeOverview(同参数)', () => {
    const direct = composeOverview({
      ticker: '600036', name: '招商银行', snapshot: null, capital: CAPITAL,
      f10: parseIndicatorSection(f10Text, '【主要财务指标】'), bars, today: ELSE,
    });
    expect(n.overview).toEqual(direct);
  });

  it('overviewPatch 覆盖在 composeOverview 结果之上(hk/us 概览槽)', () => {
    const patched = computeStockNumbers({
      ticker: '0700.HK', name: '腾讯控股', market: 'hk',
      bars: [], reports: [], capital: null, snapshot: null, f10Text: null, today: ELSE,
      overviewPatch: { latest_price: 380, pe_dynamic: 14.8 },
    });
    expect(patched.overview.latest_price).toBe(380);
    expect(patched.overview.pe_dynamic).toBe(14.8);
  });

  it('daily[].changePct / turnoverPct = 两个序列函数的结果', () => {
    const pct = changePercentSeries(bars);
    expect(n.daily).toHaveLength(bars.length);
    expect(n.daily.map((d) => d.changePct)).toEqual(pct);
    expect(n.daily.map((d) => d.turnoverPct)).toEqual(bars.map((b) => turnoverPct(b, CAPITAL, 'cn')));
    // 首根涨跌幅无历史前值 → NaN,不是 0(不伪造)
    expect(Number.isNaN(n.daily[0].changePct)).toBe(true);
    // 日K 原始字段原样透传
    expect(n.daily[5].date).toBe(bars[5].date);
    expect(n.daily[5].close).toBe(bars[5].close);
    expect(n.daily[5].volume).toBe(bars[5].volume);
  });

  it('indicators = computeAll(同 shares);indicatorLast 是末根', () => {
    const direct = computeAll(
      bars.map((b) => ({ open: b.open, high: b.high, low: b.low, close: b.close, vol: b.volume ?? NaN })),
      indicatorSharesOf(CAPITAL, 'cn'),
    );
    expect(n.indicators).toEqual(direct);
    expect(n.indicatorLast).toEqual(direct[direct.length - 1]);
    expect(n.indicatorLast?.TURNOVER_RATE).toBeGreaterThan(0);
  });

  it('profitability / latestPeriod = 同一份 F10 解析', () => {
    const direct = parseIndicatorSection(f10Text, '【盈利能力指标】');
    expect(n.profitability).toEqual(direct);
    const periods = [...new Set(direct.map((r) => r.period))].sort();
    expect(n.latestPeriod).toBe(periods[periods.length - 1]);
  });

  it('financialSeries = financialTrendSeries(同参数)', () => {
    expect(n.financialSeries).toEqual(financialTrendSeries(REPORTS, n.profitability, 'cn'));
  });

  it('cn 链不消费画像/年度(恒 null / [])', () => {
    const cn = computeStockNumbers({
      ticker: '600036', name: '招商银行', market: 'cn',
      bars, reports: REPORTS, capital: CAPITAL, snapshot: null, f10Text, today: ELSE,
      // 即便调用方误传,cn 也不解析
      yahooProfileJson: '{"industry":"Banks"}',
      yahooAnnualJson: '[]',
    });
    expect(cn.yahooProfile).toBeNull();
    expect(cn.yahooRoePct).toBeNaN();
    expect(cn.annualReports).toEqual([]);
  });
});

describe('三个故意保留的差异(画面上看得见的数字)', () => {
  it('indicatorShares:传 → TURNOVER_RATE 有值;不传 → 全 null(chips 恒 N/A)', () => {
    const withShares = computeStockNumbers({
      ticker: '600036', name: '招商银行', market: 'cn',
      bars, reports: REPORTS, capital: CAPITAL, snapshot: null, f10Text, today: ELSE,
      indicatorShares: indicatorSharesOf(CAPITAL, 'cn'),
    });
    const withoutShares = computeStockNumbers({
      ticker: '600036', name: '招商银行', market: 'cn',
      bars, reports: REPORTS, capital: CAPITAL, snapshot: null, f10Text, today: ELSE,
    });
    expect(Number.isFinite(withShares.indicatorLast?.TURNOVER_RATE as number)).toBe(true);
    expect(withoutShares.indicatorLast?.TURNOVER_RATE).toBeNull();
    // 其余指标不受 shares 影响(只有 TURNOVER_RATE 用它)
    expect(withoutShares.indicatorLast?.MA5).toBe(withShares.indicatorLast?.MA5);
  });

  it('snapshot:传 → latest_price 用快照;不传 → 日K末根', () => {
    const base = {
      ticker: '600036', name: '招商银行', market: 'cn' as const,
      bars, reports: REPORTS, capital: CAPITAL, f10Text, today: ELSE,
    };
    const withSnap = computeStockNumbers({ ...base, snapshot: { price: 38.8, high: 39.1, low: 38.48, open: 38.9 } });
    const noSnap = computeStockNumbers({ ...base, snapshot: null });
    expect(withSnap.overview.latest_price).toBe(38.8);
    expect(noSnap.overview.latest_price).toBe(bars[bars.length - 1].close);
  });

  it('indicatorSharesOf:cn 除以 1e4,hk/us 除以 100;<=0/缺省 → null', () => {
    expect(indicatorSharesOf({ zongguben: 1, liutongguben: 2e10 }, 'cn')).toBe(2e10 / 10_000);
    expect(indicatorSharesOf({ zongguben: 1, liutongguben: 9004607601 }, 'hk')).toBe(9004607601 / 100);
    expect(indicatorSharesOf({ zongguben: 1, liutongguben: 0 }, 'cn')).toBeNull();
    expect(indicatorSharesOf(null, 'us')).toBeNull();
  });
});

describe('降级标记透传(FR9 与 FR4 同一来源)', () => {
  it('overviewStaleJson:合法 JSON → 槽/日期表;空串/坏 JSON/数组 → {} (不伪造陈旧)', () => {
    const base = {
      ticker: '0700.HK' as const, name: '腾讯控股', market: 'hk' as const,
      bars: [], reports: [], capital: null, snapshot: null, f10Text: null, today: ELSE,
    };
    expect(computeStockNumbers({ ...base, overviewStaleJson: '{"volume":"2026-08-21"}' }).overviewStale)
      .toEqual({ volume: '2026-08-21' });
    expect(computeStockNumbers({ ...base, overviewStaleJson: '' }).overviewStale).toEqual({});
    expect(computeStockNumbers({ ...base, overviewStaleJson: null }).overviewStale).toEqual({});
    expect(computeStockNumbers({ ...base, overviewStaleJson: '{oops' }).overviewStale).toEqual({});
    expect(computeStockNumbers({ ...base, overviewStaleJson: '["x"]' }).overviewStale).toEqual({});
    // 非字符串值被丢弃(类型契约:槽 → 日期字符串)
    expect(computeStockNumbers({ ...base, overviewStaleJson: '{"volume":42}' }).overviewStale).toEqual({});
  });

  it('unadjustedReason 原样留在返回值里,不在这里拼句子', () => {
    const n = computeStockNumbers({
      ticker: '0700.HK', name: '腾讯控股', market: 'hk',
      bars: [], reports: [], capital: null, snapshot: null, f10Text: null, today: ELSE,
      unadjustedReason: '全序列缺 adjclose(2 根)',
    });
    expect(n.unadjustedReason).toBe('全序列缺 adjclose(2 根)');
    // 缺省 → 空串(已复权),调用方据此不渲染
    const ok = computeStockNumbers({
      ticker: '0700.HK', name: '腾讯控股', market: 'hk',
      bars: [], reports: [], capital: null, snapshot: null, f10Text: null, today: ELSE,
    });
    expect(ok.unadjustedReason).toBe('');
  });
});
