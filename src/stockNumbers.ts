// 「一只股票的数字」序列叶子模块 —— 由 pipeline(提示词)与展示层(DataScreen/
// LevelsScreen)共用。
//
// 为什么单独成模块(2026-11-27 公理化分析 FR9×DP4 / FR9×DP8):展示层此前从
// `src/pipeline.ts` **组装模块**里 import 这两个纯函数,只为算一串百分数就把
// 「组装分析上下文」整条依赖拖进了 UI —— DP4 因此出现在 FR9 的矩阵行里。把纯
// 序列函数搬到本模块后,DP4 的职能收窄为「文本渲染」,UI 与提示词共享的是同一个
// 公式来源,而不是同一坨组装逻辑。
//
// 本模块是**纯函数面**:无 store、无时钟、无开关、无 process.env。这条约束不是
// 风格偏好 —— 一旦这里开始读 store/marketToday,它就变成两个阶段共用的耦合枢纽
// (同一规则见 src/degradation.ts 的模块头)。要读数据请由调用方传进来。
import type { DailyBar, PerformanceReport } from './store.ts';
import type { Market } from './market.ts';
import { composeOverview, type CapitalData, type OverviewRow, type SnapshotData } from './overview.ts';
import { computeAll, type IndicatorRow } from './indicators.ts';
import { parseIndicatorSection, type F10Record } from './f10.ts';
import { financialTrendSeries, type FinancialSeries } from './chartData.ts';
import { parseYahooAnnualReports } from './yahoo/composeYahooReports.ts';
import { parseYahooProfile, type YahooProfile } from './yahoo/composeYahooProfile.ts';

/** 单根日K 的涨跌幅%(相邻 close 自算;首根 NaN —— TDX 无历史前值)。 */
export function changePercentSeries(bars: DailyBar[]): number[] {
  return bars.map((b, i) => (i === 0 ? NaN : ((b.close - bars[i - 1].close) / bars[i - 1].close) * 100));
}

/** 换手率%:cn 成交量(手)×100 股 ×100% / 流通股本(股) = 量×10⁴/股本;
 *  hk/us 成交量(股)/流通股本(股)×100(原币股数直除);缺股本或缺量 → NaN
 *  (volume null = 数据源未知,不伪造 0%,CR-25)。
 *
 *  注意:display 口径与提示词口径共用本公式,**唯一的差别是 shares 传不传**
 *  ——「最新指标」chips 故意不传股本(TURNOVER_RATE 恒 N/A,pipeline 文本口径),
 *  日K 表的换手率列传股本(展示口径)。不要把两者合并成一个「总是传股本」的接口,
 *  那会把 chips 从 N/A 变成数字(见 DataScreen 的 S4-4 注释)。 */
export function turnoverPct(b: DailyBar, capital: { liutongguben: number } | null, market: Market = 'cn'): number {
  if (!capital || !capital.liutongguben) return NaN;
  if (b.volume === null) return NaN;
  if (market === 'cn') return (b.volume * 10_000) / capital.liutongguben;
  return (b.volume / capital.liutongguben) * 100;
}

// ─── 单一推导出口(公理化分析 §9.5)─────────────────────────────────────
//
// 没有这一层时,提示词(src/pipeline.ts)与界面(DataScreen/LevelsScreen)各自调
// composeOverview / computeAll / changePercentSeries / 解析 F10,**两套调用必须
// 手动对齐**。同一个缺陷形态已经上过一次线(StoreLike 可选成员)。
//
// 这一层只做「接线」,不搬逻辑:内部调的就是上面那些原函数,所以输出与直接调
// 原函数逐位相等(见 test/stock-numbers.test.ts 的对等断言)。
//
// 三个故意保留的差异 —— 每一个都是画面上看得见的数字,不能“为了整齐”合并,
// 只能显式传参:
//   1. `indicatorShares`:提示词传股本(换手率出真值),展示层 chips 不传(恒 N/A)。
//   2. `snapshot`:采集链有快照(盘中价),UI 没有(回退日K末根)。
//   3. `capital` / `today`:同上,由调用方注入,本模块不读 store 也不读时钟。

export type NumbersOverview = OverviewRow;

/** 一根日K 的两个派生百分比(展示与提示词共用同一个公式来源)。 */
export interface DailyNumbers {  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  /** 数据源未提供 → null(不是 0,CR-25) */
  volume: number | null;
  /** 相邻 close 自算%;首根 NaN */
  changePct: number;
  /** 换手率%;缺股本或缺量 → NaN */
  turnoverPct: number;
}

export interface StockNumbersInput {
  ticker: string;
  name: string;
  market: Market;
  bars: DailyBar[];
  /** performance_reports 行(或注入的等价数组) */
  reports: PerformanceReport[];
  capital: CapitalData | null;
  /** 快照(仅 cn 采集链提供;UI 传 null → 价格回退日K末根) */
  snapshot: SnapshotData | null;
  /** F10 全文(【主要财务指标】+【盈利能力指标】);null → 两段各走占位 */
  f10Text: string | null;
  /** YYYY-MM-DD,由调用方注入(本模块不读时钟) */
  today: string;
  /** 指标口径流通股本;省略/null → TURNOVER_RATE 全 null(展示层 chips 现状) */
  indicatorShares?: number | null;
  /** 概览槽覆盖(hk/us: stock.overview 快照槽;cn 不传) */
  overviewPatch?: Record<string, number | string> | null;
  /** yahoo-profile: meta 原文(hk/us;cn 不传) */
  yahooProfileJson?: string | null;
  /** yahoo-annual: meta 原文(hk/us;cn 不传) */
  yahooAnnualJson?: string | null;
  /** 前复权降级原因(unadjusted: meta);'' / 缺省 = 已复权 */
  unadjustedReason?: string | null;
  /** 概览陈旧槽 JSON(overview-stale: meta 原文);缺省 = 全部当日 */
  overviewStaleJson?: string | null;
}

