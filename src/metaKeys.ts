// 采集/演示元数据键 + demo ticker —— 全仓 meta 键名唯一定义面(跨子契约 2)。
// 裸字面量一律经本模块引用:demo:f10 / f10:${ticker} / capital:${ticker} /
// name:${ticker} / '600036' 的写读都在这里 const 化/模板化,换键名或换 demo 票只改一处。
// 说明:
// - LAST_RUN_KEY('soa:last-run')已在 src/lastRun.ts 单点,此处不重复导出,
//   避免双定义(消费方从 lastRun.ts import)。
// - DEMO_TICKER 与 app/data/demo.json 的 ticker 一致的约定(demo.json 属
//   app 侧资源,src 纯函数层不依赖它)。

/** 全局 demo F10 文本 meta 键(loadDemoData 写入;未起 server 时的占位视图)。 */
export const DEMO_F10_KEY = 'demo:f10';

/** 每股 F10 文本 meta 键模板(webCollect/deviceCollect 写,DataScreen/runner 读)。 */
export const f10Key = (ticker: string): string => `f10:${ticker}`;

/** 每股股本结构节文本 meta 键模板(webCollect 写,DataScreen 读)。 */
export const capitalKey = (ticker: string): string => `capital:${ticker}`;

/** 每股股本 JSON meta 键模板(hk/us Yahoo 链写,DataScreen 读;形如
 *  `{"zongguben":9004607601,"liutongguben":9004607601}`)——CN 的
 *  capitalKey 存 F10 文本,港美股无 F10 文本,两份键不混用。 */
export const yahooCapitalKey = (ticker: string): string => `yahoo-capital:${ticker}`;

/** 每股票公司画像 JSON meta 键模板(hk/us Yahoo 链写,DataScreen/pipeline 读;
 *  结构见 src/yahoo/composeYahooProfile.ts 的 YahooProfile)。 */
export const yahooProfileKey = (ticker: string): string => `yahoo-profile:${ticker}`;

/** 每股年度(FY)业绩 JSON meta 键模板(hk/us Yahoo 链写,pipeline/DataScreen 读;
 *  形如 `[{"report_date":"20251231","fields":{...}}]`)。
 *
 *  为什么放 meta 而不进 performance_reports:该表 PK 是 (ticker, report_date),
 *  而港股 Q4 季度行与 FY 年度行同为 12-31、美股 FY 末季同为 Q4 末日 → 同日两行
 *  在 PK 上相撞(旧实现季度行胜,FY 行静默丢失)。改用独立 meta 存年度行 = 零
 *  迁移、零 Party 风险,且季度序列不被年度行污染(并列反而更清楚)。 */
export const yahooAnnualKey = (ticker: string): string => `yahoo-annual:${ticker}`;

/** 每股证券名称 meta 键模板(deviceCollect/webCollect 缓存,quoteClient 读写)。 */
export const nameKey = (ticker: string): string => `name:${ticker}`;

/** 每股前复权降级原因 meta 键模板(Yahoo 采集链写,pipeline 块 1 读)。
 *  非空串 ⇒ 该票入库的日K是**未复权**原值,涨跌幅含除权/拆股缺口,须在
 *  上下文里显式告警(§8.1);空串/缺失 ⇒ 已复权。 */
export const unadjustedKey = (ticker: string): string => `unadjusted:${ticker}`;

/** 每股概览槽陈旧标记 meta 键模板(Yahoo 采集链写,pipeline/DataScreen 读)。
 *  值 = JSON `{slot: "YYYY-MM-DD"}`,只包含**沿用旧值**的槽及其原采集日
 *  (mergeOverview 字段级合并的副产物);空串 ⇒ 本次概览全部来自当日采集。
 *  为什么需要它:`overviewLastUpdate` 只记「最后一次采集日」,而合并后该次概览
 *  里可能混着几天前的 volume/turnover_rate/PE —— 一个日期盖住两种新鲜度,
 *  正是「静默错数」的待门(2026-11-27 分析 §8 登记项 2)。 */
