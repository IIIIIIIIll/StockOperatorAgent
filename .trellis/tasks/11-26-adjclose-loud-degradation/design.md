# adjclose degradation — technical design

## Contract

```ts
export interface AdjustResult {
  bars: AdjCloseBar[];
  adjusted: boolean;
  reason: string | null;   // null iff adjusted === true
}

export function qfqAdjustByAdjClose(bars: readonly AdjCloseBar[]): AdjustResult;
```

## Which branches report failure

| Line | Branch | `adjusted` |
| --- | --- | --- |
| `:129` | empty input | `true` — nothing to adjust |
| `:134-137` | every bar lacks adjclose | **`false`** |
| `:161-164` | last factor non-finite or ≤ 0 | **`false`** |
| `:167-169` | per-bar `k === 1` | `true` — factor 1 legitimately means no adjustment |

The `k === 1` passthrough is **not** a failure. Treating it as one would mark every bar of a
never-split stock as degraded.

## Propagation

`src/yahoo/deviceYahooCollect.ts:239` is the only production caller. On `adjusted === false`:

1. `warn` with ticker and reason (log stays)
2. `store.setMeta(unadjustedKey(ticker), reason)`

`src/metaKeys.ts` gains, matching the existing arrow-const pattern:

```ts
export const unadjustedKey = (ticker: string): string => `unadjusted:${ticker}`;
```

## Rendering

`src/pipeline.ts:289` calls `formatStockOutput(...)`. When
`store.getMeta(unadjustedKey(ticker))` is non-null, **prepend** one line to block 1:

```text
⚠ 复权失败：以下涨跌幅含除权/拆股缺口（<reason>）
```

Prepend, not replace: the prices are still the best available and the model needs them.

## Why a meta flag and not a schema field

`StockRecord` is persisted by four backends and read by the SQLite `Store`. A schema field would
need a migration on every backend for a transient diagnostic. Meta keys already exist, are
per-ticker, and are overwritten on the next successful collection.

## Test changes

`test/hk-us-parity.test.ts` — 7 call sites become `qfqAdjustByAdjClose([...]).bars`. Two new
cases: all-null adjclose (`adjusted === false`) and invalid last factor (`adjusted === false`).

## Risk

Low. `tsc` forces every call site. The happy path is unchanged by construction — same `scale`
arithmetic, same output bars.
