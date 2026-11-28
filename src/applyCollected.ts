// 采集 payload → store —— **唯一入库入口**(A4 子功能此前拥有两个 DP:
// src/webCollect.ts 的 applyCollectedToStore 与 src/yahoo/applyYahooCollectedToStore.ts
// 的 applyYahooCollectedToStore,§9.2 / §6 cluster A)。
//
// 形状:one entry point, two behaviours。输入是**判别联合**(market 决定字段集),
// market 在且仅在下列六处分支 —— 每一处都对应 design.md「Step 1 diff」表里一个
// 实测出来的差异,且保留原规则**逐字不动**:
//
//   D1 lastDataUpdate 规则(三条路径:同日跳过 / 盘中未收盘 / 常规)
//   D2 概览槽(CN 恒 null 由 pipeline 现算;HK/US 合成槽 + B3 字段级合并)
//   D3 name 回退(CN 不看既有名;HK/US 回退既有名)
//   D4 报告来源(CN 从 F10 文本派生;HK/US 走 payload + FY/季度分流)
//   D5 meta 面(f10:/capital: vs yahoo-capital:/profile:/annual:/unadjusted:)
//   D6 返回值派生(f10Text 与 capital 的来源)
//
// 为什么不强行合成一条路径:D1/D2/D3 各自背着一次已上线的数据丢失事故注释
// (lastDataUpdate 前进过快 → freshness 门跳过重采;降级 payload 覆盖好数据)。
// 为了"看起来统一"把三条规则平均,等于把这些事故重新打开。
//
// 两个旧函数保留为**薄适配器**(建输入 → 调用 → 映射返回值):调用点与测试签名
// 不变,爆炸半径锁在两个适配器里。
import type { DailyBar, PerformanceReport, StockRecord, StoreLike } from './store.ts';
import type { CollectedSnapshot } from './tdx/quoteClient.ts';
import type { Market } from './market.ts';
import type { YahooCapital } from './yahoo/composeYahooOverview.ts';
import type { YahooProfile } from './yahoo/composeYahooProfile.ts';
import type { WebCollectResult } from './webCollect.ts';
import { marketSessionClosed, marketToday } from './gates.ts';
import { parseCapitalStructure, parseFinanceIndicatorsAllTables } from './f10.ts';
import { composeReports } from './reports.ts';
import {
  capitalKey, demoDataKey, f10Key, overviewStaleKey, unadjustedKey, yahooAnnualKey, yahooCapitalKey, yahooProfileKey,
} from './metaKeys.ts';

/** 两链共有的输入(顺序/去重/幂等全部由 store 实现负责)。 */
interface ApplyInputBase {
  ticker: string;
  name: string | null;
  snapshot: CollectedSnapshot | null;
  bars: DailyBar[];
  /** 同日跳过日K:bars 为空且不得清空既有日K/lastDataUpdate。 */
  skipDaily?: boolean;
  /** 时钟注入(测试/探针);"今天"与"是否已收盘"必须来自同一个时刻。 */
  now?: Date;
}

/** CN 链(TDX):F10 文本是报告与股本的唯一来源。 */
export interface CnApplyInput extends ApplyInputBase {
  market: 'cn';
  /** F10「主要财务指标」全文;空 → 不写 f10: meta、不派生报告。 */
  f10Text: string | null;
  /** F10「股本结构」节文本;空 → 不写 capital: meta,返回值 capital=null。 */
  capitalText: string | null;
  /** 前复权降级原因(§8 登记项 3)。**字段缺省** → 不动既有 unadjusted: 标记
   *  (skipDaily:本轮没碰 bars);null → 已复权,写空串清标记;非 null → 写原因。 */
  unadjusted?: string | null;
}

/** HK/US 链(Yahoo):概览槽、报告、股本、画像都由 payload 合成好。 */
export interface YahooApplyInput extends ApplyInputBase {
  market: 'hk' | 'us';
  /** 合成概览(B3:降级 payload 不得覆盖既有好字段)。 */
  overview: Record<string, number | string>;
  reports: PerformanceReport[];
  capital: YahooCapital;
  /** 画像降级 → null(不覆盖既有画像)。 */
  profile: YahooProfile | null;
  /** 前复权降级原因(§8.1)。**字段缺省** → 不动既有标记(本次没碰 bars); */
  /** null → 写空串清标记;非 null → 写原因。 */
  unadjusted?: string | null;
}