export const overviewStaleKey = (ticker: string): string => `overview-stale:${ticker}`;

/** 每股演示数据标记 meta 键模板(demo 载入写,真实采集清除;prompt/UI 读)。
 *  '1' ⇒ 该票当前日K/名称来自内置 demo 集(不是采集结果)。
 *  为什么需要:demo 数据用真 ticker(600036)入库 —— 无标记则屏幕上无法区分
 *  演示价格与真实价格,且 demo 的 lastDataUpdate 曾把 freshness 门骗过
 *  (2026-11-27 分析 §8 登记项 6)。真实采集写入时清空本键。 */
export const demoDataKey = (ticker: string): string => `demo-data:${ticker}`;

/** 历史归档迁移标记 —— 首次启动把 `soa:last-run` 补成第一条历史(只迁一次;
 *  用户清空历史后不得复活)。历史正文/索引不入 meta(见 app/lib/runArchive.ts)。 */
export const RUN_HISTORY_MIGRATED_KEY = 'soa:runs-migrated';

/** 演示股票代码(与 app/data/demo.json 的 ticker 一致的约定)。 */
export const DEMO_TICKER = '600036';

// ─── meta 载荷信封(2026-11-28,§12.26)────────────────────────────────
//
// 四个 JSON blob(yahoo-capital / -profile / -annual / overview-stale)一直裸存。
// 后果:改形状时区分不了「旧值」与「坏值」—— 两者都走 `JSON.parse` + `as`,
// 失败一律 null,没人知道到底发生了什么。
//
// 信封把版本随值一起存: `{"v":1,"data":…}`。于是读取端只有三种结果,
// 而不是「能解」与「不能解」两种:
//   · v ≤ 本端 → 正常读; · v > 本端 → **拒读**(不假装旧形状还是新形状);
//   · 无 v    → 旧版裸载荷,照旧解(存量不需要迁移脚本)。
//
// 放这里而不是新模块的原因:键名 + 载荷方案是同一个「存储方案」决策,且本文件
// 已在 DP7、已被两侧 import —— 不新增一条跨 DP 边。

export const META_SCHEMA_VERSION = 1;

/** 写入端唯一入口:把值包成信封。 */
export const encodeMeta = (value: unknown): string =>
  JSON.stringify({ v: META_SCHEMA_VERSION, data: value });

/** 解码结果 —— 四个 blob 的读取器**只**需要区分这四种。
 *  `json` 是负载的 JSON 文本(信封已拆、旧版原样),交给形状解析器;
 *  `future` / `corrupt` / `empty` 一律没有 json:读不到就是读不到,不猜。 */
export type MetaPayload =
  | { kind: 'ok'; json: string; version: number }
  | { kind: 'legacy'; json: string }
  | { kind: 'future'; version: number }
  | { kind: 'corrupt' }
  | { kind: 'empty' };

export function decodeMeta(raw: string | null | undefined): MetaPayload {
  if (typeof raw !== 'string' || raw.trim() === '') return { kind: 'empty' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: 'corrupt' };
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'v' in parsed) {
    const env = parsed as { v?: unknown; data?: unknown };
    if (typeof env.v !== 'number' || !('data' in env)) return { kind: 'corrupt' };
    if (env.v > META_SCHEMA_VERSION) return { kind: 'future', version: env.v };
    return { kind: 'ok', json: JSON.stringify(env.data), version: env.v };
  }
  // 无 v 键 ⇒ 2026-11-28 前写入的裸载荷。数组与对象都走这条路(annual 是数组)。
  return { kind: 'legacy', json: raw };
}

/** 读取端的便利封装:有负载就返回其 JSON 文本,否则 null。
 *  `future` 与 `corrupt` 在**读**这一侧同义 —— 都是「本端读不懂」;需要区分时
 *  用 `decodeMeta`(诊断/迁移工具)。 */
export function metaPayloadJson(raw: string | null | undefined): string | null {
  const p = decodeMeta(raw);
  return p.kind === 'ok' || p.kind === 'legacy' ? p.json : null;
}
