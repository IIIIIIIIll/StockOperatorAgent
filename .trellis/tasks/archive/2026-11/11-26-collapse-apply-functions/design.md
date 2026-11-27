# collapse apply functions — technical design

## What "unify" means here

**One entry point, two behaviours.** The goal is that A4 owns one DP — not that CN and HK/US
apply identical logic. Forcing identical behaviour would break both chains; the coupling being
removed is the *duplicated decision surface*, not the legitimate per-source differences.

## Step 1 is the diff, not the code

**Status: measured 2026-11-27 against `HEAD = 9923da9`.** Every `measure` cell is now filled
from the code; this table is the justification for the merge shape below.

| Aspect | `applyCollectedToStore` (`src/webCollect.ts:65`) | `applyYahooCollectedToStore` (`src/yahoo/applyYahooCollectedToStore.ts:118`) |
| --- | --- | --- |
| `lastDataUpdate` write condition | `putStock` **before** `replaceDatas` with `lastDataUpdate: skipDaily ? (prev ?? null) : null`, then `replaceDatas` writes the last fresh bar date, then a **second** `putStock` when the last bar is today-and-unclosed restores `prev ?? null`. Net: skipDaily → previous; intraday → previous; otherwise → last bar date. | `putStock` **once, after** `replaceDatas`, with `nextLastDataUpdate()`: skipDaily → `existing ?? today`; intraday → `existing ?? null`; otherwise → `lastBarDate ?? existing ?? null`. |
| Differences in that rule | **skipDaily fallback differs**: CN keeps `null` when there is no previous stock, Yahoo falls back to `today`. Intraday and normal paths agree in effect (normal path: `replaceDatas` writes the same last-bar date Yahoo computes). CN reaches it via two writes; Yahoo via one. |
| `overview` slot | Always written as `null` (+ `overviewLastUpdate: null`) — CN recomputes the overview in `pipeline.ts`. | `mergeOverview(payload.overview, existing?.overview)` + `overviewLastUpdate: today` (B3 field-level merge: degraded payload does not overwrite good data). |
| `name` fallback | `payload.name ?? ticker` — existing name is **ignored**. | `payload.name \|\| existing?.name \|\| ticker`. |
| `bars` write | `if (bars.length) replaceDatas(...)` — guard prevents an empty skipDaily payload from wiping the bar file. | Identical guard. |
| Reports | Derived from `f10Text` inside the function: `composeReports(parseFinanceIndicatorsAllTables(f10Text))`; skipped when `f10Text` is empty. | Taken from `payload.reports`; split FY (`fields.period_kind === 'FY'`) from quarterly; quarterly → `addPerformanceReports` (dedupe by `report_date`); FY → merged into `yahooAnnualKey` meta **against the existing rows** (a truncated response must not erase earlier fiscal years). |
| Meta keys | `f10Key`, `capitalKey` (text). | `yahooCapitalKey`, `yahooProfileKey`, `yahooAnnualKey`, `unadjustedKey`. Profile/`capital` written only when non-degraded (downgrade never overwrites). |
| Idempotency | `replaceDatas` full replace; `addPerformanceReports` PK dedupe; metas overwrite. | Same, plus annual-row merge and "downgrade does not overwrite" on profile/capital. |
| Failure path | None — pure function, no `try/catch`; unparsable F10 yields zero reports. | None — pure function, no `try/catch`. |
| Return shape | `{ ticker, f10Text: payload.f10Text \|\| null, snapshot, name: payload.name, capital: parseCapitalStructure(capitalText) }` | `{ ticker, f10Text: null, snapshot, name: payload.name, capital: payload.capital }` |

### What the table says about the merge

Six genuine differences (D1 `lastDataUpdate` fallbacks, D2 overview slot, D3 name fallback,
D4 report source, D5 meta surface, D6 return derivation). Nothing is "identical by accident"
except the bars guard and the PK-dedupe of `addPerformanceReports`.

Therefore the merge is **one entry point with a discriminated input**, not one code path:

- `src/applyCollected.ts` — `applyCollected(store, input)`, `input` is
  `{ market: 'cn', … } | { market: 'hk' | 'us', … }`, branches keyed on `market` exactly at the
  six cells above. Each branch keeps the current rule **verbatim** — including CN's two-write
  dance for `lastDataUpdate`, because that ordering is what `replaceDatas`-writes-the-stamp and
  the intraday restore depend on.
- `applyCollectedToStore` / `applyYahooCollectedToStore` stay as thin adapters (build the input,
  call, map the result). Every existing call site and test keeps its signature — the blast
  radius stays inside two adapters instead of the whole collection path.

A literal single-path merge (same writes for both chains) is rejected: D1/D2/D3 are load-bearing
(each has its own bug-fix comment referencing a shipped data-loss incident). Averaging them
would re-open those bugs to make the code look uniform.

---

## Original plan (kept for reference)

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
