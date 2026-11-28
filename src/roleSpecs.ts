// 角色**数据**单源 —— 对齐 Python role_registry.py 的 Role dataclass 中与「图装配」
// 和「提示词拼接」都相关的那部分字段(节点名/state 键/tab 名/修订节点/提示词标签)。
//
// 为什么单独成一个模块:agents.ts(拼提示词)与 committee.ts(装图)都需要这份表,
// 而 committee.ts 反向 import agents.ts 的具体角色类(工厂要用)→ 直接互引成环。
// 本模块**零 import**(纯数据 + 纯函数),两侧都依赖它,环不存在。
//
// 留在 committee.ts 的:enabled() 谓词(读 switches,禁止模块级求值)与 factory
// (角色类构造器)。新增一个专家 = 这里加一条 spec + committee.ts 加一行工厂,
// 提示词侧零改动(§9.5)。
export type RoleKind = 'expert' | 'trader' | 'manager';

export interface RoleSpec {
  nodeName: string;
  kind: RoleKind;
  /** 报告写入的 state 键(= 事件流 roleKey);缺省 → 不产报告(理论上不用)。 */
  stateKey?: string;
  /** UI tab 标题;缺省 → 不上报 tab。 */
  tabTitle?: string;
  /** 多/空观点类角色(修订轮追加写 opinions key)。 */
  opinion?: boolean;
  /** 对抗修订节点名(trader 专属)。 */
  reviseNodeName?: string;
  /** 提示词段落标签(交易员/经理 query 里的「<label>: 」)。缺省 → 不进提示词。 */
  promptLabel?: string;
  /** 报告为空时整段省略(信息面:无条件段会凭空多一段空标题);缺省 → 无条件输出。 */
  omitPromptIfEmpty?: boolean;
}

/** 角色表 —— **顺序即图节点/提示词段落的顺序**(fundamental → trend → technical
 *  → information → 多 → 空 → 经理)。改顺序会同时改提示词字节与边序。 */
export const ROLE_SPECS: RoleSpec[] = [
  {
    nodeName: 'fundamental_analysis_expert',
    kind: 'expert',
    stateKey: 'fundamental_analysis',
    tabTitle: '基本面分析',
    promptLabel: '基本面报告',
  },
  {
    nodeName: 'trend_analysis_expert',
    kind: 'expert',
    stateKey: 'trend_analysis',
    tabTitle: '趋势分析',
    promptLabel: '趋势报告',
  },
  {
    nodeName: 'technical_indicator_analyst',
    kind: 'expert',
    stateKey: 'technical_indicator_analysis',
    tabTitle: '技术指标分析',
    promptLabel: '技术指标分析报告',
  },
  {
    nodeName: 'information_analyst',
    kind: 'expert',
    stateKey: 'information_analysis',
    tabTitle: '信息面分析',
    promptLabel: '信息面分析报告',
    omitPromptIfEmpty: true,
  },
  {
    nodeName: 'bullish_trader',
    kind: 'trader',
    stateKey: 'bullish_opinions',
    tabTitle: '看涨观点',
    opinion: true,
    reviseNodeName: 'bullish_revise',
  },
  {
    nodeName: 'bearish_trader',
    kind: 'trader',
    stateKey: 'bearish_opinions',
    tabTitle: '看跌观点',
    opinion: true,
    reviseNodeName: 'bearish_revise',
  },
  {
    nodeName: 'investment_manager',
    kind: 'manager',
    stateKey: 'final_decision',
    tabTitle: '最终结论',
  },
];

/** 进提示词的角色规格（只按 promptLabel 过滤，**不**看 enabled）。
 *  提示词是模板：静态字节，与本次运行的开关无关 —— 若按 enabledRoles() 过滤，
 *  模块级求值会把开关快照焊死在 import 时刻（switches.ts 明令禁止）。
 *
 *  收窄成 `PromptRoleSpec`（label 与 stateKey 都必需）—— 消费方拼接时零 `!`。 */
export interface PromptRoleSpec extends RoleSpec {
  stateKey: string;
  promptLabel: string;
}

/** state 键 → 图节点名。
 *
 *  agents.ts 不再手写节点名字面量(2026-11-28):同一份表既装图(committee.ts)
 *  又定事件流的 node→roleKey 映射(events.ts),两端各写一份字面量的时代结束。
 *  查不到 → **抛错**。静默回退到字面量正是当年「改一边、另一边失声」的成因。 */
export function nodeNameFor(stateKey: string): string {
  const spec = ROLE_SPECS.find((s) => s.stateKey === stateKey);
  if (spec === undefined) throw new Error(`未知角色 stateKey:${stateKey}(见 src/roleSpecs.ts 的 ROLE_SPECS)`);
  return spec.nodeName;
}

/** 对抗修订轮的节点名(trader 专属:初稿与修订写同一个 stateKey,但 nodes 不同,
 *  事件流靠 node 区分轮次)。查不到 → 抛错(同上)。 */
export function reviseNodeNameFor(stateKey: string): string {
  const spec = ROLE_SPECS.find((s) => s.stateKey === stateKey);
  if (spec?.reviseNodeName === undefined) throw new Error(`角色无修订节点:${stateKey}`);
  return spec.reviseNodeName;
}

export function promptRoleSpecs(): PromptRoleSpec[] {
  return ROLE_SPECS.filter(
    (s): s is PromptRoleSpec => s.promptLabel !== undefined && s.stateKey !== undefined,
  );
}
