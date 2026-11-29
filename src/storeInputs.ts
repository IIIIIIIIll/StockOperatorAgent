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
  capitalKey,
  DEMO_F10_KEY,
  DEMO_TICKER,
  demoDataKey,
  f10Key,
  overviewStaleKey,
  unadjustedKey,
  yahooAnnualKey,
  yahooCapitalKey,
  yahooProfileKey,
} from './metaKeys.ts';
import { parseCapitalStructure } from './f10.ts';
import { parseYahooCapital } from './yahoo/composeYahooOverview.ts';
import { parseYahooProfile, type YahooProfile } from './yahoo/composeYahooProfile.ts';
import { parseYahooAnnualReports } from './yahoo/composeYahooReports.ts';
import type { PerformanceReport } from './store.ts';
import type { StockInputs } from './stockInputs.ts';

/** 一次读完该 ticker 的全部输入。市场无关的读全在这里;cn/hk/us 的**取舍**留在
 *  调用方(pipeline 仍按 market 决定要不要消费 yahoo 两串),以免读取层偷偷分叉。
 *
 *  2026-11-28(blob owners):三个 JSON blob 在这里**就地解析**成类型值。
 *  之前它们以原串形式跨三个 DP:DP2 写、DP7 转、DP3 解 —— 形状没有主。
 *  现在 DP7 是边界:出去的已经是 `YahooProfile` / `PerformanceReport[]` /
 *  `Record<string,string>`,不再是字符串。 */
export function readStockInputs(store: StoreLike, ticker: string): StockInputs {
  return {
    stock: store.getStock(ticker),
    bars: store.getDatas(ticker),
    reports: store.getPerformanceReports(ticker),
    yahooProfile: readYahooProfile(store, ticker),
    annualReports: readYahooAnnualRows(store, ticker),
    unadjustedReason: readUnadjustedReason(store, ticker),
    overviewStale: readOverviewStale(store, ticker),
    demoData: store.getMeta(demoDataKey(ticker)),
  };
}

// ─── UI 读取面(2026-11-28,FR9×DP7)──────────────────────────────────────
// 为什么不是“多几个包装函数”:键名是 DP7 的**词汇**。DataScreen 原本直接叫
// `store.getMeta(unadjustedKey(ticker))` —— 它知道键怎么拼、也知道值是原始串。
// 键名或存储形状一改,UI 就得跟着改。摆到这里以后:
//   · 键名只在 DP7 出现(DataScreen 不再 import metaKeys 的构造函数);
//   · 消费者拿到的是值(字符串/对象),不是“键 + 原始串”。
// 注意:这些**不是缓存**,仍然每次进 store 读,行为与之前逐个 getMeta 逐字节一致。

export function readUnadjustedReason(store: StoreLike, ticker: string): string {
  return store.getMeta(unadjustedKey(ticker)) ?? '';
}

export function readOverviewStale(store: StoreLike, ticker: string): Record<string, string> {
  const json = store.getMeta(overviewStaleKey(ticker));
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

/** yahoo-profile: 原串 → `YahooProfile`(损坏/缺失 → null)。形状定义在 DP3,
 *  但**解析时机**在 DP7:消费者拿到的是对象。 */
export function readYahooProfile(store: StoreLike, ticker: string): YahooProfile | null {
  return parseYahooProfile(store.getMeta(yahooProfileKey(ticker)));
}

/** yahoo-annual: 原串 → 年度行。与 `applyCollected` 写入时合并用的是**同一个**
 *  解析器(2026-11-28:之前两份独立实现校验同一组字段)。 */
export function readYahooAnnualRows(store: StoreLike, ticker: string): PerformanceReport[] {
  return parseYahooAnnualReports(store.getMeta(yahooAnnualKey(ticker)));
}

export function readDemoDataText(store: StoreLike, ticker: string): string {
  return store.getMeta(demoDataKey(ticker)) ?? '';
}

/** demo 数据不算“今日已采集”:采集门用它把自己挡在外面(§8 登记项 6)。 */
export function isDemoData(store: StoreLike, ticker: string): boolean {
  return Boolean(store.getMeta(demoDataKey(ticker)));
}

export function readYahooProfileJson(store: StoreLike, ticker: string): string | null {
  return store.getMeta(yahooProfileKey(ticker));
}

export function readYahooAnnualJson(store: StoreLike, ticker: string): string | null {
  return store.getMeta(yahooAnnualKey(ticker));
}

/** F10 文本:该票无 F10 且是 demo 票时回退内置 `demo:f10` 键。 */
export function readF10Text(store: StoreLike, ticker: string): string {
  return store.getMeta(f10Key(ticker)) ?? (ticker === DEMO_TICKER ? (store.getMeta(DEMO_F10_KEY) ?? '') : '');
}

/** 股本结构:`capital:` 文本 → 否则 hk/us 的 `yahoo-capital:` JSON → 否则 null。
 *  两条键及其优先级都是 DP7 的决定,不是 DataScreen 的。 */
export function readCapitalStructure(
  store: StoreLike,
  ticker: string,
): ReturnType<typeof parseCapitalStructure> {
  const text = store.getMeta(capitalKey(ticker));
  if (text) return parseCapitalStructure(text);
  return parseYahooCapital(store.getMeta(yahooCapitalKey(ticker)));
}
