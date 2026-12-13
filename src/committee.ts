// 投资委员会 —— 移植自 Python core/investment_committee.py + role_registry.py
// 4 阶段形状：START → 专家∥ → 多空初稿（N 入边 join）→ 对抗修订（双入边
// join，追加写 opinions key）→ 经理（[-1] 读修订版）→ END
// 信息面分析师为条件节点：启用谓词关 → 完全不注册
import { addMessages, Annotation, END, MemorySaver, START, StateGraph } from '@langchain/langgraph';
import { webSearchEnabled, makeWebSearchTool } from './webSearch.ts';
import type { ToolLike } from './toolLoop.ts';
import type { LlmLike } from './agents.ts';
import type { ProgressUpdater } from './progress.ts';
import {
  BearishTrader, BillionsInformationAnalyst, BullishTrader,
  FundamentalAnalysisExpert, InvestmentManager, TechnicalIndicatorAnalyst, TrendAnalysisExpert,
} from './agents.ts';
import type { Market } from './market.ts';
import { billionsEnabled } from './switches.ts';
import { ROLE_SPECS, type RoleKind, type RoleSpec } from './roleSpecs.ts';

// ─── 角色注册表（对齐 Python Role dataclass） ─────────────────────────────
// 数据部分（nodeName/kind/stateKey/tabTitle/opinion/reviseNodeName/提示词标签）
// 在 roleSpecs.ts 单源 —— agents.ts 拼提示词也要这张表，而本模块反向 import
// 两侧角色类，直接互引会成环（§9.5 解耦）。"
// 本模块只管 spec 装不下的两样:enabled() 谓词(读 switches,禁模块级求值)与
// factory(角色类构造器)。

export type { RoleKind };

export interface CommitteeDeps {
  /** 已发起的素材预抓(编排层建图前起 promise —— 见 src/prefetch.ts 头部)。
   *  2026-11-28(FR4×DP5):建图不再拿 client、角色不再自己拓数据;本字段就是
   *  那一格消失的接口 —— **本模块已无权发起拓取**。 */
  materials?: Promise<string[]>;
  /** 市场（S4）：透传 AgentNode 提示词 {market_rules}/{market_cycle} 与
   *  current_date 时区；缺省 cn —— 与改造前逐字节一致。 */
  market?: Market;
  /** 本运行的角色快照(2026-11 整改):调用方若已 resolve 过 enabledRoles(),
   *  必须传进来 —— 否则事件流的 roleKey 映射与图装配各自读一次开关,
   *  两者之间的瞬间切开关就会错位(节点发 token 用 A 快照,图跑 B 快照)。 */
  roles?: Role[];
}

export interface Role extends RoleSpec {
  /** 本次运行是否注册该节点（读 switches;每次调用惰性求值）。 */
  enabled: () => boolean;
  factory: AgentFactory;
}

/** 契约公式（implement.md Step 8）：亿信路径（ANALYST 且 SEARCH/TWITTER 至少一者）
 * 或联网路径（webSearchEnabled）——三谓词均读 config(面板/注入;Node 直配 env
 * 由 fromEnv 反推),web 开时经 /web-search/DDG 兜底预抓。 */
export function informationAnalystEnabled(): boolean {
  // 13-12：TWITTER 能力闸已删（billions_twitter 工具去重后只留预抓路径，
  // 它现在跟随 SEARCH 开关）。
  return billionsEnabled('ANALYST') && (billionsEnabled('SEARCH') || webSearchEnabled());
}

type AgentFactory = (
  llm: LlmLike, config: unknown, progress: ProgressUpdater | null, tools: ToolLike[], deps?: CommitteeDeps,
) => unknown;

const expert = (cls: new (llm: LlmLike, config: unknown, progress: ProgressUpdater | null, market?: Market) => unknown): AgentFactory =>
  (llm, config, progress, _tools, deps) => new cls(llm, config, progress, deps?.market ?? 'cn');

const trader = (cls: new (llm: LlmLike, config: unknown, progress: ProgressUpdater | null, tools: ToolLike[], market?: Market) => unknown): AgentFactory =>
  (llm, config, progress, tools, deps) => new cls(llm, config, progress, tools, deps?.market ?? 'cn');

/** 信息面分析师工厂：只透传**已拓好的**素材（`deps.materials`）。单独工厂
 *  而非 expert()：构造器第 4 参不是 market。本模块自 2026-11-28 起不持有
 *  亿信 client、也不发起拓取（FR4×DP5）—— 发起位在 src/events.ts。 */
const informationAnalyst: AgentFactory = (llm, config, progress, _tools, deps) =>
  new BillionsInformationAnalyst(llm, config, progress, deps?.materials, deps?.market ?? 'cn');

/** 角色类工厂表（键 = nodeName）。新增角色:roleSpecs.ts 加 spec + 这里加工厂。 */
const FACTORIES: Record<string, AgentFactory> = {
  fundamental_analysis_expert: expert(FundamentalAnalysisExpert),
  trend_analysis_expert: expert(TrendAnalysisExpert),
  technical_indicator_analyst: expert(TechnicalIndicatorAnalyst),
  information_analyst: informationAnalyst,
  bullish_trader: trader(BullishTrader),
  bearish_trader: trader(BearishTrader),
  investment_manager: trader(InvestmentManager),
};

