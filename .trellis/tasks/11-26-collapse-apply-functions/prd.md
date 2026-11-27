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

- [ ] One apply function; one call site per chain
- [ ] `lastDataUpdate` written on exactly the same conditions as before — the condition diff is
      recorded in the child, not inferred
- [ ] Stored bytes unchanged for both chains (compare a collected fixture before/after)
- [ ] `test/yahoo-collect.test.ts`, `test/proxies.test.ts` green
- [ ] `npm run e2e:web`, `npm run e2e:web:hk`, `npm run e2e:android` green
- [ ] `npm test && npm run typecheck` green

## Out of scope

- Single-sourcing the market predicate. **Already done** — `app/lib/proxies.cjs:477` delegates to
  `yahooMarketOfTicker` (E9). See parent doc §2.6; a lane recommended this and was refuted.