export type ApplyInput = CnApplyInput | YahooApplyInput;

/** B3 字段级合并:新值无效(NaN/undefined/null/缺失)且旧值有效 → 保留旧值,防
 *  部分字段降级(采集失败/字段缺失)覆盖既有好数据。数值槽 Number.isFinite 校验
 *  (0 合法);字符串槽新值空(null/undefined/'')且旧值非空 → 保留旧值。 */
/** B3 字段级合并的结果:概览本体 + 「哪个槽沿用了哪天的旧值」。
 *  stale 为空 ⇒ 本次概览全部来自当日采集。 */
interface MergedOverview {
  overview: Record<string, number | string>;
  stale: Record<string, string>;
}

function mergeOverview(
  incoming: Record<string, number | string>,
  existing: Record<string, unknown> | null | undefined,
  /** 旧值是哪次采集写下的(StockRecord.overviewLastUpdate);未知 → null */
  existingAsOf: string | null = null,
  /** 本次采集日;与 existingAsOf 相同 ⇒ 沿用同一天的值,不算陈旧 */
  today: string | null = null,
): MergedOverview {
  const overview: Record<string, number | string> = { ...incoming };
  const stale: Record<string, string> = {};
  if (!existing) return { overview, stale };
  for (const [key, oldValue] of Object.entries(existing)) {
    if (!isUsableOverviewValue(overview[key]) && isUsableOverviewValue(oldValue)) {
      overview[key] = oldValue as number | string;
      // 只记「确实跨天」的槽 —— 同日重采沿用旧值不是降级,不该报警。
      if (existingAsOf && existingAsOf !== today) stale[key] = existingAsOf;
    }
  }
  return { overview, stale };
}

/** overview 槽值是否可用:数值必须有限(0 合法);字符串必须非空;其余类型不可用。 */
function isUsableOverviewValue(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'string') return v !== '';
  return false;
}

/** 读 yahoo-annual: meta 里已有的年度行(非法/缺失 → 空数组,绝不抛)。
 *  仅接受 report_date 为字符串且 fields 为对象的行 —— 与 PerformanceReport 同形。 */
function readAnnualRows(raw: string | null): PerformanceReport[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: PerformanceReport[] = [];
    for (const row of parsed) {
      if (typeof row !== 'object' || row === null) continue;
      const rec = row as { report_date?: unknown; fields?: unknown };
      if (typeof rec.report_date !== 'string' || rec.report_date === '') continue;
      if (typeof rec.fields !== 'object' || rec.fields === null) continue;
      out.push({ report_date: rec.report_date, fields: rec.fields as Record<string, unknown> });
    }
    return out;
  } catch {
    // 坏 JSON 一律当「没有年度行」:渲染层不能因为一段 meta 损坏就整轮失败。
    // (从 applyYahooCollectedToStore 搬来,行为不变;写明理由,别读成裸 catch)
    return [];
  }
}

/** 末根 bar 是否为「今天但尚未收盘」的进行中 bar —— lastDataUpdate 不许前进到它。 */
function isIntradayBar(market: Market, bars: DailyBar[], now: Date): boolean {
  const lastBarDate = bars.length ? (bars.at(-1)?.date ?? null) : null;
  return lastBarDate === marketToday(market, now) && !marketSessionClosed(market, now);
}

/** 全量替换,空输入早退 —— 同日跳过(bars 空)时不得清空既有日K。 */
function replaceBars(store: StoreLike, ticker: string, bars: DailyBar[]): void {
  if (!bars.length) return;
  store.replaceDatas(ticker, bars);
  // 真实日K 已入库 ⇒ 这票不再是演示数据(§8 登记项 6)。
  // 空 bars(跳日采集)不清标记 —— 本轮没有新数据。
  store.setMeta(demoDataKey(ticker), '');
}

/**
 * 唯一入库入口。返回值形状沿用 `WebCollectResult`(调用方按市场读取自己关心的
 * 字段:CN 读 f10Text/capital 解析结果,HK/US 读 capital 对象)。
 */
