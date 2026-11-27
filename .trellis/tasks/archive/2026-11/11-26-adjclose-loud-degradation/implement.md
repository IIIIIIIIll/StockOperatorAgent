# adjclose degradation — execution plan

## Steps

1. `src/adjust.ts` — add `AdjustResult`, change the return type, set `adjusted` / `reason` on
   the branches at `:129`, `:134-137`, `:161-164`
2. `src/metaKeys.ts` — add `unadjustedKey`
3. `src/yahoo/deviceYahooCollect.ts:239` — destructure `.bars`; on `!adjusted`, warn +
   `setMeta(unadjustedKey(ticker), reason)`
4. `src/pipeline.ts:289` — read the flag, prepend the warning line to block 1
5. `test/hk-us-parity.test.ts` — 7 mechanical `.bars` updates + 2 new cases
6. Phase 3.3 — record the new meta key in `.trellis/spec/ts/hk-us-data.md`

## Validation

```bash
npm test && npm run typecheck
npx vitest run test/hk-us-parity.test.ts test/yahoo-collect.test.ts
```

## Review gate

- Happy path produces byte-identical bars — diff the arithmetic, not just the test result
- `k === 1` is **not** treated as degraded
- No bare `'unadjusted:'` literal outside `metaKeys.ts`
- Warning line appears in the rendered block, not only in the store

## Rollback

Single commit. Revert restores the old signature; no persisted data shape changed.
