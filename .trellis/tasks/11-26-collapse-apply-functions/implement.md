# collapse apply functions — execution plan

## Steps

1. **Measure first.** Fill the comparison table in `design.md` from the code. Commit this alone.
2. Extract `ApplyInput` + `applyCollected(store, input)` into one module
3. Move the per-source write rules inside as `market`-keyed branches justified by the table
4. Reduce `applyCollectedToStore` (`src/webCollect.ts:65`) to an adapter that builds `ApplyInput`
5. Reduce `applyYahooCollectedToStore` to the same
6. Fixture check — collect one CN and one HK ticker before and after; diff stored bytes
7. Run e2e
8. Phase 3.3 — update `.trellis/spec/ts/tdx-data.md` and `.trellis/spec/ts/hk-us-data.md`

## Validation

```bash
npm test && npm run typecheck
npx vitest run test/yahoo-collect.test.ts test/proxies.test.ts
npm run e2e:web
npm run e2e:web:hk
npm run e2e:android
```

## Review gate

- Step-1 table exists and is committed **before** the merge commit
- Every surviving `market` branch in the merged function traces to a row in that table
- No difference was averaged away — if CN writes `lastDataUpdate` conditionally and HK/US does
  not, that asymmetry is visible in the code, not hidden
- Fixture diff shows identical stored bytes
- e2e green on all three targets

## Rollback

Single merge commit plus the preceding measurement commit. Reverting the merge restores both
original functions. If the interim state wrote a wrong `lastDataUpdate`, force a re-collect after
revert.
