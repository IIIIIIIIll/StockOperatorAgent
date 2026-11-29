// 个股输入的**读取**单源(装配层的读半边,DP7 侧)。
//
// 2026-11-28(重构 ranking §5 第 1 步):从 `src/stockInputs.ts` 搬到这里。
// 原来的拆分只做到一半 —— 读者留在 DP4 自己的文件里,所以 `FR4×DP7` 依然成立
// (代码审计 2026-11-28 指出:`stockInputs.ts` 是 FR4 的种子,它 import metaKeys
// 就等于 FR4 认识仓储)。现在读者归 DP7:组装层只拿 `StockInputs` 这个值。
//
// 本模块**零行为**:只做 store 的读 + 键名映射,不判断、不写、不缓存。
// `getStock` 只调一次(原 `buildStockInformation` 在同一函数体里读了两次同一行),
// 输出逐字节不变。

import type { StoreLike } from './store.ts';
import {
  demoDataKey,
  overviewStaleKey,
  unadjustedKey,
  yahooAnnualKey,
  yahooProfileKey,
} from './metaKeys.ts';
import type { StockInputs } from './stockInputs.ts';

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
