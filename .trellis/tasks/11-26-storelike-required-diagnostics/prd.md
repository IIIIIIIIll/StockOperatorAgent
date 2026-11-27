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

- [ ] `StoreLike` has the four required members
- [ ] Every implementation compiles without adding `?` back
- [ ] No `getLastPersistError?.` / `getLastLoadError?.` / `typeof store.flush` remains under
      `app/lib/`
- [ ] `app/lib/desktopBridge.ts` keeps its P2 fix (`persistErrors` map + `flush`)
- [ ] `test/store-file.test.ts`, `test/desktopBridge.test.ts` green
- [ ] `npm test && npm run typecheck` green

## Out of scope

- Unifying the two persistence families. `app/lib/runArchive.ts:27` states the run archive is
  explicitly **not** `StoreLike`; merging them is a separate design question.
- Backfilling `getLastLoadError` semantics on backends that never had it. Return `null` and
  note the gap; do not invent detection.