export function applyCollected(store: StoreLike, input: ApplyInput): WebCollectResult {
  return input.market === 'cn' ? applyCn(store, input) : applyYahoo(store, input);
}

// ─── CN(TDX)链:原 applyCollectedToStore 逐字搬移 ────────────────────────────

function applyCn(store: StoreLike, input: CnApplyInput): WebCollectResult {
  const now = input.now ?? new Date();
  const prev = store.getStock(input.ticker);
  const intraday = isIntradayBar('cn', input.bars, now);
  store.putStock({
    ticker: input.ticker,
    name: input.name ?? input.ticker,
    overview: null,
    overviewLastUpdate: null,
    // 同日跳过:保留既有 lastDataUpdate(维持下次跳过判定);否则清空由 replaceDatas 重写
    lastDataUpdate: input.skipDaily ? (prev?.lastDataUpdate ?? null) : null,
  });
  // 全量替换(代理返回 IPO 全量;防 demo 预载数据与真实数据合并混入)。
  replaceBars(store, input.ticker, input.bars);
  // replaceDatas 会把戳重写成末根日期(含今天的进行中 bar)→ 盘中补一次,
  // 维持「今天的数据还没定稿」(同日跳过的分支已在上面 putStock 里保住)。
  if (intraday) {
    store.putStock({
      ticker: input.ticker,
      name: input.name ?? input.ticker,
      overview: null,
      overviewLastUpdate: null,
      lastDataUpdate: prev?.lastDataUpdate ?? null,
    });
  }
  // per-ticker F10(修复旧全局 DEMO_F10_KEY 串票)+ 业绩报告入库(修复业绩报告(0))
  if (input.f10Text) {
    store.setMeta(f10Key(input.ticker), input.f10Text);
    const reports = composeReports(
      input.ticker,
      input.name ?? input.ticker,
      parseFinanceIndicatorsAllTables(input.f10Text),
    );
    if (reports.length) store.addPerformanceReports(input.ticker, reports);
  }
  // 股本结构文本持久化(DataScreen 换手率列消费;缺省不写,读 null → N/A)
  if (input.capitalText) {
    store.setMeta(capitalKey(input.ticker), input.capitalText);
  }
  // 前复权降级标记(§8 登记项 3 —— 旧实现只 warn):与 hk/us 的 unadjusted: 同键
  // 同语义,所以提示词块 1 与 DataScreen 横幅**不需要任何新代码**就能报警。
  // 字段缺省(skipDaily → 本轮没碰 bars)→ 不动既有标记。
  if (input.unadjusted !== undefined) {
    store.setMeta(unadjustedKey(input.ticker), input.unadjusted ?? '');
  }
  return {
    ticker: input.ticker,
    f10Text: input.f10Text || null,
    snapshot: input.snapshot,
    name: input.name,
    capital: parseCapitalStructure(input.capitalText),
  };
}

// ─── HK/US(Yahoo)链:原 applyYahooCollectedToStore 逐字搬移 ──────────────────

