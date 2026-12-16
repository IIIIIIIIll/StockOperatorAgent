// 信息面素材预抓 —— 亿信三源 + twitter + 联网回退。
//
// 对齐 Python `information_analyst.py::_prefetch` 与
// `core/llms/tools/billions_*.py` 的条目格式(08-13-ts-capability-completion R2)。
//
// 为什么单独成模块(2026-11-28,公理化分析 FR4×DP5):
// 这段代码原先长在 `BillionsInformationAnalyst` 内部 —— 一个**角色**在干「取数据」
// 的活,矩阵里就是 FR4 行的 DP5 那一格。抓取的**实现**搬到这里之后,角色只剩
// 「拿到素材 → 拼进提示词」;下一步把**发起位置**也搬到编排层,那一格才真正消失。
//
// 本模块是 acquisition 侧的叶子(与 collector/applyCollected 同层),不新增矩阵
// 维度 —— 同 `src/format.ts` / `src/stockNumbers.ts` 的处理方式。
import { collectContentItems, formatSearchItem, formatTweetItem } from './billionsFormat.ts';
import { BillionsClient } from './billionsClient.ts';
import { ddgRegionForMarket, defaultSearcher, summarizeResults, webSearchEnabled, type SearchResult } from './webSearch.ts';
import { billionsEnabled } from './switches.ts';
import { isAbortError, raceAbort, throwIfAborted } from './timeout.ts';
import { warn } from './log.ts';
import { searchFailureText, sourceEmptyText, sourceFailureText } from './degradation.ts';

const SEARCH_MODE = 'fast';
const COUNT = 10;
const TIME_RANGE = 'past 3 months';

/** 固定检索词（确定性预抓：每源固定 1 次，成本可预期）。 */
const QUERY_TEMPLATES: Record<string, string> = {
  announcement: '{} 公告',
  report: '{} 券商研报',
  web: '{} 最新新闻',
  rumour: '{} 传闻',
  twitter: '{} 最新市场讨论',
};

/** 确定性预抓的 search 源（顺序即报告分节顺序）。
 *  12-13：补 rumour（传闻）—— 亿信新增源中与信息面分析师判读最直接相关的一个，
 *  代价是每轮多 1 次 search 计费调用（旧版 3 源 + twitter = 4 次，现 5 次）。
 *  其余新源（社交平台 9 个）不进预抓：固定次数预抓不能因平台多寡膨胀，
 *  需要时由交易员经 billions_search 工具按需拓。 */
const SEARCH_SOURCES = ['announcement', 'report', 'web', 'rumour'];

/** 源中文标签（分节头）。 */
const SOURCE_LABELS: Record<string, string> = { announcement: '公告', report: '研报', web: '新闻', rumour: '传闻' };

/** 异常 → 人类可读文本（对齐 Python str(exc)）。 */
function excMsg(exc: unknown): string {
  return exc instanceof Error ? exc.message : String(exc);
}

export interface PrefetchDeps {
  /** 亿信 client 注入优先；缺省在**首次真的要用**时构造（构造零副作用、不触网）。 */
  client?: BillionsClient;
  /** 联网回退检索器；缺省 `defaultSearcher()`。 */
  searcher?: (query: string) => Promise<SearchResult[]>;
  /** 取消信号：入口与每段之间各查一次。 */
  signal?: AbortSignal;
  /** 市场（缺省 cn）—— 决定联网回退的 DDG 地区码（R5-02）。 */
  market?: 'cn' | 'hk' | 'us';
}

/** 单次 search 预抓 → 带来源标签的分节；失败/无有效条目 → 注明（不 raise）。 */
async function searchSection(client: BillionsClient, ticker: string, source: string): Promise<string> {
  try {
    const data = await client.search(
      QUERY_TEMPLATES[source].replace('{}', ticker),
      { source, searchMode: SEARCH_MODE, count: COUNT, timeRange: TIME_RANGE },
    );
    const lines: string[] = [];
    for (const item of collectContentItems(data)) {
      const line = formatSearchItem(item);
      if (line !== null) lines.push(line);
    }
    if (!lines.length) {
      warn(`亿信 ${source} 检索成功但无有效结果: ${ticker}`);
      return sourceEmptyText(SOURCE_LABELS[source]);
    }
    return `【${SOURCE_LABELS[source]}检索结果】\n${lines.join('\n')}`;
  } catch (exc) {
    warn(`亿信 ${source} 检索失败（${ticker}）: ${excMsg(exc)}`);
    return sourceFailureText(SOURCE_LABELS[source], excMsg(exc));
  }
}

/** 单次 twitter 预抓 → 带来源标签的分节；失败/无有效条目 → 注明（不 raise）。 */
async function twitterSection(client: BillionsClient, ticker: string): Promise<string> {
  try {
    const data = await client.twitterSearch(
      QUERY_TEMPLATES['twitter'].replace('{}', ticker),
      { searchMode: SEARCH_MODE, count: COUNT },
    );
    const lines: string[] = [];
    for (const item of collectContentItems(data)) {
      const line = formatTweetItem(item);
      if (line !== null) lines.push(line);
    }
    if (!lines.length) {
      warn(`亿信 twitter 检索成功但无有效结果: ${ticker}`);
      return sourceEmptyText('推特');
    }
    return `【推特检索结果】\n${lines.join('\n')}`;
  } catch (exc) {
    warn(`亿信 twitter 检索失败（${ticker}）: ${excMsg(exc)}`);
    return sourceFailureText('推特', excMsg(exc));
  }
}

