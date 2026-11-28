// 展示层叶子模块:日期归一化 + 数值格式化。
// 为什么在这里而不是 pipeline.ts:展示层(DataScreen/LevelsScreen)与 Yahoo 合成
// 都要这几个纯函数,但它们不该为了一个 toFixed 去 import 组装模块(2026-11-27
// 公理化分析 FR9×DP4)。本模块**零 import**,因此被谁 import 都不会成环
// (src/yahoo/composeYahooProfile.ts 此前就因为「pipeline 反过来 import 我」
// 而自带了一份 fmt 副本 —— 那份副本已随本模块的 fmtNumber 下线)。
//
// 日期展示归一化:TDX 采集为 YYYYMMDD(无横线),展示/图表(lightweight-charts
// 业务日)需 YYYY-MM-DD;demo 数据已是带横线格式。两种格式幂等处理。
export function fmtDate(d: string): string {
  return /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : d;
}

/** 数值 → 'N/A' / 定小数文本(对齐 Python utils/formatting.fmt_number)。
 *
 *  用 `Number.isFinite` 而不是 `Number.isNaN`:非有限值(±Infinity)同样不是
 *  可展示的数字。此前 pipeline 用 isNaN → `Infinity.toFixed(2)` 输出 "Infinity",
 *  而 composeYahooProfile 的私有副本用 isFinite → "N/A";两份口径分歧的结果是
 *  同一个占位类数值在两个渲染面写法不同(公理化分析:同一数据不得两个系统范围)。
 *  现在统一取严格口径 —— NaN/null/undefined 的行为逐字节不变,只有 ±Infinity
 *  从 "Infinity" 改成 "N/A"(它本来就不该当成数字展示)。 */
export function fmtNumber(value: number | null | undefined, digits: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A';
  return value.toFixed(digits);
}