/** enabled() 谓词表（键 = nodeName;缺省恒 true）。 */
const ENABLED: Record<string, () => boolean> = {
  information_analyst: informationAnalystEnabled,
};

export const ROLES: Role[] = ROLE_SPECS.map((spec) => ({
  ...spec,
  enabled: ENABLED[spec.nodeName] ?? (() => true),
  factory: FACTORIES[spec.nodeName]!,
}));

export function enabledRoles(): Role[] {
  return ROLES.filter((r) => r.enabled());
}

export function reportRoles(roles?: Role[]): Role[] {
  const selected = roles ?? enabledRoles();
  return selected.filter((r) => r.stateKey !== undefined && r.tabTitle !== undefined);
}

export function buildNodeNames(roles: Role[]): string[] {
  const names = roles.filter((r) => r.kind === 'expert' || r.kind === 'trader').map((r) => r.nodeName);
  names.push(...roles.filter((r) => r.kind === 'trader' && r.reviseNodeName).map((r) => r.reviseNodeName!));
  names.push(roles.find((r) => r.kind === 'manager')!.nodeName);
  return names;
}

export function buildEdges(roles: Role[]): Array<[string, string]> {
  const experts = roles.filter((r) => r.kind === 'expert');
  const traders = roles.filter((r) => r.kind === 'trader');
  const manager = roles.find((r) => r.kind === 'manager')!;
  const edges: Array<[string, string]> = experts.map((r) => ['START', r.nodeName]);
  for (const trader of traders) {
    for (const expert of experts) edges.push([expert.nodeName, trader.nodeName]);
  }
  for (const trader of traders) {
    for (const t of traders) edges.push([t.nodeName, trader.reviseNodeName!]);
  }
  for (const trader of traders) edges.push([trader.reviseNodeName!, manager.nodeName]);
  edges.push([manager.nodeName, 'END']);
  return edges;
}

// ─── State 注解（对齐 Python utils/state.py） ─────────────────────────────

export const StateAnnotation = Annotation.Root({
  messages: Annotation({ reducer: addMessages, default: () => [] }),
  target_stock_ticker: Annotation<string>(),
  stock_information: Annotation<string>(),
  market: Annotation<string>(),
  fundamental_analysis: Annotation<string>(),
  trend_analysis: Annotation<string>(),
  technical_indicator_analysis: Annotation<string>(),
  information_analysis: Annotation<string>(),
  bullish_opinions: Annotation({ reducer: addMessages, default: () => [] }),
  bearish_opinions: Annotation({ reducer: addMessages, default: () => [] }),
  final_decision: Annotation<string>(),
});

export type CommitteeState = typeof StateAnnotation.State;

// ─── 图装配 ───────────────────────────────────────────────────────────────

export function makeInvestmentCommittee(
  config: unknown,
  progressUpdater: ProgressUpdater | null = null,
  _llm: LlmLike | null = null,
  _tools?: ToolLike[] | null,
  deps?: CommitteeDeps,
) {
  if (!_llm) throw new Error('M2: _llm required (makeLlm 接入见 M3)');
  const llm = _llm;
  // 工具注入（08-13-ts-capability-completion）：_tools 提供则使用调用方组装
  // 的工具列表（web 端亿信 key 在 localStorage，App 层组装 web_search +
  // 亿信三件套后注入）；缺省走 webSearch 开关（现状行为逐字节不变）。
  // deps 注入（2026-11-28,FR4×DP5）：deps.materials 是编排层在建图**前**发起的
  // 素材预抓 promise（src/events.ts）。本模块不拿 client、不发起请求 ——
  // 只把同一个 promise 交给信息面分析师，它 await 后拼进提示词。
  // （旧写法是把 client 透传进角色、角色自己拓；那个形状就是矩阵里
  //  FR4×DP5 那一格。）
  const tools: ToolLike[] = _tools ?? (webSearchEnabled() ? [makeWebSearchTool()] : []);
  const roles = deps?.roles ?? enabledRoles();
  const graph = new StateGraph(StateAnnotation);
  for (const role of roles) {
    const agent = role.factory(llm, config, progressUpdater, tools, deps) as Record<string, (state: unknown) => Promise<Record<string, unknown>>>;
    graph.addNode(role.nodeName, (state: CommitteeState) => agent[role.nodeName](state));
    if (role.reviseNodeName) {
      graph.addNode(role.reviseNodeName, (state: CommitteeState) => agent[role.reviseNodeName!](state));
    }
  }
  for (const [from, to] of buildEdges(roles)) {
    graph.addEdge(from === 'START' ? START : (from as never), to === 'END' ? END : (to as never));
  }
  // 对齐 Python：InMemorySaver checkpointer（thread_id 由调用方 config 携带）
  return graph.compile({ checkpointer: new MemorySaver() });
}