function applyYahoo(store: StoreLike, input: YahooApplyInput): WebCollectResult {
  const now = input.now ?? new Date();
  const market = input.market;
  const existing: StockRecord | null = store.getStock(input.ticker);
  // "今天"与"是否已收盘"必须来自同一个时刻(注入的 now),否则跨午夜/回放时两者分叉
  const today = marketToday(market, now);
  const lastBarDate = input.bars.length ? (input.bars[input.bars.length - 1]?.date ?? null) : null;
  const intraday = isIntradayBar(market, input.bars, now);
  // lastDataUpdate 是 dailyFresh 的唯一依据,三种情形分开写清楚:
  //   同日跳过 → 维持既有戳;盘中残缺 bar → 不前进(下次仍需重取);其余 → 末根 bar 日期
  // P1(评审 2026-11-21):旧实现常规路径无条件返回"今天",盘前采集的末根还是昨天的
  // bar 却盖上今天的戳 → 收盘后的 run 被判 dailyFresh → 当天那根完整 bar 永远进不了库。
  const nextLastDataUpdate = (): string | null => {
    if (input.skipDaily) return existing?.lastDataUpdate ?? today;
    if (intraday) return existing?.lastDataUpdate ?? null;
    return lastBarDate ?? (existing?.lastDataUpdate ?? null);
  };
  // 全量替换(采集返回全量历史;防 demo 预载数据与真实数据合并混入)
  replaceBars(store, input.ticker, input.bars);
  // B3:字段级合并 —— 降级 payload 不覆盖既有好数据(name 同字符串规则)
  // 合并同时产出「哪些槽沿用了旧值、哪天」—— 与概览一起落库,否则「保留」会被
  // 当成「当日」(2026-11-27 分析 §8 登记项 2)。
  const merged = mergeOverview(
    input.overview,
    existing?.overview,
    existing?.overviewLastUpdate ?? null,
    today,
  );
  store.putStock({
    ticker: input.ticker,
    name: input.name || existing?.name || input.ticker,
    overview: merged.overview,
    overviewLastUpdate: today,
    lastDataUpdate: nextLastDataUpdate(),
  });
  // 陈旧槽标记:有就写 JSON,没有就写空串清掉(= 本次概览全部当日)。
  // 与 unadjusted: 同约定(StoreLike 无 deleteMeta,空串即无标记)。
  store.setMeta(
    overviewStaleKey(input.ticker),
    Object.keys(merged.stale).length ? JSON.stringify(merged.stale) : '',
  );
  // 业绩报告:季度行 → performance_reports(report_date PK 幂等);年度行 →
  // yahoo-annual: meta(港股 Q4 与 FY 同为 12-31、美股 FY 末日同为 Q4 末日,
  // 同日两行在 PK 上相撞 → 分流,季度序列不被年度行污染且 FY 不丢)。
  if (input.reports.length) {
    const seen = new Set<string>();
    const quarterly: PerformanceReport[] = [];
    const annual: PerformanceReport[] = [];
    for (const r of input.reports) {
      if (r.fields['period_kind'] === 'FY') {
        annual.push(r);
        continue;
      }
      if (seen.has(r.report_date)) continue;
      seen.add(r.report_date);
      quarterly.push(r);
    }
    if (quarterly.length) store.addPerformanceReports(input.ticker, quarterly);
    if (annual.length) {
      // 同日多行年度(极少)→ 按 report_date 去重,后者作废
      const byDate = new Map<string, PerformanceReport>();
      // P2(评审 2026-11-21):与**既有**年度行按 report_date 合并,别整段替换 ——
      // quoteSummary 的年度模块是固定 ~4 期窗口,一次截断的 200 响应会把更早的
      // FY 行永久抹掉,而 pipeline 的年度财务块正要读它们。
      for (const old of readAnnualRows(store.getMeta(yahooAnnualKey(input.ticker)))) {
        byDate.set(old.report_date, old);
      }
      for (const r of annual) byDate.set(r.report_date, r);
      store.setMeta(
        yahooAnnualKey(input.ticker),
        JSON.stringify([...byDate.values()].sort((a, b) => a.report_date.localeCompare(b.report_date))),
      );
    }
  }
  // 公司画像/股本写入 meta(hk/us 自己的键,与 CN 的 capital:/f10: 不混用):
  // 画像降级(null)→ 不覆盖既有画像;股本全 NaN 同样不覆盖。
  if (input.profile) {
    store.setMeta(yahooProfileKey(input.ticker), JSON.stringify(input.profile));
  }
  if (Number.isFinite(input.capital.zongguben) || Number.isFinite(input.capital.liutongguben)) {
    store.setMeta(yahooCapitalKey(input.ticker), JSON.stringify(input.capital));
  }
  // 前复权降级标记(§8.1):有原因 → 写键;已复权 → 写空串清掉旧标记
  // (StoreLike 无 deleteMeta,空串即"无标记",pipeline 侧按 falsy 判定)。
  // 字段缺省(skipDaily:本次没碰 bars)→ 不动既有标记。
  if (input.unadjusted !== undefined) {
    store.setMeta(unadjustedKey(input.ticker), input.unadjusted ?? '');
  }
  return {
    ticker: input.ticker,
    f10Text: null,
    snapshot: input.snapshot,
    name: input.name,
    capital: input.capital,
  };
}