export interface StockNumbers {
  ticker: string;
  name: string;
  market: Market;
  /** composeOverview 结果 + overviewPatch 覆盖(与 pipeline 块 1 同源) */
  overview: NumbersOverview;
  /** **全序列**,不是窗口 —— 窗口切片交给调用方,以便缓存引用稳定 */
  daily: DailyNumbers[];
  /** computeAll 全序列;indicatorShares 缺省时 TURNOVER_RATE 全 null */
  indicators: IndicatorRow[];
  indicatorLast: IndicatorRow | null;
  /** F10【盈利能力指标】原样记录(NaN 行由渲染层过滤,本层不预判) */
  profitability: F10Record[];
  /** 【盈利能力指标】最新期('' = 无) */
  latestPeriod: string;
  financialSeries: FinancialSeries[];
  yahooProfile: YahooProfile | null;
  /** 画像 ROE ×100(块 3 回退用);NaN = 无 */
  yahooRoePct: number;
  annualReports: PerformanceReport[];
  /** '' = 已复权 */
  unadjustedReason: string;
  /** 沿用旧值的概览槽 → 那个旧值的采集日(空 = 全部当日) */
  overviewStale: Record<string, string>;
}

/** overview-stale: meta → 槽/日期表。损坏/缺键 → {} (不伪造陈旧,也不跌)。 */
function parseOverviewStale(json: string | null | undefined): Record<string, string> {
  if (!json) return {};
  try {
    const raw: unknown = JSON.parse(json);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** 日K + 两个派生百分比的序列(全量,不切片)。
 *  单独导出是为了让**只想要这根序列**的调用方(测试、纯文本渲染器)不必构造
 *  整个 StockNumbers —— 但仍然只有这一套映射(不重复写 turnoverPct(b, …))。 */
export function computeDailyNumbers(bars: DailyBar[], capital: CapitalData | null, market: Market = 'cn'): DailyNumbers[] {
  const pct = changePercentSeries(bars);
  return bars.map((b, i) => ({
    date: b.date,
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: b.volume,
    changePct: pct[i],
    turnoverPct: turnoverPct(b, capital, market),
  }));
}

/** 日K → computeAll 的输入形状(单源:别处不要再写一遍 vol: b.volume ?? NaN)。 */
export function indicatorInputOf(bars: DailyBar[]): Array<{ open: number; high: number; low: number; close: number; vol: number }> {
  return bars.map((b) => ({ open: b.open, high: b.high, low: b.low, close: b.close, vol: b.volume ?? NaN }));
}

/** 一只股票的全部派生数字。纯函数:同样的输入 → 同样的输出,无 store/时钟/开关。 */
export function computeStockNumbers(input: StockNumbersInput): StockNumbers {
  const { ticker, name, market, bars, reports, capital, snapshot, f10Text, today } = input;
  const f10Main = f10Text ? parseIndicatorSection(f10Text, '【主要财务指标】') : [];
  const overview: NumbersOverview = {
    ...composeOverview({ ticker, name, snapshot, capital, f10: f10Main, bars, today }),
    ...input.overviewPatch,
  };
  const daily: DailyNumbers[] = computeDailyNumbers(bars, capital, market);
  const indicators = computeAll(indicatorInputOf(bars), input.indicatorShares ?? null);
  const profitability = f10Text ? parseIndicatorSection(f10Text, '【盈利能力指标】') : [];
  const periods = [...new Set(profitability.map((r) => r.period))].sort();
  const yahooProfile = market === 'cn' ? null : parseYahooProfile(input.yahooProfileJson ?? null);
  return {
    ticker,
    name,
    market,
    overview,
    daily,
    indicators,
    indicatorLast: indicators.length ? indicators[indicators.length - 1] : null,
    profitability,
    latestPeriod: periods[periods.length - 1] ?? '',
    financialSeries: financialTrendSeries(reports, profitability, market),
    yahooProfile,
    yahooRoePct: yahooProfile && Number.isFinite(yahooProfile.returnOnEquity) ? yahooProfile.returnOnEquity * 100 : NaN,
    annualReports: market === 'cn' ? [] : parseYahooAnnualReports(input.yahooAnnualJson ?? null),
    unadjustedReason: input.unadjustedReason ?? '',
    overviewStale: parseOverviewStale(input.overviewStaleJson),
  };
}

/** 指标口径流通股本(提示词侧约定)—— cn:流通股本/1e4;hk/us:/100。
 *  单源在此,避免 pipeline 与 UI 各写一份换算;<=0 / 缺省 → null(指标恒 N/A)。 */
export function indicatorSharesOf(capital: CapitalData | null, market: Market): number | null {
  const liutong = capital?.liutongguben;
  if (!liutong || liutong <= 0) return null;
  return market === 'cn' ? liutong / 10_000 : liutong / 100;
}
