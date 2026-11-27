# Collapse the two apply functions into one design parameter

## Goal

Level-2 decomposition of cluster A (`docs/axiomatic-design-2026-11-26.md` §6) shows sub-FR
**A4** (`payload → store`) owns **two** DPs:

- `applyCollectedToStore` — `src/webCollect.ts:65` (CN chain)
- `applyYahooCollectedToStore` — `src/yahoo/applyYahooCollectedToStore.ts` (HK/US chain)

A4 is the only sub-FR row in the cluster owning two DPs, so it cannot be decoupled by reordering
the adjustment sequence. It must be **merged**. Every other cell in cluster A is tunable.

Parent doc: `docs/axiomatic-design-2026-11-26.md` §9.2, §6 cluster A.

## Requirements

- **R1** One apply entry point serving both chains.
- **R2** Preserve the semantic differences; do not average them. Known at planning time:
  - `src/webCollect.ts:65` writes `lastDataUpdate` **conditionally**
  - the Yahoo path has its own write rule
  - `skipDaily` handling differs between the two call sites
  The authoritative list is the step-1 diff — see `design.md`. This PRD does not enumerate it
  because asserting an unverified diff would be worse than measuring it.
- **R3** Per-chain meta keys preserved exactly: `f10Key` / `capitalKey` for CN
  (`src/webCollect.ts:104`, `:114`); `yahooCapitalKey` / `yahooProfileKey` / `yahooAnnualKey`
  for HK/US (`src/yahoo/applyYahooCollectedToStore.ts:197`).
- **R4** Idempotency preserved — PK-based re-insert stays harmless.
- **R5** Full e2e green. This child has the largest blast radius in the set.
- **R6** Do not merge on unit tests alone.

## Acceptance Criteria

- [x] One apply function; one call site per chain
- [x] `lastDataUpdate` written on exactly the same conditions as before — the condition diff is
      recorded in the child, not inferred
- [x] Stored bytes unchanged for both chains (compare a collected fixture before/after)
- [x] `test/yahoo-collect.test.ts`, `test/proxies.test.ts` green
- [x] `npm run e2e:web` green (真跑 1155s 真实分析，7/7 chip，0 异常)
- [x] `npm run e2e:web:hk` green — 1456s，全部断言通过（概览 52周/YTD、画像段与
      industry chip、目标价/评级、换手率列、TTM chips、块 3 ROE/EPS、新闻均近期、
      补齐指标入上下文），异常/console.error 为 0。前两轮失败是脚本自己的墙钟
      （180s 默认 / 1500s 我给的），不是产品错误 —— 记在这里以免下次又以为是回归。
- [x] `npm test && npm run typecheck` green (1120 passed; 两个 tsconfig)

## Execution notes

- **Step 1 table filled and committed first** (`34517c9`). Six genuine differences (D1–D6), two
genuine equalities. That table is what decided the merge shape.
- **Merge shape: one entry point, discriminated input** (`b85dc1e`).
  `src/applyCollected.ts` holds `applyCollected(store, input)` where `input` is
  `{market:'cn',…} | {market:'hk'|'us',…}`. `market` branches at exactly the six measured cells,
every rule copied verbatim — including CN's two-write stamp dance (`putStock` →
  `replaceDatas` → intraday `putStock`), whose ordering is load-bearing.
- **Adapters stayed thin.** `applyCollectedToStore` / `applyYahooCollectedToStore` keep their
  signatures and now only translate payload → `ApplyInput` → result. Every call site and every
  existing test is untouched; blast radius stays inside two files.
- **Rejected: a literal single-path merge.** D1/D2/D3 each carry a comment referencing a shipped
  data-loss incident (stamp advancing too early → freshness gate skips re-collection; degraded
  payload overwriting good data). Averaging them would re-open those bugs for visual uniformity.
  `design.md` step 1 explicitly authorises this: design the merge from the table.
- **Type tightening that fell out of the merge:** `yahooMarketOfTicker` now returns
  `Exclude<Market,'cn'>` (it always threw for cn), which closed three "Market passed to an hk/us
  parameter" holes at `deviceYahooCollect`, `webYahooCollect`, and `tools/probe.mts`.
- **Lint blockers fixed in `tools/probe.mts`:** the placeholder LLM was `(): unknown` + a
  `as unknown as {invoke}` cast. Replaced with a `ProbeLlm` intersection type and `Object.assign`
  — same behaviour, no lying cast.
- **New cross-chain contract test** (`test/apply-collected.test.ts`): the invariants both chains
  must share (skip-daily does not wipe bars/stamp, idempotent re-apply, meta surfaces do not
  cross). Chain-specific differences stay pinned by the existing per-chain tests.
- **e2e wall clock is not a regression signal here.** `web-e2e-hk.mjs` reads
  `SOA_E2E_ANALYZE_MS` (default 180s without `LLM_API_KEY` in the process env), while
  `web-e2e.mjs` reads `SOA_E2E_ANALYSIS_TIMEOUT_MS`. Two HK runs were cut off by those clocks at
  180s and 1500s — the page body already showed correct collected data both times. Third run at
  45 min: green at 1456s. Remember the two different env names.
- `readAnnualRows`'s bare `catch` moved from the Yahoo adapter into `applyCollected.ts`. It is
  pre-existing behaviour (bad JSON → no annual rows); a comment was added so it does not read as
  a new silent catch.

## Out of scope

- Single-sourcing the market predicate. **Already done** — `app/lib/proxies.cjs:477` delegates to
  `yahooMarketOfTicker` (E9). See parent doc §2.6; a lane recommended this and was refuted.
