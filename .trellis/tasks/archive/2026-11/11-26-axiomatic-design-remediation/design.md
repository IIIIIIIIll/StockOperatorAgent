# Axiomatic design remediation — technical design

## Why five children, not one commit

Each child removes one distinct defect class with its own verification method. Combining them
would make a regression unattributable: a failing golden prompt test and a failing e2e
collection test in one diff cannot be bisected.

## File-conflict analysis

This is why the children are **serialized**, not parallel.

| Child | Files touched |
| --- | --- |
| 1 adjclose | `src/adjust.ts`, `src/yahoo/deviceYahooCollect.ts`, `src/pipeline.ts`, `src/metaKeys.ts` |
| 2 roles | `src/agents.ts` |
| 3 storelike | `src/store.ts`, `src/store-idb.ts`, `src/store-file.ts`, `src/store-memory.ts`, `src/store-node.ts`, `app/lib/desktopBridge.ts`, `app/lib/analysisController.ts`, `app/lib/runner.ts` |
| 4 cluster B | `src/pipeline.ts`, `src/agents.ts`, `app/lib/runner.ts` |
| 5 apply | `src/webCollect.ts`, `src/yahoo/applyYahooCollectedToStore.ts`, `src/yahoo/webYahooCollect.ts` |

Overlaps:

- `src/pipeline.ts` — child 1 and child 4
- `src/agents.ts` — child 2 and child 4
- `app/lib/runner.ts` — child 3 and child 4
- Yahoo collect path — child 1 and child 5

Serial order `1 → 2 → 3 → 4 → 5` resolves every overlap. Each child branches from the previous
child's merged state. **Do not run two children concurrently**, even in separate worktrees —
child 4 rebases against three earlier children.

## Shared contracts

### Child 1 introduces `AdjustResult`

```ts
// src/adjust.ts
export interface AdjustResult {
  bars: DailyBar[];
  adjusted: boolean;
  reason: string | null;   // null iff adjusted === true
}
```

`qfqAdjustByAdjClose` returns `AdjustResult` instead of `DailyBar[]`. Enumerate every caller
with `rg qfqAdjustByAdjClose` before editing — `tsc` is the gate, not memory.

`adjusted: false` must not suppress data. It sets a meta flag
(`src/metaKeys.ts` — a new `unadjustedKey`, required because architecture assertion 5 bans bare
meta literals in `src/`) which `src/pipeline.ts` renders as a warning line in the stock block.
Rationale in parent prd R5.

### Child 3 makes four members required on `StoreLike`

```ts
// src/store.ts:62-83
ready(): Promise<void>;
flush(): Promise<void>;
getLastPersistError(): string | null;
getLastLoadError(): string | null;
```

All five implementations must provide them. Sync backends (`Store`, `InMemoryStore`) return
trivially. `ready()` currently lives on a local `PersistentStore` type in `app/lib/runner.ts:34-36`
and is reached by a cast at `:66` — that cast is deleted as part of this child.

After the change, remove the probes at `app/lib/analysisController.ts:690`, `:696`,
`:702-706`. A new backend now fails `tsc` instead of failing silently, which is the whole point:
`app/lib/desktopBridge.ts:73-77` records the shipped regression this prevents.

### Child 2 keeps byte-parity

`expertReportsBlock` (`src/agents.ts:222-225`) and `infoSection` (`:193-199`) emit prompt text
locked by `test/agents-prompt-golden.test.ts`. The enumeration must reproduce the current bytes
exactly, including indentation and the `\n        \n` separators. `infoSection` is conditional
(returns `''` when the key is absent) while `expertReportsBlock` is unconditional — the
enumerator needs a per-role "omit if empty" flag. **The golden test is the gate; no test edits
allowed.**

## Risk

| Child | Main risk | Mitigation |
| --- | --- | --- |
| 1 | Silent signature change breaks an unseen caller | `rg` all callers first; `tsc` |
| 2 | Byte-parity drift in prompts | Golden test, no test edits |
| 3 | Five implementations, one wrong | `tsc` forces all five; behaviour covered by `test/store-file.test.ts`, `test/desktopBridge.test.ts` |
| 4 | Scope creep across three unrelated seams | Each sub-change its own commit inside the child |
| 5 | Highest blast radius — the collection path | Full e2e web + android + HK; do not merge on unit tests alone |

## Rollout / rollback

One commit per child on a task branch; rollback = revert that commit.

No migrations, no persisted-schema change, no config change. Child 3 changes a TypeScript
interface but not the stored bytes, so existing user data stays readable.

## Sequencing rationale

Cost-ordered (1 h, 1 h, 2 h, 4 h, 8 h) rather than value-ordered, because the cheap children
are also the safest and give fast visible progress. A value ordering would put child 3 (silent
desktop persistence failure) second; it is third here only because it touches eight files.
