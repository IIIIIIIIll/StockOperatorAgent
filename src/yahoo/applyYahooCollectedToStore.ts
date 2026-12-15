// Yahoo 采集入库 —— Yahoo 链统一入库面(web 代理 / 真机直连 / Node 探针共用):
// payload → putStock(overview 槽 + freshness 戳)/ replaceDatas(全量日K)/
// addPerformanceReports(PK 幂等)→ WebCollectResult。纯函数(store 显式入参,
// 零网络零平台依赖)。
//
// 与 CN applyCollectedToStore(webCollect.ts)的分歧(契约注明):
// - overview 直存 overview 槽(CN 存 null);overviewLastUpdate/lastDataUpdate
//   = 市场本地今天 marketToday(market)——Yahoo 链按"今天已采集"记新鲜度
//   (bar 末根可能是上个交易日,replaceDatas 内部写的末根日期会误判 stale,
//   故 putStock 须在 replaceDatas 之后覆盖)
// - 不写 CN 的 meta 文本键(F10/股本结构文本是 CN 链专属);但写 hk/us 自己的
//   两份结构化 meta:公司画像 JSON(yahoo-profile:)与股本 JSON(yahoo-capital:)
//   ——DataScreen 读(换手率列/画像 chips)、pipeline 读(块 1.5 画像段)
// - capital 由调用方从 composeYahooOverview 承接(payload.capital),此处不重算
// - 日期戳:lastDataUpdate = skipDaily ? 既有 ?? 今天 : (末根 bar 日期 ?? 既有 ?? null)
//   盘中残缺 bar 与盘前/隔日补采一律不前进 —— 详见 nextLastDataUpdate 注释
//
// store 注入面(setYahooStore):collectYahooViaProxy/collectYahooForDevice 签名
// 固定(ticker+opts,对齐 MarketCollector 输入形),store 由 App 启动时注入
// (runner.ts 的 store 实例;deviceCollect.setDeviceStore 先例)。未注入即调用
// → 明确抛错,不静默(接线遗漏可定位)。
import type { StoreLike } from '../store.ts';
import type { DailyBar, PerformanceReport } from '../store.ts';
import type { CollectedSnapshot } from '../tdx/quoteClient.ts';
import type { WebCollectResult } from '../webCollect.ts';
import { applyCollected } from '../applyCollected.ts';
import type { Market } from '../market.ts';
import type { YahooCapital } from './composeYahooOverview.ts';
import type { YahooProfile } from './composeYahooProfile.ts';

export interface YahooCollectedPayload {
  ticker: string; // 落库键（Yahoo 符号:'0700.HK'/'AAPL'）
  name: string | null;
  bars: DailyBar[]; // date %Y-%m-%d 升序;volume 原始股数;close 已复权
  snapshot: CollectedSnapshot | null;
  overview: Record<string, number | string>;
  reports: PerformanceReport[];
  /** 公司画像/分析师预期（assetProfile/calendarEvents/earningsTrend/…）;
   *  quoteSummary 降级 → null（不写 meta，保留既有画像）。 */
  profile: YahooProfile | null;
  /** 同日跳过日K（S3 freshness 接线）：bars 为空且不得清空既有日K/lastDataUpdate。 */
  skipDaily?: boolean;
  /** 前复权降级原因（§8.1）：非 null ⇒ bars 为**未复权**原值，写入
   *  `unadjusted:` meta，由 pipeline 块 1 显式警；null ⇒ 已复权，清除旧标记。
   *  skipDaily 时缺省（undefined，bars 未更新，不改既有标记语义）。 */
  unadjusted?: string | null;
  /** 股本（股）：composeYahooOverview 的 capital；缺失 → NaN 字段。 */
  capital: YahooCapital;
}

// ─── store 注入 ──────────────────────────────────────────────────────────────
let yahooStore: StoreLike | null = null;

export function setYahooStore(store: StoreLike): void {
  yahooStore = store;
}

/** 取注入的 store;未注入 → 抛错(采集器在采集前调用,接线遗漏可定位)。 */
export function requireYahooStore(): StoreLike {
  if (!yahooStore) {
    throw new Error('Yahoo 采集未就绪:store 未注入(需先调 setYahooStore)');
  }
  return yahooStore;
}

/** 代理载荷 → store(overview 槽 / replaceDatas / addPerformanceReports / meta);
 *  返回 run opts 用结果(f10Text 恒 null —— Yahoo 链无 F10 文本)。
 *
 *  **薄适配器**(§9.2 A4 单一 DP):入库规则全在 src/applyCollected.ts 的
 *  `applyCollected`(market:'hk'|'us' 分支),含 lastDataUpdate 三条路径、B3 字段级
 *  合并、FY/季度分流、meta 写入。本函数只翻 payload → YahooApplyInput,签名不变。 */
export function applyYahooCollectedToStore(
  store: StoreLike,
  payload: YahooCollectedPayload,
  market: Exclude<Market, 'cn'>,
  /** 时钟注入（测试/探针）；缺省取当前时刻。仅用于"是否已收盘"判定。 */
  now: Date = new Date(),
): WebCollectResult {
  return applyCollected(store, {
    market,
    ticker: payload.ticker,
    name: payload.name,
    snapshot: payload.snapshot,
    bars: payload.bars,
    skipDaily: payload.skipDaily === true,
    overview: payload.overview,
    reports: payload.reports,
    capital: payload.capital,
    profile: payload.profile,
    // skipDaily 本轮没碰 bars:即使代理载荷带 null 也不得清既有未复权标记。
    unadjusted: payload.skipDaily === true ? undefined : payload.unadjusted,
    now,
  });
}
