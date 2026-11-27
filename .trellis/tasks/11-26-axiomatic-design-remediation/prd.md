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

- [ ] All five children archived with `status=completed`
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
