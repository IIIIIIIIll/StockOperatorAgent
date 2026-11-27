# StoreLike required diagnostics — execution plan

## Steps

1. Enumerate implementations: `rg -n 'implements StoreLike' src/ app/`
2. `src/store.ts` — add the four required members to `StoreLike`; implement trivially on `Store`
3. `src/store-memory.ts` — trivial implementations
4. `src/store-idb.ts` — confirm `ready` / `getLastPersistError` already satisfy the contract;
   add `flush` and `getLastLoadError` returning `null`
5. `src/store-file.ts` — already has all but nothing missing; verify signatures match exactly
6. `app/lib/desktopBridge.ts` — already has `getLastPersistError` (`:82`) + `flush` (`:90`);
   add `ready` and `getLastLoadError`
7. `app/lib/runner.ts` — delete the `PersistentStore` type (`:34-36`) and the cast (`:66`)
8. `app/lib/analysisController.ts` — remove the probes at `:690`, `:696`, `:702-706`
9. Phase 3.3 — update `.trellis/spec/ts/stores.md` (it documents the four-family contract)

## Validation

```bash
npm run typecheck
npx vitest run test/store-file.test.ts test/desktopBridge.test.ts
npm test
```

## Review gate

- No `?` reintroduced on any of the four members
- No `?.()` probe left under `app/lib/`
- `desktopBridge.ts` P2 fix intact — the `persistErrors` map and per-target clearing still work
- `getLastLoadError` on backends that never had it returns `null`, not a fabricated "ok"

## Rollback

Single commit. Interface-only change; no persisted bytes touched, so reverting cannot strand data.
