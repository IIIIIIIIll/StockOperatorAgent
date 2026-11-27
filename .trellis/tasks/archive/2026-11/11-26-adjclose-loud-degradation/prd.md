# adjclose degradation fails loud instead of returning unadjusted bars

## Goal

`qfqAdjustByAdjClose` (`src/adjust.ts:128`) returns the **raw** series with only a `warn` when
adjustment is impossible. Downstream, `src/pipeline.ts:289` renders those bars as `Change
Percent` values indistinguishable from correctly adjusted ones. After a 4:1 or 10:1 split,
every window spanning the split shows a fabricated change.

After this child, the failure is visible in the prompt context, not just the log.

Parent doc: `docs/axiomatic-design-2026-11-26.md` §8.1, §9.3.

## Requirements

- **R1** `qfqAdjustByAdjClose` reports whether it adjusted, instead of failing silently.
- **R2** The failure is surfaced in the prompt context. A reader of the report must be able to
  tell the series is unadjusted.
- **R3** Data is marked, not suppressed. Bars still flow; only the fabricated interpretation is
  blocked. (Parent prd R5.)
- **R4** `test/hk-us-parity.test.ts` — 7 call sites updated mechanically for the new return
  type. This is the only permitted test edit. New assertions for the degraded branches are
  required.
- **R5** No new bare meta-key literal — the key goes in `src/metaKeys.ts` (architecture
  assertion 5).

## Acceptance Criteria

- [x] `qfqAdjustByAdjClose` returns `AdjustResult`
- [x] All-null-adjclose branch sets `adjusted: false` and a reason
- [x] Invalid-last-factor branch sets `adjusted: false` and a reason
      — **note:** this branch is defensive-unreachable in the current fill algorithm
      (any valid factor is forward-carried to the tail, and the every-null case is
      caught earlier). See `notes` in `task.json`.
- [x] Valid path sets `adjusted: true`, `reason: null`, and produces byte-identical bars to today
- [x] `src/pipeline.ts` renders a warning line in block 1 when the flag is set
- [x] New test case covers the all-null-adjclose branch (currently untested)
- [x] `npm test && npm run typecheck` green

## Out of scope

- The CN path (`xdxr` + `qfqAdjust`, `src/adjust.ts:59-70`) — register item 3, separate task.
- Re-fetching when adjustment fails. This child marks; it does not retry.

## Execution notes

- **Propagation differs from `design.md` in one place.** `design.md` puts the
  `setMeta` at `deviceYahooCollect.ts:239`; there is no store there. The reason is
  carried as `payload.unadjusted`, and `applyYahooCollectedToStore` (the single
  write face for all three Yahoo transports: device / web proxy / Node probe)
  writes the meta. Same effect, keeps the compose layer store-free.
- Clearing is `setMeta(key, '')`, because `StoreLike` has no `deleteMeta`. The
  pipeline treats empty as "adjusted". `payload.unadjusted === undefined`
  (skipDaily) leaves the existing marker alone — that run did not touch bars.
- The `末根归一因子无效` branch (`adjust.ts`) is unreachable today: any valid factor
  is forward-carried to the tail, and all-null is caught by the earlier guard.
  Kept as a defensive guard; the test documents the carry behaviour instead of
  claiming branch coverage. If the fill loop is ever refactored, this branch
  becomes live again.
