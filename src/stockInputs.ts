// 个股输入的**形状**(纯类型,零 import 值)。
//
// 2026-11-28(重构 ranking §5 第 1 步):`readStockInputs` 已经搬到
// `src/storeInputs.ts`(DP7 侧)。本模块只剩类型 —— 于是「组装上下文」这条 FR
// 对仓储的依赖从**值 import** 降成 0,`FR4×DP7` 不再成立。
//
// 为什么值得拆:此前两个角色挤在一个文件里 ——
//   · `StockInputs` = 组装层的输入契约(DP4 的事);
//   · `readStockInputs` = 键名 + 读取顺序 + 缺省语义(DP7 的事)。
// 一个文件横跨两个 DP,矩阵就只能给它记一格,而那一格其实是两个不同的决策。
// 拆开后:要拼上下文,先拿到 `PipelineDeps.inputs`;要读数据,用 storeInputs。

import type { DailyBar, PerformanceReport, StockRecord } from './store.ts';
import type { YahooProfile } from './yahoo/composeYahooProfile.ts';

export interface StockInputs {
  /** 个股记录(可能为 null:该票未采集)。name / overview 都从这里取。 */
  stock: StockRecord | null;
  /** 日K(升序;空数组 = 无行情)。 */
  bars: DailyBar[];
  /** 业绩报告(可能为空数组)。 */
  reports: PerformanceReport[];
  /** hk/us 公司画像(**已解析**;cn 不消费由调用方置 null)。
   *  2026-11-28(blob owners):不再传 JSON 串 —— 形状在 DP7 边界解开。 */
  yahooProfile: YahooProfile | null;
  /** hk/us 年度(FY)行(**已解析**;cn 不消费由调用方置 [])。 */
  annualReports: PerformanceReport[];
  /** 非空 = Yahoo 前复权失败,入库日K 是未复权原值(§8.1 降级标记)。 */
  unadjustedReason: string | null;
  /** 沿用旧值的概览槽 → 旧值采集日(**已解析**;空 = 全部当日)。 */
  overviewStale: Record<string, string>;
  /** 非空 = 该票是内置演示数据,不是行情(§8 登记项 6)。 */
  demoData: string | null;
}
