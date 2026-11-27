# collapse apply functions — technical design

## What "unify" means here

**One entry point, two behaviours.** The goal is that A4 owns one DP — not that CN and HK/US
apply identical logic. Forcing identical behaviour would break both chains; the coupling being
removed is the *duplicated decision surface*, not the legitimate per-source differences.

## Step 1 is the diff, not the code

Before writing anything, produce a written comparison of:

| Aspect | `applyCollectedToStore` (`src/webCollect.ts:65`) | `applyYahooCollectedToStore` |
| --- | --- | --- |
| `lastDataUpdate` write condition | measure | measure |
| `skipDaily` / `skipF10` handling | measure | measure |
| Meta keys written | `f10Key`, `capitalKey` | `yahooCapitalKey`, `yahooProfileKey`, `yahooAnnualKey` |
| Idempotency mechanism | measure | measure |
| Return shape / `WebCollectResult` fields | measure | measure |
| Failure path | measure | measure |

Fill the `measure` cells from the code and commit the table into this file **before** the merge
commit. The merge is then designed from the table.

This is deliberate: a design doc that guesses the differences would encode a guess into the
merge.

## Expected shape

```ts
export interface ApplyInput {
  ticker: string;
  market: Market;
  bars: DailyBar[];
  reports: PerformanceReport[];
  meta: Record<string, string>;   // already-namespaced keys
  skipDaily: boolean;
  skipF10: boolean;
}

export function applyCollected(store: StoreLike, input: ApplyInput): number;
```

Each chain keeps its own thin adapter that builds `ApplyInput` and calls `applyCollected`. The
per-source write rules move **inside** as explicit `market`-keyed branches with the step-1 table
as their justification.

If the step-1 diff shows the two write rules are genuinely identical, delete the branch instead
of keeping it. Do not preserve a difference that turns out not to exist.

## Why this is the last child

It touches the collection path that every other child sits downstream of, and it is the only
child requiring e2e. Doing it first would mean re-running e2e after each later child.

## Risk

**High.** Mitigations:

1. Step-1 diff committed before any code change
2. Fixture comparison: collect one CN and one HK ticker before and after, diff the stored bytes
3. Full e2e, not unit-only
4. Single commit, revertable in isolation

## Rollback

Single commit. No persisted-schema change, but the write conditions change — so a revert must be
paired with a re-collect if the interim state wrote a wrong `lastDataUpdate`.
