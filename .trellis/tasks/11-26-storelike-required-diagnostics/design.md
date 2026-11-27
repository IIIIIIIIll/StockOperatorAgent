# StoreLike required diagnostics — technical design

## The contract

```ts
// src/store.ts — added to StoreLike
ready(): Promise<void>;
flush(): Promise<void>;
getLastPersistError(): string | null;
getLastLoadError(): string | null;
```

## Implementations to touch

Enumerate before editing — do not trust this list:

```bash
rg -n 'implements StoreLike' src/ app/
```

Known at planning time:

| Impl | File | Shape |
| --- | --- | --- |
| `Store` (sqlite) | `src/store.ts` | sync — returns trivially |
| `IdbStore` | `src/store-idb.ts` | async hydrate; has `getLastPersistError` (`:205`), `ready` (`:116`) |
| `FileStore` | `src/store-file.ts` | async; has write (`:250`) and read (`:257`) diagnostics, `ready` (`:134`) |
| `InMemoryStore` | `src/store-memory.ts` | sync — returns trivially |
| `DesktopStore` | `app/lib/desktopBridge.ts` | write-through; has write (`:82`) + `flush` (`:90`) |

## Trivial implementations

For synchronous backends, the four members are one-liners:

```ts
async ready(): Promise<void> {}
async flush(): Promise<void> {}
getLastPersistError(): string | null { return null; }
getLastLoadError(): string | null { return null; }
```

Do **not** invent detection for backends that never had it. `null` means "no failure recorded",
which is true — those backends have no failure channel, and the PRD records that as a known gap.

## Removing the probes

`app/lib/runner.ts:34-36` declares a local `PersistentStore` type and `:66` casts to it to reach
`ready()`. Both go away once `ready()` is on `StoreLike`.

`app/lib/analysisController.ts` currently branches:

| Line | Current | After |
| --- | --- | --- |
| `:690` | `store.getLastLoadError?.()` | `store.getLastLoadError()` |
| `:696` | `store.getLastPersistError?.()` | `store.getLastPersistError()` |
| `:702-706` | `typeof store.flush === 'function'` | `await store.flush()` |

## Why this is the right fix, not just tidier

The optionality did no decoupling work: 4 of 5 implementations declare the members. Its only
observable effect was that the outlier dropped failure reporting without a compile error. Making
them required converts a silent runtime failure into a build failure, which is the property the
design was missing.

## Risk

Medium — eight files, one interface. But `tsc` is exhaustive: any implementation that misses a
member fails to compile, and any caller still using a probe fails too. No runtime behaviour
changes on the happy path.
