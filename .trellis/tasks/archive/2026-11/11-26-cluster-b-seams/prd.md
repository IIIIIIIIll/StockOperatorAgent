# Unify cluster B context-acquisition seams

## Goal

Level-2 decomposition of cluster B (`docs/axiomatic-design-2026-11-26.md` §6) classifies it as
**DECOUPLED** — no row owns two DPs, so it is fixable by tuning rather than restructuring.
Three drift surfaces remain:

1. **Same module, divergent switch semantics.** `billionsEnabled('FINDB')` gates the pipeline
   port (`app/lib/runner.ts:190`); `billionsEnabled('SEARCH'|'TWITTER')` gates the node
   (`src/agents.ts:423-424`).
2. **Three literals for one failure class.** `src/pipeline.ts:340` (`MCP_NO_KEY_TEXT`),
   `src/agents.ts:355` (`'【…检索失败】'`), `src/agents.ts:463` (fixed text).
3. **Abort does not reach the pipeline.** Pipeline injectors are synchronous closures
   (`src/pipeline.ts:323-327`) and cannot see `deps.signal`; the analyst honours it at
   `src/agents.ts:419`.

Parent doc: `docs/axiomatic-design-2026-11-26.md` §9.4.

## Requirements

- **R1 — Verify before unifying (1).** `FINDB` is natural-language financial query; `SEARCH` and
  `TWITTER` are retrieval. They may legitimately be different capabilities. If they are
  different, **document the distinction at both sites** rather than merging them. Do not
  collapse two capabilities into one switch to make the code look tidier.
- **R2** One degradation vocabulary for one failure class. Keep per-market variants where the
  message genuinely differs (`src/pipeline.ts:324` is a market-specific "no source" note, not a
  failure).
- **R3** Abort reaches the pipeline injectors: an abort mid-collection stops the injected fetch.
- **R4** Three sub-changes, three commits inside this child.
- **R5** No behaviour change on the happy path.

## Acceptance Criteria

- [x] (1) resolved — either unified, or both sites carry a comment naming why they differ
- [x] (2) one module-level constant per failure class; no duplicated literal
- [x] (3) aborting mid-run cancels the injected intel fetch, proven by a test
- [x] `npm test && npm run typecheck` green

## Out of scope

Moving `BillionsInformationAnalyst`'s prefetch out of the agent. That is the `FR4 × DP5` blocker
and the reason the matrix is not triangular — deferred at parent level (est. 2–3 days).

## Execution notes

### (1) Switch semantics — **two capabilities, not one** (commits: `4bfdfcc`)

Verified against the call sites rather than the switch names:

| | `FINDB` | `SEARCH` / `TWITTER` |
| --- | --- | --- |
| Call | `client.finDb()` | `client.search()` / `twitterSearch()` |
| Payload | one natural-language answer | list of retrievable items |
| Where | **before** the graph → `deps.billions` → pipeline block 5 | **inside** the graph → the information analyst's own prefetch sections |
| Consumer | `buildStockInformation` | `BillionsInformationAnalyst` |

They share only the 亿信 master switch (`s.billions`) and the `BILLIONS_CAP_FIELD` map in
`src/switches.ts`, which is already the single source of switch naming and semantics. Merging
them would mean "turn off the financial answer" also kills analyst source retrieval. Documented
at both sites instead of merged (R1's intended outcome).

### (2) Degradation vocabulary (`c9b5c25`)

New `src/degradation.ts` — builders grouped by failure class, not by call site:
`sourceFailureText`, `sourceEmptyText`, `searchFailureText`, `emptyResultPhrase`,
`queryFailurePhrase`. Nine sites collapsed: `agents.ts` ×5, `webSearch.ts` ×2, `mcp.ts` ×2,
`app/lib/runner.ts` ×2.

- **One byte change, deliberate:** mcp's empty-result text `（通达信 MCP 无返回数据）` was the
  only outlier spelling of the same class → now `（通达信 MCP 无返回结果）`. `test/mcp.test.ts`
  updated with the justification inline. Every other string is byte-identical.
- Kept out of the module: "capability not configured" placeholders (`MCP_NO_KEY_TEXT` lives in
  `mcp.ts`; that class means *off*, not *failed*) and the market-specific "no source for this
  market" note in pipeline block 4 (different markets, different text by design).
- Lint: `parseDdgHtml`'s two `while ((m = re.exec(html)))` loops became `for` loops
  (assignment-in-expression). No behaviour change.

### (3) Abort propagation (`9923da9`)

The seam is **not** `PipelineDeps` injectors — those are already-resolved closures; by the time
`buildStockInformation` runs, no network call happens. The network is in the controller's
`fetchIntel` phase, which had no cancellation channel at all. So the fix threads a real signal
from the controller into that phase:

- `AnalysisController` owns one `AbortController` per run; `cancel()`, watchdog timeout, and a
  superseding `start()` all abort it. `runner.run` keeps its own abort channel — cancel still
  does not force-abort the LLM stream (unchanged semantics).
- `fetchIntel(ticker, market, keys, signal)` → the three `make*Intel` → check `aborted`
  **before firing** and **after the response** (discard, do not inject stale intel).
- Proof: `test/intel-abort.test.ts` stubs `fetch` and asserts zero calls with a pre-aborted
  signal, plus a non-aborted baseline so a `return undefined` stub cannot pass. Controller test
  asserts `cancel()` flips the signal handed to `fetchIntel` and the run never reaches `runner.run`.

**Residual gap, recorded not hidden:** in-flight requests are not cancelled — the clients'
fetch injection points do not take a signal. What this buys is "requests that have not started
do not start", which is the whole quota leak when cancel lands during collection.
