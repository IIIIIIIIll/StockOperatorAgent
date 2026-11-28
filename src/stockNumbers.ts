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
import type { DailyBar } from './store.ts';
import type { Market } from './market.ts';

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
