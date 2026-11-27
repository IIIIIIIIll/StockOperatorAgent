# Axiomatic design remediation

## Goal

Reduce information content and remove silent-wrong-number branches in StockOperatorAgent by
acting on the ranked actions in `docs/axiomatic-design-2026-11-26.md`.

This is a **coordination parent**. It owns the requirement set, the task map, cross-child
acceptance criteria, and the final integration review. It is not an implementation target.

## Source requirement set

`docs/axiomatic-design-2026-11-26.md` — verified by 5 independent read-only lanes; the
adversarial lane blocked the first pass and the corrections are recorded in §2 of that doc.

- §8 silent-wrong-number register — 6 items where design range and system range fail to overlap
- §9 ranked actions — 5 steps
- §5.2 coupling hub — DP5 (agent graph) touches 6 of 9 FRs

## Task map

| # | Child | Doc ref | Effect | Effort | Risk |
| --- | --- | --- | --- | --- | --- |
| 1 | `11-26-adjclose-loud-degradation` | §8.1, §9.3 | Unadjusted series no longer published as adjusted | 1 h | low |
| 2 | `11-26-expert-keys-from-roles` | §9.5 | Two hardcoded prompt-wiring sites become one enumeration | 1 h | low |
| 3 | `11-26-storelike-required-diagnostics` | §9.1, §6C | Silent persistence failure on desktop becomes a typecheck error | 2 h | medium |
| 4 | `11-26-cluster-b-seams` | §9.4, §6B | Three drift surfaces in context acquisition collapse | 4 h | low-med |
| 5 | `11-26-collapse-apply-functions` | §9.2, §6A | One sub-FR stops owning two DPs | 1 day | high |

Children are cost-ordered, not dependency-ordered. They are **serialized** on shared files —
see `design.md` §File-conflict analysis. No child is a prerequisite of another in the
requirements sense.

## Requirements

- **R1 — No happy-path behaviour change.** Every child leaves existing golden tests and
  byte-parity assertions passing unmodified. Where a test must change, that child's `prd.md`
  names the file and justifies it.
- **R2 — Green gate.** `npm test && npm run typecheck` passes after every child.
- **R3 — Independently revertable.** One commit per child. No commit mixes two children.
- **R4 — Architecture contracts hold.** All eight assertions in `test/architecture.test.ts`
  stay green: no `node:` imports in `src/` (except `store-node.ts`), no `react-native` imports
  in `src/`, no bare meta-key literals, no `process.env` writes.
- **R5 — Mark, do not suppress.** A fix for a silent-wrong-number branch must surface the
  degradation to the user or to the prompt. Dropping data instead of marking it trades one
  axiom violation for another and is rejected.
- **R6 — Spec follows code.** Phase 3.3 spec update is required for any child that changes a
  documented contract (`ts/index.md`, `ts/stores.md`, `ts/hk-us-data.md`, `ts/agents-tools.md`).

## Acceptance Criteria

- [ ] All five children archived with `status=completed` (2/5)
- [ ] `npm test && npm run typecheck` green on the final tree
- [ ] `test/architecture.test.ts` unchanged and green
- [ ] Integration review: each child's claimed effect verified against doc §6 / §8 — no child
      silently moves a different matrix cell than the one it targets
- [ ] No child introduces a new `?? 0` / `|| 0` fallback or a bare `catch` in `src/`
- [ ] Parent `notes` records which register items remain open

## Out of scope

**Making the design matrix triangular.** The blocker is `FR4 × DP5`:
`BillionsInformationAnalyst` acquires context inside the agent (`src/agents.ts:325`), so DP5
spans both the context stage and the analysis stage. Resolving it means moving all context
acquisition into the pipeline — est. 2–3 days, touches the committee graph and its e2e.
Deliberately deferred to its own task.

**Register items with no child:**

