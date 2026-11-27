# Promote StoreLike persistence diagnostics to required members

## Goal

`StoreLike` (`src/store.ts:62-83`) declares three **optional** members and omits `ready()`
entirely. Callers therefore probe instead of calling, and a backend that skips a member fails
silently.

This already shipped a defect. `app/lib/desktopBridge.ts:73-77` records it: `DesktopStore`
implemented neither diagnostic member, so *"桌面端的保存失败永远不可见"* — the mirror held the
new bar, `lastDataUpdate` advanced, the freshness gate skipped re-collection, and the data was
gone after restart.

After this child, a backend that omits a diagnostic fails `tsc` instead of failing silently.

Parent doc: `docs/axiomatic-design-2026-11-26.md` §9.1, §6 cluster C.

## Requirements

- **R1** Promote to required: `ready()`, `flush()`, `getLastPersistError()`,
  `getLastLoadError()`. No `?` on any of them.
- **R2** Every implementation provides all four. Synchronous backends return trivially
  (`ready` resolves immediately, `flush` resolves, error getters return `null`).
- **R3** Delete the local `PersistentStore` type in `app/lib/runner.ts:34-36` and the cast at
  `:66` that reaches `ready()` off-interface.
- **R4** Remove the optional-chain probes at `app/lib/analysisController.ts:690`, `:696`,
  `:702-706`.
- **R5** No behaviour change on the happy path. Where a member is already implemented
  (`store-idb.ts:205`, `store-file.ts:250`, `:257`, `desktopBridge.ts:82`, `:90`), its content
  is unchanged.
- **R6** No persisted-bytes change — existing user data stays readable across the upgrade.

## Acceptance Criteria

- [x] `StoreLike` has the four required members
- [x] Every implementation compiles without adding `?` back
- [x] No `getLastPersistError?.` / `getLastLoadError?.` / `typeof store.flush` remains under
      `app/lib/`
- [x] `app/lib/desktopBridge.ts` keeps its P2 fix (`persistErrors` map + `flush`)
- [x] `test/store-file.test.ts`, `test/desktopBridge.test.ts` green
- [x] `npm test && npm run typecheck` green

## Out of scope

- Unifying the two persistence families. `app/lib/runArchive.ts:27` states the run archive is
  explicitly **not** `StoreLike`; merging them is a separate design question.
- Backfilling `getLastLoadError` semantics on backends that never had it. Return `null` and
  note the gap; do not invent detection.

## Execution notes

- **The "fails `tsc`" property did not hold for `app/` and now does.** Root `tsconfig.json`
  includes only `src|test|tools`; `app/**` has its own `app/tsconfig.json`, and
  `npm run typecheck` ran only the root one. `DesktopStore` — the exact backend that shipped
  the original defect — was therefore outside the compile gate the PRD relies on. Two fixes:
  1. `test/store-contract.test.ts` imports `app/lib/desktopBridge.ts`, pulling it into the root
     program (a test file is in `include`), and asserts all four members exist on each of the
     five implementations' prototypes (no construction needed).
  2. `npm run typecheck` now runs both projects: `tsc --noEmit && tsc -p app/tsconfig.json --noEmit`.
     The app project was already clean; CI (`ci.yml:76`, `release.yml:68`) picks the change up
     because it calls the script.
- **Cascade was exactly one site.** Making the members required broke one object literal:
  the fake `StoreLike` in `test/store-node.test.ts:191`. Four trivial members added there —
  that break is the feature, not collateral.
- `IdbStore.getLastLoadError` returns `null`: IndexedDB hydrate is one transaction that either
  succeeds or throws (and `ready()` retries), so there is no "skipped file" state to report.
  Same for `DesktopStore` (bridge gives one whole snapshot). Recorded, not invented.
- Lint fix in `src/store-idb.ts` hydrate: inverted the `if (!memoryReports?.length)` block to
  the positive form. No behaviour change, reported by the negation-test rule.
