// 降级文本的唯一措辞面 —— 同一类失败,一个来源。
//
// 为什么单独成模块(§9.4 子改动 2):降级文案此前散在五处各自手写
// (`【…检索失败】` 两份、`（联网搜索失败：…）` 三份、`（…查询失败：…）` 两份),
// 改一次措辞或加一句「可重试」提示要改五个文件,漏一个就出现两种口径的同类失败。
// 这里按**失败类别**给构造函数,不按调用点:
//
//   - 单源检索失败 / 单源空结果 → 【…】方括号分节体(亿信三源、twitter)
//   - 整条检索通道失败(联网搜索)→ （…）中文括号,半角冒号
//   - 结构化查询失败(MCP/亿信金融数据库)→ 「<subject>查询失败」短语,可再接标点
//   - 数据降级(前复权失败)→ ⚠ 前缀警句,提示词块 1 与 DataScreen 顶部横幅共用
//     同一句(§9.1b:同一份数据不得在两个渲染面表述成两种事实)
//
// **不进本模块**的两种:
//   1. 「能力未配置」类(MCP_NO_KEY_TEXT 等)已在各自能力模块单源(mcp.ts),
//      它表达的是「关闭」而非「失败」,混进来会让两类语义互相污染。
//   2. 按市场变化的「本市场无此情报源」注记(pipeline 块 4 的 hk/us 文案)——
//      市场不同文案就不同,是内容差异而不是措辞漂移。

// ─── 「本轮没产出结论」的三个状态串(2026-11-28,FR5×DP6 移除) ──────────
// 它们原先住在 src/toolLoop.ts(工具层)。但「失败时写什么话」是**措辞**,不是
// 工具循环的决策:工具层只该报告「收尾轮没拿到回答」这个事实(closingFallback),
// 至于把这句话渲染成哪个串、以及它在提示词里怎么改写,归措辞面。
// 搬到这里之后 src/agents.ts 对 toolLoop 只剩 invokeWithTools 一个 import,
// FR5×DP6 那一格随之消失(措辞叶子不是 DP)。

/** 收尾轮仍请求工具 → 用尽搜索轮数。UI/状态面用。 */
export const EXHAUSTED_NO_ANSWER_TEXT = '搜索轮数已用尽，未能生成最终回答';
/** 收尾轮内容为空。UI/状态面用。 */
export const NO_CONCLUSION_TEXT = '（本轮未产出结论）';

/** 学科未产出结论时,**提示词里**那一段的文本(§8 登记项 5)。
 *
 *  为什么不直接把占位串拼进提示词:上面两个常量是给**状态/UI**看的「本轮没成功」
 *  标记;它们一旦原样进入多头/空头/经理提示词,就变成一份"看起来像观点的材料" ——
 *  最终决策建立在"某学科什么都没说"却当成了说过的内容上。这里把两态换成一句
 *  **显式声明缺失**的话:模型知道那一票是空的,读者也知道。状态值本身不变
 *  (roleStatus/UI/events 的降级判定继续用原值)。 */
export const MISSING_DISCIPLINE_TEXT = '（本学科未产出结论：分析失败或超时）';

/** 专家报告状态值 → 提示词段文本。占位结论标成缺失,真实内容原样透传
 *  (真值路径逐字节不变——golden 提示词测试锁的那几条走的都是这个分支)。 */
export function promptReportText(stateValue: unknown): string {
  const text = String(stateValue ?? '');
  if (text === NO_CONCLUSION_TEXT || text === EXHAUSTED_NO_ANSWER_TEXT) return MISSING_DISCIPLINE_TEXT;
  return text;
}

/** 【<label>检索失败】<detail> —— 单个检索源抛错。label 是来源短名(如「公告」)。 */
export function sourceFailureText(label: string, detail: string): string {
  return `【${label}检索失败】${detail}`;
}