/** 联网搜索回退（08-10-web-search-fallback，R2）：固定 1 次 DDG 查询
 *  （QUERY_TEMPLATES["web"]）→ 中文摘要节。失败/空 → 占位文本
 *  （不 raise，降级语义收敛在 summarizeResults/defaultSearcher 单点）。 */
async function webSearchSection(
  searcher: (query: string) => Promise<SearchResult[]>,
  ticker: string,
  signal?: AbortSignal,
): Promise<string> {
  try {
    // R5-07:回退检索也挂在取消信号上 —— body 卡住时不再阻塞信息面分析师。
    return summarizeResults(
      await raceAbort(searcher(QUERY_TEMPLATES['web'].replace('{}', ticker)), signal),
    );
  } catch (exc) {
    if (isAbortError(exc)) throw exc; // 取消不是失败，不吞成占位文本
    warn(`联网搜索失败（${ticker}）: ${excMsg(exc)}`);
    return searchFailureText(excMsg(exc));
  }
}

/** 确定性预抓（固定次数，成本可预期）：按开关过滤源，失败源跳过。
 *
 * 真实素材判定：「检索结果】」分节标记（亿信「…检索结果」/ 联网
 * 「【联网搜索结果】」；「检索失败」「无返回结果」注明不算）。
 * - 亿信路径无真实素材且联网搜索开（R2）→ 追加 web 回退节（固定 1 次）；
 *   回退也失败/空（双失败）→ 返回空列表（调用方落固定回退文本）。
 * - 全部源关闭（SEARCH/TWITTER 均关）且 web 关 → 返回空列表且不构造
 *   client（图中不存在的组合由 committee 接线保证；此处为健壮性兜底）。
 * - 无 API key（对齐 Python 主闸）→ 亿信路径静默关闭、不发起请求。
 * - web 关时亿信失败/空注明照旧保留（现状语义，逐字节不变）。
 */
export async function prefetchMaterials(ticker: string, deps: PrefetchDeps = {}): Promise<string[]> {
  // P2(评审 2026-11-21):预抓最多 4 个并发外网请求(亿信三源 + twitter,
  // fast 模式各 25s)且全程不看取消信号 —— 用户取消后它们照样跑完、烧额度,
  // 而图要等到第一次 LLM 调用才察觉取消。入口与每段之间各夹一次检查。
  const { signal } = deps;
  throwIfAborted(signal);
  // SEARCH/TWITTER 与 FINDB 不是同一个能力（§9.4 子改动 1 结论，2026-11-26）:
  // 这里两个开关控的是**图内检索**（条目列表 → 【…检索结果】分节，由信息面角色
  // 逐条引用）；FINDB 控的是**图前金融问答**（一段自然语言结论 →
  // app/lib/runner.ts.makeBillionsIntel → pipeline 块 5）。两者只共享亿信
  // 主闸与 BILLIONS_CAP_FIELD 映射（src/switches.ts 单源）。合并开关会让
  // 「关掉金融问数」连带关掉信息面素材检索 —— 别为了整齐而并。
  const searchOn = billionsEnabled('SEARCH');
  // 13-12：TWITTER 能力闸已删 —— billions_twitter 工具去重（与 search 的社交源
  // 重复且走另一个计费指标）。但预抓的 twitter 段必须留下：它是信息面分析师
  // 唯一拿到社交情绪的途径（预抓不走工具）。现跟随 SEARCH 闸。
  const webOn = webSearchEnabled();
  const sections: string[] = [];
  if (searchOn) {
    let client = deps.client;
    // 惰性构造:开关都关时根本不建 client(旧实现同语义)。
    const getClient = (): BillionsClient => (client ??= new BillionsClient());
    const active = getClient();
    const keyOn = active.hasApiKey; // 主闸：无 key 亿信路径静默关闭
    // P2(评审 2026-11-09):三源 + twitter 并发拉取。原实现逐个 await(每个
    // fast 模式 25s 超时)→ 最坏约 100s 没有任何进度事件,而看门狗是 300s,
    // 用户只看到「开始信息面素材检索。。。之后长时间不动」。
    // Promise.all 保序 → 报告段落顺序与串行版逐字节一致。
    const tasks: Array<Promise<string>> = [];
    if (searchOn && keyOn) {
      for (const source of SEARCH_SOURCES) tasks.push(searchSection(active, ticker, source));
    }
    if (keyOn) tasks.push(twitterSection(active, ticker));
    for (const section of await Promise.all(tasks)) sections.push(section);
    throwIfAborted(signal); // 并发段结束就看一眼：取消后不再发联网回退请求
  }
  let foundContent = sections.some((s) => s.includes('检索结果】'));
  const searcher = deps.searcher ?? defaultSearcher(ddgRegionForMarket(deps.market ?? 'cn'));
  if (!foundContent && webOn) {
    throwIfAborted(signal);
    const webSection = await webSearchSection(searcher, ticker, signal);
    sections.push(webSection);
    foundContent = webSection.startsWith('【联网搜索结果】');
  }
  if (!foundContent && webOn) {
    // 双失败（亿信无素材 + 联网回退也失败/空）→ 返回空列表，调用方落
    // 固定回退文本「所有来源均不可用或未启用」（R2，逐字不变）
    return [];
  }
  return sections;
}

/** 预抓分节 → 提示词里的素材上下文（空列表 → 固定回退文本，逐字不变）。 */
export function materialsContext(sections: readonly string[]): string {
  return sections.length
    ? sections.join('\n\n')
    : '（本次运行未检索到任何信息面素材：所有来源均不可用或未启用）';
}
