// 个股输入的**读取**单源(装配层的读半边)。
//
// 为什么单独成模块(2026-11-28,公理化分析 FR4×DP7):
// `buildStockInformation` 原先同时干两件事 —— 「从 store 取数」和「拼提示词文本」。
// 一个函数横跨 DP4(组装)与 DP7(仓储),矩阵里就是 FR4 行的 DP7 那一格。
// 读取搬到本模块后 `src/pipeline.ts` 对 `StoreLike` 零引用:要拼上下文,先拿
// `StockInputs`(谁去 store 读、读哪一票,由调用方决定),文本组装不再知道仓储存在。
//
// 本模块**零行为**:只做 store 的读 + 键名映射,不判断、不写、不缓存。
// 唯一与旧实现不同的地方是 `getStock` 只调一次(原 `buildStockInformation` 在
// 同一函数体里读了两次同一行),输出逐字节不变。
import type { DailyBar, PerformanceReport, StockRecord, StoreLike } from './store.ts';
import { demoDataKey, overviewStaleKey, unadjustedKey, yahooAnnualKey, yahooProfileKey } from './metaKeys.ts';

export interface StockInputs {
  /** 个股记录(可能为 null:该票未采集)。name / overview 都从这里取。 */
  stock: StockRecord | null;
  /** 日K(升序;空数组 = 无行情)。 */
  bars: DailyBar[];
  /** 业绩报告(可能为空数组)。 */
  reports: PerformanceReport[];
  /** hk/us Yahoo 画像原文(JSON 字符串);cn 不消费。 */
  yahooProfileJson: string | null;
  /** hk/us Yahoo 年度(FY)行原文(JSON 字符串);cn 不消费。 */
  yahooAnnualJson: string | null;
  /** 非空 = Yahoo 前复权失败,入库日K 是未复权原值(§8.1 降级标记)。 */
  unadjustedReason: string | null;
  /** 非空 = 概览槽沿用了旧值(§8 登记项 2)。 */
  overviewStaleJson: string | null;
  /** 非空 = 该票是内置演示数据,不是行情(§8 登记项 6)。 */
  demoData: string | null;
}

/** 一次读完该 ticker 的全部输入。市场无关的读全在这里;cn/hk/us 的**取舍**留在
 *  调用方(pipeline 仍按 market 决定要不要消费 yahoo 两串),以免读取层偷偷分叉。 */
export function readStockInputs(store: StoreLike, ticker: string): StockInputs {
  return {
    stock: store.getStock(ticker),
    bars: store.getDatas(ticker),
    reports: store.getPerformanceReports(ticker),
    yahooProfileJson: store.getMeta(yahooProfileKey(ticker)),
    yahooAnnualJson: store.getMeta(yahooAnnualKey(ticker)),
    unadjustedReason: store.getMeta(unadjustedKey(ticker)),
    overviewStaleJson: store.getMeta(overviewStaleKey(ticker)),
    demoData: store.getMeta(demoDataKey(ticker)),
  };
}