/** 【<label>无返回结果】 —— 检索通道通,但没拿到有效条目(与失败区别开)。 */
export function sourceEmptyText(label: string): string {
  return `【${label}无返回结果】`;
}

/** 「<subject>无返回结果」短语 —— 通道通但空的最小公共部分(subject 自带分隔符)。 */
export function emptyResultPhrase(subject: string): string {
  return `${subject}无返回结果`;
}

/** （联网搜索失败：<detail>） —— 整条联网搜索通道失败;detail 可写「无返回结果」。 */
export function searchFailureText(detail: string): string {
  return `（联网搜索失败：${detail}）`;
}

/** 「<subject>查询失败」短语 —— 结构化查询失败的最小公共部分。
 *  `subject` **自带**需要的分隔符:'通达信 MCP ' 的尾空格是原文的一部分,不要吞。 */
export function queryFailurePhrase(subject: string): string {
  return `${subject}查询失败`;
}

/** （<subject>查询失败：<detail>） —— 查询类失败的标准整句。 */
export function queryFailureText(subject: string, detail: string): string {
  return `（${queryFailurePhrase(subject)}：${detail}）`;
}

/** ⚠ 复权失败：以下涨跌幅含除权/拆股缺口（<reason>） —— 前复权降级的标准警句。
 *
 *  为什么两个渲染面共用一个函数:降级标记此前只进 pipeline 块 1(提示词),
 *  DataScreen 的涨跌幅/图/表仍按复权后的口径渲染 → 同一份入库日K 在提示词里
 *  是「含缺口」、在界面上是事实(2026-11-27 分析 §9.1b,拆分了系统范围)。
 *  措辞单源后,任一面再加警句不会与另一面漂移;`reason` 非空才调用本函数,
 *  空串/缺键(已复权)由调用方早退,不产生任何输出(CN 链逐字节不变)。 */
export function unadjustedWarning(reason: string): string {
  return `⚠ 复权失败：以下涨跌幅含除权/拆股缺口（${reason}）`;
}

/** ⚠ 概览降级：<slots> 沿用 <date> 的值 —— 字段级合并保留了旧值的标准警句。
 *
 *  为什么需要:mergeOverview 在入参字段无效时保留既有值(防降级 payload 覆盖
 *  好数据),这是对的行为 —— 但**保留**不等于**当日**:旧值可能是几天前那次
 *  采集写的。旧实现把它和当日值混在一起输出,`overviewLastUpdate` 又只盖一个
 *  日期 → 读者无法区分(2026-11-27 分析 §8 登记项 2)。
 *  本函数把「哪个槽、哪天的值」说清楚;按日期分组,同一句服务提示词与 UI。
 *  `stale` 为空 → 返回 ''(调用方不必判空)。 */
/** ⚠ 演示数据：本票未采集，当前日K/名称为内置 demo 集 —— demo 载入标记的标准警句。
 *
 *  为什么需要:demo 用真 ticker(600036)入库,屏幕上与真实数据同形。旧实现把
 *  demo 的 lastDataUpdate 也写成 demo 末根日期 → freshness 门可能判「今日已采」
 *  而跳过真实采集(2026-11-27 分析 §8 登记项 6)。同句服务提示词与 UI。 */
export function demoDataWarning(): string {
  return '⚠ 演示数据：本票尚未采集，以下日K/价格为内置演示集（非真实行情）';
}

export function staleOverviewText(stale: Record<string, string>): string {
  const byDate = new Map<string, string[]>();
  for (const [slot, asOf] of Object.entries(stale)) {
    const row = byDate.get(asOf);
    if (row) row.push(slot);
    else byDate.set(asOf, [slot]);
  }
  if (!byDate.size) return '';
  const parts = [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([asOf, slots]) => `${[...slots].sort((a, b) => a.localeCompare(b)).join('/')} 沿用 ${asOf}`);
  return `⚠ 概览降级：${parts.join('；')}（本次采集未提供，非当日值）`;
}