| # | Item | Why deferred |
| --- | --- | --- |
| 2 | Stale overview slots resurrected as current (`applyYahooCollectedToStore.ts:63-78` + `pipeline.ts:286`) | Needs a provenance field on the overview slot; overlaps child 5's files |
| 3 | CN qfq event degraded to factor 1.0 (`adjust.ts:59-70`) | Same file as child 1; separate follow-up so child 1 stays 1 h |
| 4 | Approximated turnover presented as real (`composeYahooOverview.ts:107-111`) | Needs a marker through the prompt; separate concern |
| 5 | Placeholder conclusion treated as analyst output (`agents.ts:186-188`, `:222-223`) | Behavioural; needs a product decision on rendering a degraded discipline |
| 6 | Demo bars for real ticker (`runner.ts:71-81`) | Not currently firing; needs a demo/real row discriminator |

Item 2 is the next-highest damage after item 1 and is the recommended first follow-up.

## Notes

_(filled during execution — open register items, surprises, spec updates)_

### Progress

| # | Child | State | Commit |
| --- | --- | --- | --- |
| 1 | `adjclose-loud-degradation` | archived / completed | `fix(adjust)` 7c37f3d |
| 2 | `expert-keys-from-roles` | archived / completed | `refactor(agents)` 16c333e |
| 3 | `storelike-required-diagnostics` | pending | — |
| 4 | `cluster-b-seams` | pending | — |
| 5 | `collapse-apply-functions` | pending (high risk, 1 d) | — |

### Findings that changed the plan

- **`adjust.ts` 末根归一因子无效分支不可达**（child 1）。任一有效因子都会被前向携带到
  尾部，all-null 已被前置守卫拦下 → 该分支只剩防御价值。保留代码，测试改为固化
  「前向携带」语义，不假装覆盖该分支。若日后改填充算法，分支会重新变活。
- **`agents.ts` ↔ `committee.ts` 成环**（child 2）。PRD 写的「从 `reportRoles()` 派生」
  行不通：`reportRoles()` 按 `enabled()` 过滤，即按运行开关过滤，而提示词是静态模板。
  解法是把注册表**数据**半边下沉到零 import 的 `src/roleSpecs.ts`，`committee.ts`
  只留 `enabled`/`factory`。第 3-5 个 child 若也要跨 `agents.ts`/`committee.ts` 取数据，
  走同一条路（叶子模块），别再试图互引。

### Register items still open

| # | Item | Status |
| --- | --- | --- |
| 1 | adjclose 降级静默 | **closed** by child 1 |
| 2 | 陈旧概览槽复活为当期 | open — 需 overview 槽加 provenance 字段；child 5 已把它收进 `applyCollected` 的单一分支（下次只需改一处） |
| 3 | CN qfq 事件降级为因子 1.0 (`adjust.ts:59-70`) | open — 与 child 1 同文件，留作后续 |
| 4 | 近似换手率当真实值 (`composeYahooOverview.ts:107-111`) | open — 需一个标记穿过提示词（child 1 已给出可复制范式：meta 键 + 块首行警告）|
| 5 | 占位结论当分析师输出 (`agents.ts:186-188`, `:222-223`) | open — 行为决策（降级学科怎么渲染）|
| 6 | 真实票用演示 bar (`runner.ts:71-81`) | open — 未在触发路径；需 demo/real 行判别位 |

### Register sections that closed

- **§8.1**（adjclose 静默降级）/ **§9.3** → child 1
- **§9.5**（提示词硬编码两处）→ child 2
- **§9.1 / §6C**（可选持久化诊断面）→ child 3
- **§9.4 / §6B**（cluster B 三处漂移）→ child 4。其中一处是**判定不合并**：
  `FINDB`（金融问答，图前注入）与 `SEARCH`/`TWITTER`（图内检索）是两个能力，
  两处各写注释说明，而不是为了整齐并成一个开关。
- **§9.2 / §6A**（A4 占两个 DP）→ child 5
- **FR4 × DP5**（矩阵不能三角化的那一条）仍按设计推迟：`BillionsInformationAnalyst`
  在图内做上下文获取，要解就得把采集搬进 pipeline —— 2~3 天量级，独立任务。

### Spec updates landed

- `ts/hk-us-data.md` — `AdjustResult` 签名、前复权降级契约、「标记而非抑止」规则、
  error matrix 新行、测试清单。
- `ts/stores.md` — `unadjustedKey` 进 meta 键单源清单。
- `core/investment-committee.md` — 角色数据单源（`roleSpecs.ts` + 两张表）、
  为何不按 `enabledRoles()` 派生提示词、新增 agent 的改法清单。
