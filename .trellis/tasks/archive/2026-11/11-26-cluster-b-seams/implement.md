# cluster B seams — execution plan

Three independent sub-changes. Commit each separately inside this child so a regression is
attributable.

## Sub-change 1 — switch semantics

1. Read `app/lib/runner.ts:190` and `src/agents.ts:423-424` with their surrounding comments
2. Decide: same capability, or two?
3. If same → one predicate, both sites call it
4. If different → comment at **both** sites naming the difference, so the next reader does not
   "fix" it

Gate: the decision is recorded in this child's commit message either way.

## Sub-change 2 — degradation vocabulary

1. Inventory the three literals: `src/pipeline.ts:340`, `src/agents.ts:355`, `:463`
2. Group by failure class. Expect two groups: "capability not configured" and "fetch failed"
3. Export one constant per class; keep `src/pipeline.ts:324` as-is (market-specific note, not a
   failure)
4. Replace all three sites

Gate: `rg` for each old literal returns zero hits outside the constants module.

## Sub-change 3 — abort propagation

1. Read `src/pipeline.ts:323-327` (sync closures) and `src/agents.ts:419` (honours `signal`)
2. Thread `deps.signal` into the pipeline injectors — widen the injector signature or check
   `deps.signal?.aborted` before invoking
3. Note: `src/pipeline.ts` is documented as "纯函数 + store/注入点,不直接访问网络" — a signal
   parameter does not violate that, a fetch would
4. Add a test: abort during injection stops the fetch

Gate: test proves cancellation, not just that the parameter exists.

## Validation

```bash
npm test && npm run typecheck
npx vitest run test/agents.test.ts test/billions-tools.test.ts
```

## Review gate

- Sub-change 1 did not silently merge two real capabilities
- No old degradation literal survives outside the constants module
- Abort test fails if the signal is not threaded (verify by reverting the line locally)

## Rollback

Three commits; revert any one without touching the others.
