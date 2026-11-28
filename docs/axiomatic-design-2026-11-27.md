# Axiomatic Design Analysis — StockOperatorAgent (re-run)

> Method: Nam Pyo Suh, *The Principles of Design* (1990) / *Axiomatic Design* (2001).
> Two axioms: (1) Independence — maintain independence of FRs; (2) Information — minimize
> information content. Domains: Customer → Functional (FRs) → Physical (DPs) → Process.
>
> **This is a re-derivation, not a revision.** The 2026-11-26 document
> (`docs/axiomatic-design-2026-11-26.md`) is treated as a prior claim set to be re-tested, not
> as a starting point to be updated. Every FR/DP label, every matrix cell and every
> classification below was re-derived from the current tree (`HEAD = de6904c`, 2026-11-27) and
> is tagged with the file:line that proves it. Where the two documents disagree, §2 says which
> claim fails and why.
>
> **New in this run:** the headline structural claim is now *machine-checked*, not argued in
> prose — `tools/ad-matrix.mts` exhaustively searches all 9! DP orderings and prints a minimal
> blocking certificate. Reproduce with `node --experimental-strip-types tools/ad-matrix.mts`.

---

## 0. What changed in the tree since 2026-11-26

Five remediation children from the previous analysis landed (all archived, one commit each,
`3fb5f61..de6904c`):

| Change | Commits | Effect on this analysis |
|---|---|---|
| adjclose degradation marked (`AdjustResult`, `unadjusted:` meta, block-1 warning) | `7c37f3d` | register item 1 closed **in the prompt** — but see §2.3: the UI was not covered |
| role registry data split to `src/roleSpecs.ts` | `16c333e` | DP5 unchanged (one DP, two modules); prompt wiring is now data-driven |
| `StoreLike` diagnostics made required (`ready`/`flush`/`getLast*`) | `3a18811` | cluster C table becomes rectangular by **contract** — §6.3 shows it is still unequal by **capability** |
| cluster B seams: switch doc, `src/degradation.ts` vocabulary, abort → intel prefetch | `4bfdfcc`, `c9b5c25`, `9923da9` | removes three drift surfaces; adds one shared module (§2.5) |
| two apply functions collapsed to `src/applyCollected.ts` | `34517c9`, `b85dc1e` | cluster A's A4 owns one DP now; **but DP2 gained a dependency on DP3** (§2.4) |

---

## 1. Method, and how each claim is checked

| Step | How it was done in this run |
|---|---|
| FR/DP audit | Re-derived from the module graph (`src/`: 10 970 lines, 60 modules; `app/lib`: 5 401 lines) and the import edges, not from the previous doc's list |
| Cell evidence | Each populated cell needs an `import`/call edge with file:line; each `—` was checked for the obvious edge kinds (import, store read/write, switch read) |
| Independence | Exhaustive search over all DP orderings + minimal blocking certificate (`tools/ad-matrix.mts`) |
| Zigzag level 2 | Sub-matrices rebuilt for the three clusters; cluster A and C defects are now *closed*, so their level-2 rows changed shape |
| Information axiom | Re-scored per FR against today's guards and today's gaps |
| Register | Every item re-tested on the current tree; one item is new and was **created by** the remediation (§9.1) |

---

## 2. Corrections — to the previous analysis, and to this design

### 2.1 DP8 was under-defined, and that hid three cells

The 2026-11-26 doc defines DP8 as *"Freshness gates — `src/gates.ts`, `src/collector.ts:29-50`"*.
But `gates.ts` is not only the freshness gate: it is the **market calendar and clock**
(`marketToday`, `marketSessionClosed`, `getLastBusinessDay`). Three consumers of the clock are
outside the collection path and were therefore invisible under the narrow definition:

| Cell | Evidence |
|---|---|
| **FR4 × DP8** | `src/pipeline.ts:264` — `const today = deps.today ?? marketToday(market)`, which drives block 1's date labelling |
| **FR5 × DP8** | `src/agents.ts:260` — `.replace('{current_date}', getLastBusinessDay(marketToday(market)))` inside the prompt |
| **FR9 × DP8** | `app/screens/DataScreen.tsx:119` — `today: bars.length ? … : marketToday(market)` |

**DP8 is therefore redefined as "market calendar + freshness clock".** The previous matrix missed
these three cells; density rises from 25/81 to 31/81 before any other correction.

### 2.2 FR9 was badly understated: the UI re-derives instead of consuming

The previous matrix gave FR9 (present) three DPs: `DP5, DP7, DP9`. In the current tree the
presentation layer **imports the derivation and assembly modules directly and recomputes**:

```ts
// app/screens/DataScreen.tsx
import { computeAll } from '../../src/indicators.ts';                       // DP3
import { changePercentSeries, fmtNumber, turnoverPct } from '../../src/pipeline.ts';  // DP4
import { financialTrendSeries, salesGrossMargin } from '../../src/chartData.ts';      // DP3
import { marketToday } from '../../src/gates.ts';                           // DP8
... composeOverview(...)  :110   computeAll(...)  :155   turnoverPct(...)  :240
// app/screens/LevelsScreen.tsx:19 — changePercentSeries, fmtNumber from pipeline.ts
```

So FR9 spans **DP3, DP4, DP5, DP7, DP8, DP9** — six DPs, same count as the coupling hub's row.
Consequence that matters more than the count: **the derivation is consumed twice** — once as
prompt context (FR4) and once as screen data (FR9) — so any change to a derivation function must
be made to agree in two independent consumers, with no shared "rendered once" boundary. This is
the same defect class as the optional-`StoreLike`-member problem that already shipped a bug: a
narrow interface that stops short of the observable contract.

### 2.3 The remediation created one new silent-wrong-number split

`7c37f3d` marks a degraded (unadjusted) series and warns in **prompt block 1**
(`src/pipeline.ts:294-297`). It does **not** reach the UI:

```text
rg -n "unadjusted" src/pipeline.ts app/screens/DataScreen.tsx app/components/*.tsx
→ only src/pipeline.ts:12,294,295,296   (zero hits under app/)
app/screens/DataScreen.tsx:80 → changePercentSeries(bars)   // no marker consulted
```

Result: for a series whose adjustment failed, the prompt says "涨跌幅含除权/拆股缺口" while the
chart table and the price-level ladder still render the fabricated change percent as fact. The
system range is now **inconsistent between two outputs of the same data**. This is a regression
*in kind*, introduced by scoping the fix to the prompt.

### 2.4 DP2 now depends on DP3 — a new coupling created by the apply merge

Collapsing the two apply functions (`b85dc1e`) put the CN derivation call inside the single
write path:

```ts
// src/applyCollected.ts:29-30, 250-256
import { parseCapitalStructure, parseFinanceIndicatorsAllTables } from './f10.ts';  // DP3
import { composeReports } from './reports.ts';                                       // DP3
const reports = composeReports(ticker, name, parseFinanceIndicatorsAllTables(input.f10Text));
```

Before, that call lived in `webCollect.ts` — also DP2 — so the fact is not new, but it is now
inside the module that *is* A4, and therefore **FR2 × DP3 is unavoidable**: acquisition cannot
finish without running derivation. Combined with the pre-existing `FR3 × DP2` (payload shape
bounds what can be derived) this is a genuine two-way pair, and it is one of the reasons the
matrix is coupled rather than decoupled.

### 2.5 `src/degradation.ts` is a DP–DP shared module, not an FR-level cell

`degradation.ts` is imported by `src/agents.ts` (DP5), `src/mcp.ts` + `src/webSearch.ts` (DP6) and
`app/lib/runner.ts` (DP2's intel port). At the FR level this produces no new X — those cells
already exist — but it is worth naming: it is a **shared vocabulary module across two DPs**, and
such a module is only safe because it is pure data with no policy. It must stay that way; the
moment a builder in there needs a switch or a store it becomes a coupling hub of its own.

### 2.6 Previously claimed, re-verified

- **"No `?? 0` / `|| 0` fallbacks in `src/`"** — still true after 20 commits.
  `git diff 3fb5f61..HEAD -- src/ | grep '^+' | grep -E '\?\? 0|\|\| 0'` → empty.
- **"No triangular ordering exists"** — re-confirmed, now by exhaustive search (§5). The minimal
  blocking certificate is six FRs: `FR1 + FR2 + FR4 + FR5 + FR6 + FR9`.
- **"Market predicate is single-sourced"** — still true; `app/lib/proxies.cjs` delegates to
  `yahooMarketOfTicker`, which now returns `Exclude<Market,'cn'>` (`src/yahoo/webYahooCollect.ts:22`).

---

## 3. Requirement set (re-derived)

Nine FRs, three constraints — the count survived re-derivation; two FR definitions sharpened.

| ID | FR | Delivered where (current line) |
|---|---|---|
| FR1 | Resolve raw input to a canonical `(ticker, market)` | `src/market.ts:57-81`, `app/lib/startGuards.ts:6` |
| FR2 | Fetch a vendor payload for market M **and land it in the store** | `src/webCollect.ts:83`, `src/yahoo/deviceYahooCollect.ts:220`, `src/applyCollected.ts:139` |
| FR3 | Derive quantitative series from the payload | `src/indicators.ts:221`, `src/overview.ts:106`, `src/reports.ts:87`, `src/adjust.ts:159` |
| FR4 | Assemble the analysis context without loss or fabrication | `src/pipeline.ts:261-332` |
| FR5 | Produce independent per-discipline analyses | `src/committee.ts:71-89`, `src/agents.ts:135` |
| FR6 | Ground theses in retrieved external evidence | `src/toolLoop.ts:88`, `src/webSearch.ts:254`, `src/mcp.ts:249`, `src/billionsTools.ts:113` |
| FR7 | Reconcile opposing theses into one decision | `src/committee.ts:97-111`, `src/agents.ts:527` |
| FR8 | Persist data and runs; reuse while still valid | `src/store.ts:70-90`, `app/lib/runArchive.ts`, `src/gates.ts:120` |
| FR9 | Present results (tables, charts, price levels, per-role progress) | `app/screens/*`, `src/chartLayout.ts`, `src/levels.ts:219`, `src/events.ts:103` |

| ID | Constraint | Why it is a constraint, not an FR |
|---|---|---|
| C1 | One behaviour spec across web / Electron / Android | No output of its own; bounds *how* FR1–FR9 may be realized (`app/lib/capabilities.ts`, zero platform deps in `src/`) |
| C2 | Runtime switches + credential locality | Read *inside* other FRs' implementations (`src/agents.ts:433`, `src/committee.ts:147`, `src/pipeline.ts:330`) |
| C3 | Latency / cancellation / timeout bounds | `app/lib/runWatchdog.ts:12` (300 s), `src/events.ts:195-201` (`AbortSignal.any`), `src/retry.ts:73` |

### Design parameters (9)

| ID | DP | Modules |
|---|---|---|
| DP1 | Market model | `src/market.ts`, `app/lib/startGuards.ts` |
| DP2 | Collector + transport + **landing** | `src/tdx/*`, `src/yahoo/*`, `src/webCollect.ts`, **`src/applyCollected.ts`**, `app/lib/proxies.cjs` |
| DP3 | Derivation functions | `src/indicators.ts`, `overview.ts`, `reports.ts`, `f10.ts`, `adjust.ts`, `chartData.ts`, `yahoo/composeYahoo*.ts` |
| DP4 | Context assembly | `src/pipeline.ts`, `src/prompt.ts` |
| DP5 | Agent graph + role registry | `src/agents.ts`, `src/committee.ts`, `src/roleSpecs.ts` |
| DP6 | Tool layer | `src/toolLoop.ts`, `webSearch.ts`, `mcp.ts`, `billionsTools.ts`, `degradation.ts` (vocabulary only) |
| DP7 | Persistence | `src/store*.ts`, `app/lib/runArchive.ts`, `app/lib/desktopBridge.ts` |
| DP8 | **Market calendar + freshness clock** | `src/gates.ts`, `src/collector.ts:29-50` |
| DP9 | Presentation | `app/screens/*`, `app/components/*`, `src/chartLayout.ts`, `src/levels.ts`, `src/events.ts` |

**FR/DP parity 9/9.**

---

## 4. The design matrix

`{FR} = [A]{DP}`, X = DP_j affects FR_i.

|  | DP1 | DP2 | DP3 | DP4 | DP5 | DP6 | DP7 | DP8 | DP9 |
|---|---|---|---|---|---|---|---|---|---|
| **FR1** resolve | **X** | | | | | | | | |
| **FR2** fetch + land | | **X** | X ᴺ | | | | X | X | |
| **FR3** derive | | X | **X** | | | | | | |
| **FR4** context | | X | X | **X** | X | | X | X ᴺ | |
| **FR5** analyses | | | | X | **X** | X | | X ᴺ | |
| **FR6** evidence | | | | | X | **X** | | | |
| **FR7** reconcile | | | | | X | X | **X** | | |
| **FR8** persist | | | | | X | | X | X | |
| **FR9** present | | | X ᴺ | X ᴺ | X | | X | X ᴺ | **X** |

ᴺ = cell added by this re-run (6 cells). **Density: 31/81 = 38.3 %** (2026-11-26 claimed
25/81 = 30.9 %). 9 diagonal, 22 off-diagonal.

Cell evidence (every off-diagonal):

| Cell | Evidence |
|---|---|
| FR2×DP3 | `src/applyCollected.ts:250-256` — landing calls `parseFinanceIndicatorsAllTables` + `composeReports` |
| FR2×DP7 | `src/collector.ts:33-40` — skip gate reads `store.getStock` / `getPerformanceReports` |
| FR2×DP8 | `src/collector.ts:35`, `src/applyCollected.ts:195-201` — clock decides skip and stamp |
| FR3×DP2 | `app/lib/analysisController.ts:539-548` — payload shape bounds derivable series (e.g. `adjClose: null`) |
| FR4×DP2 | `src/pipeline.ts:283-296` — reads collector-written meta slots (`metaKeys.ts`), including `unadjusted:` |
| FR4×DP3 | `src/pipeline.ts:305`, `:309-317` — indicators, financial blocks |
| FR4×DP5 | `src/agents.ts:325` — `BillionsInformationAnalyst` prefetches context inside the agent |
| FR4×DP7 | `src/pipeline.ts:264-270` — store reads |
| **FR4×DP8** | `src/pipeline.ts:264` — `marketToday(market)` sets block-1 date |
| FR5×DP4 | `src/agents.ts:245-247` — `stockInfo()` reads `state['stock_information']` |
| FR5×DP6 | `src/committee.ts:147` — per-role tool list |
| **FR5×DP8** | `src/agents.ts:260` — `{current_date}` = `getLastBusinessDay(marketToday(market))` |
| FR6×DP5 | `src/agents.ts:479` — tools injected into trader nodes |
| FR7×DP5 | `src/committee.ts:97-111` — `buildEdges` enforces expert→trader→revise→manager |
| FR7×DP6 | `src/agents.ts:531-534` — manager reads `bullish_opinions.at(-1)` |
| FR8×DP5 | `app/lib/historyController.ts:299` — persisted artifact keyed by `ROLES[].stateKey` |
| FR8×DP8 | `src/gates.ts:120` — `dailyFresh` / `reportsFresh` |
| **FR9×DP3** | `app/screens/DataScreen.tsx:110,155,84` — `composeOverview`, `computeAll`, `financialTrendSeries` |
| **FR9×DP4** | `app/screens/DataScreen.tsx:12`, `LevelsScreen.tsx:19` — imports `changePercentSeries`/`turnoverPct` **from `pipeline.ts`** |
| FR9×DP5 | `src/events.ts:140-144` — nodeName→roleKey map drives per-role tabs |
| FR9×DP7 | `app/lib/runArchive.ts` → `historyController` → history UI |
| **FR9×DP8** | `app/screens/DataScreen.tsx:119` — `marketToday(market)` for the placeholder date |

Checked empty (imports and call sites inspected): FR1×DP2..9, FR6×DP7/DP8, FR7×DP3/DP4/DP8,
FR8×DP3/DP4, FR9×DP1/DP2.

---

## 5. Independence axiom

### 5.1 The design is coupled, and this is now machine-checked

`tools/ad-matrix.mts` enumerates all 9! = 362 880 DP orderings and, for each, assigns FRs to
positions by earliest-deadline order (optimal for "row placed at position ≥ its largest column
position"). Output:

```text
2026-11-27: 31/81 = 38.3%  可三角化=false
  最小阻塞核心: FR1 + FR2 + FR4 + FR5 + FR6 + FR9
2026-11-26: 25/81 = 30.9%  可三角化=false
  最小阻塞核心: FR1 + FR2 + FR3 + FR4 + FR5 + FR7 + FR9
```

So: no ordering makes the matrix triangular in either direction, and the *smallest* witness set
is six FRs. Six of nine requirements already cannot be satisfied in sequence — that is the
precise meaning of "coupled", and it is stable across both versions of the analysis.

### 5.2 The obstruction is stage-spanning, not the hub size

DP5 (agent graph) touches the most FRs (6), but **DP8 now ties DP7 for second place (5 each)** —
and DP8 is the one that spans *all three* stages: fetch (FR2), context (FR4), analysis (FR5),
persistence (FR8), presentation (FR9). DP3 also widened from 2 to 4. The shape of the problem is
therefore not "the agent graph is too big" but "**two infrastructure DPs (clock, persistence) and
the derivation library are consumed by every stage**". Splitting the agent graph would not
triangularize this matrix; narrowing what the clock and the derivation library are allowed to
serve would.

### 5.3 What is cleanly decoupled

- **FR1 ← DP1**: one cell, no I/O. Unchanged.
- **FR6 ← DP6**: one cell of its own; the tool layer reads no store and no clock (verified: zero
  `store.` / `marketToday` hits in `webSearch.ts`, `mcp.ts`, `billionsTools.ts`). This is the
  healthiest boundary in the system and should be the template for others.
- **FR3 ← DP3**: one leak (`FR3×DP2`).

---

## 6. Level-2 decomposition (zigzag), updated

### 6.1 Cluster A — acquisition × platform: coupled, but its worst row is fixed

Sub-FRs of FR2: A1 routing · A2 fetch · A3 freshness skip · A4 land-in-store.

|  | P1 contract | P2 dispatch | P4 endpoint/gate | P5 store wiring |
|---|---|---|---|---|
| **A1** | `MarketCollector` `src/collector.ts:20` | `selectCollector` `app/lib/collectorSelection.ts:21` | `proxies.cjs` market gate | — |
| **A2** | `collectAll` `tdx/quoteClient.ts` | — | `doCollect` vs `makeClient` | — |
| **A3** | `resolveSkipGates` `collector.ts:35` | — | query params | — |
| **A4** | **`applyCollected` `src/applyCollected.ts:139`** (single) | — | — | `setYahooStore` `app/lib/runner.ts:60` |

A4 used to own two DPs; it now owns one. **What did not change:** A4 still depends on the
platform store *and* on DP3 (§2.4), so cluster A remains coupled — the change removed a
duplicated decision surface, not the cluster's coupling.

### 6.2 Cluster B — context acquisition: decoupled, seams closed

Sub-FRs of FR4 (B1 store reads · B2 meta parses · B3 intel injection · B4 degradation text) ×
sub-FRs of FR5 (Q1 prefetch · Q2 web fallback · Q3 degradation · Q4 abort · Q5 framing).

Populated: B3×Q1/Q2 and B4×Q1/Q2. Class: **decoupled** — adjustable in order, no rework.

The three drift surfaces named on 2026-11-26 are closed:

| Was | Now |
|---|---|
| `FINDB` vs `SEARCH`/`TWITTER` semantics unstated at both sites | Both sites carry a paragraph naming why they are **two capabilities** (`app/lib/runner.ts:196-210`, `src/agents.ts:437-442`) — decided *not* to merge |
| Three literals for one failure class | One module, `src/degradation.ts`; zero surviving duplicates (grep verified) |
| Pipeline injectors cannot see `deps.signal` | Signal threaded `analysisController → fetchIntel → make*Intel`; un-started requests do not fire, and an in-flight result is discarded (`test/intel-abort.test.ts` asserts `fetch` calls = 0) |

Residual: in-flight HTTP is still not signal-aware (client fetch injection points do not take a
signal), so "cancel" means "stop issuing", not "abort on the wire". Recorded, not hidden.

### 6.3 Cluster C — persistence × platform: rectangular by contract, unequal by capability

|  | `IdbStore` | `FileStore` | `DesktopStore` | `Store` (sqlite) | `InMemory` |
|---|---|---|---|---|---|
| C1 durable write | ✓ | ✓ | ✓ | ✓ | ✓ (memory) |
| C2 cold read-back | ✓ | ✓ | ✓ | — (always open) | — |
| C3 write ordering | ✓ queue | ✓ queue | ✓ queue | sync | sync |
| C4 failure surfacing | write ✓ / read **null** | write ✓ / read ✓ | write ✓ / read **null** | null | null |
| C5 readiness (`ready()`) | ✓ | ✓ | ✓ | trivial | trivial |

All five now *satisfy the interface* — that is what `3a18811` bought, and it is real: a sixth
backend that forgets `getLastLoadError` fails `tsc` (and `npm run typecheck` now covers `app/`,
where the original `DesktopStore` bug lived).

But the interface is satisfied while **the capability is absent** on three of five backends
(`getLastLoadError` returns `null` where nothing can be detected; `Store`/`InMemoryStore` have no
failure channel at all). `null` is the honest value — it is not a fabricated "ok" — yet a caller
cannot distinguish "no failure recorded" from "no detection exists". Under Axiom 2 this is a
residual information cost, not a structural defect. The honest description of cluster C today:
**rectangular matrix, non-uniform information.**

---

## 7. Information axiom (re-scored)

`I = −log₂P`, P = probability the design meets the FR inside its design range.

| FR | P (was → now) | I (bits) | What sets P today |
|---|---|---|---|
| FR1 resolve | 0.95–0.99 | 0.01–0.07 | Closed lookup, no I/O |
| FR2 fetch + land | 0.5–0.8 → **0.55–0.82** | 0.29–0.86 | Still no transport retry (`yahooClient.ts:19`); 40 s per request, 10-year paging; **landing is now one code path** (A4 merged), which removes a class of drift, not the network risk |
| FR3 derive | 0.85–0.95 → **0.9–0.96** | 0.06–0.15 | `NaN → N/A`, never a fabricated 0; degradation now **returns a flag** instead of a warn — but the flag is unused by the UI (§2.3, §9.1) |
| FR4 context | 0.85–0.95 → **0.87–0.96** | 0.06–0.2 | Deterministic, golden-tested; block 1 now marks degraded adjustment; **stale overview slots still spread as current** (§9.2) |
| FR5 analyses | 0.75–0.9 | 0.15–0.4 | 3 attempts + backoff (`retry.ts:73`), 15 tool rounds (`toolLoop.ts:14`), empty→placeholder with `'degraded'` status |
| FR6 evidence | 0.6–0.8 | 0.32–0.74 | Per-run call caps; `EXHAUSTED_NO_ANSWER_TEXT` (`toolLoop.ts:48`) |
| FR7 reconcile | 0.6–0.85 | 0.23–0.74 | Single LLM call, no schema, no vote; placeholder text still fed downstream (§9.5) |
| FR8 persist | 0.8–0.95 → **0.85–0.96** | 0.06–0.23 | Diagnostics are required and checked in `analysisController`; no holiday calendar — "today" is a weekend-only proxy (`gates.ts:13-25`) |
| FR9 present | 0.9–0.97 → **0.85–0.95** | 0.07–0.23 | Static render, e2e-covered; **P went down**: the UI re-derives (§2.2) and ignores the adjustment marker (§2.3) |

**C1 (platform equivalence) still dominates at I ≈ 1.3–2.7 bits** — 4× all FRs together. Unchanged
in conclusion, and `src/events.ts`'s per-node `'degraded'` status remains the best live measurement
of `−log₂P` in the codebase; keep it.

---

## 8. Silent-wrong-number register (re-tested, 2026-11-27)

Ordered by damage. Every entry re-verified on the current tree.

| # | Item | Status | Evidence |
|---|---|---|---|
| 1 | adjclose degraded → unadjusted series published | **partially closed** | Marked for the prompt (`src/pipeline.ts:294-297`); **UI unmapped** (§2.3) |
| 2 | Stale overview slots resurrected and spread as current | open | `src/applyCollected.ts:75-90` (merge) + `src/pipeline.ts:277-286` (spread) |
| 3 | CN qfq event degraded to factor 1.0 | open | `src/adjust.ts:70,75` — `warn` only |
| 4 | Approximated turnover presented as real 成交额 | open | `src/yahoo/composeYahooOverview.ts:108-109` — no marker in the prompt |
| 5 | Placeholder conclusion treated as analyst output | open | `src/agents.ts:148,189` write `NO_CONCLUSION_TEXT`; `:245-247` re-injects it |
| 6 | Demo bars for the real ticker | open, not firing | `app/lib/runner.ts:70` `loadDemoData`; no demo/real discriminator |

**New item created by the remediation:**

**1b. The adjustment marker is prompt-only.** `unadjusted:` is read at exactly one place
(`src/pipeline.ts:294`). `app/screens/DataScreen.tsx:80` renders `changePercentSeries(bars)` with
no marker check, so the same series is described as degraded in the prompt and as fact in the
chart. Damage is lower than item 1 (a human looking at a chart with a 4:1 split gap usually
notices), but it is the same axiom violation, and it is a **split system range** — two outputs of
one dataset that disagree.

**Clean by inspection (re-checked):** no `?? 0` / `|| 0` in `src/`; arrested arithmetic yields
`NaN`/`N/A`; volume units are market-switched explicitly.

---

## 9. Ranked actions

### 1. Make the adjustment marker reach the UI — ~1–2 h
`app/screens/DataScreen.tsx:80` (and any chart series derived from it) must consult
`store.getMeta(unadjustedKey(ticker))` and render the same warning the prompt gets. Same pattern
as `pipeline.ts:294`. *Effect:* closes the split system range created by `7c37f3d`; cheapest
`I → ∞` branch to remove in the current tree (§9.1).

### 2. Give the overview slot provenance — ~2 h
`mergeOverview` (`applyCollected.ts:75-90`) keeps an old finite value when the incoming one is
invalid; `pipeline.ts:277-286` then spreads it as current. Add a per-slot origin date and render
stale slots as `N/A (as of <date>)`. *Effect:* closes register item 2, the highest-damage open
item. Note this is now a change in **one** branch — the apply merge made it cheap.

### 3. Mark the approximated 成交额 — ~1–2 h
`composeYahooOverview.ts:108-109`: when `opts.amount` is missing, the value is `volume × price`
(0.6–3 % error) with no marker. Reuse the `unadjusted:` pattern (meta key + block-1 line).
*Effect:* closes register item 4.

### 4. Decide what a degraded discipline may contribute — product decision, ~2–3 h
`agents.ts:148,189` writes `NO_CONCLUSION_TEXT` into state, `:245-247` re-injects it. Either omit
the section from trader/manager prompts or render it as explicitly empty. **This needs an owner
decision, not a refactor.** *Effect:* closes register item 5; affects report shape and therefore
the golden prompt tests.

### 5. Single derivation surface for prompt and UI — ~1 day
Introduce one function that produces "the numbers", consumed by both `pipeline.ts` and
`DataScreen.tsx`/`LevelsScreen.tsx`, so FR9 no longer depends on DP3/DP4/DP8 directly (§2.2).
*Effect:* removes 3 of the 6 newly found cells and, more importantly, removes the "two consumers
must agree" class of bug. Highest structural value in this list; highest effort.

### 6. Smaller items, no ordering between them
- CN qfq event degradation marker (register 3, `adjust.ts:70,75`) — ~1 h.
- Demo/real row discriminator (register 6, `runner.ts:70`) — ~1 h, not currently firing.
- Give `getLastLoadError` real detection on `IdbStore`/`DesktopStore`, or document
  `null = no channel` at the type (§6.3) — ~1–2 h.
- `FR4 × DP5` (the matrix blocker): move `BillionsInformationAnalyst`'s prefetch out of the agent
  — 2–3 days, the one change that could start reducing the coupling hub.

### Not recommended
- Splitting the agent graph into smaller roles to "reduce coupling". DP5's 6 cells come from its
  *stage position* (it is both the consumer of context and the producer of everything downstream),
  not from its size; FR9's newly found cells show the same pattern on the other end.
- Merging `FINDB` with `SEARCH`/`TWITTER`. They are different capabilities (§6.2).

---

## 10. What remains unproven

1. **UI coverage is still the weakest part.** `FR9 × DP3/DP4/DP8` is proven by imports and calls
   in `DataScreen.tsx` / `LevelsScreen.tsx`; the other `app/components/*` were not read line by
   line. The count 6 may be an undercount.
2. **FR2's information score is a judgement.** No telemetry on vendor failure rates; the range
   0.55–0.82 is inferred from timeouts, paging and the absence of transport retry.
3. **"Coupled" is proven for the 9×9 matrix as modelled.** If a cell is missing, the conclusion
   survives pro tanto (more cells cannot restore triangularity); if a cell is *spurious*, the
   proof could in principle fail — the minimal core (§5.1) lists exactly which six rows to
   re-check if anyone disputes a cell.
4. **No in-repo FR numbering exists.** Every label is derived here; the mapping from code to FR
   is reproducible, the names are not authoritative.
5. **The demo-data path (register 6) is untested at the boundary** — neither e2e run exercises a
   demo/real date collision.

---

## 11. Summary

The design is **coupled**: 31/81 cells, and an exhaustive search over all 362 880 DP orderings
finds no triangular form, with a six-FR minimal blocking certificate
(`FR1+FR2+FR4+FR5+FR6+FR9`, `tools/ad-matrix.mts`). The spine is still the agent graph (6 FRs),
but the re-run shows two quieter hubs with the same span — the **market clock** (DP8, now 5 FRs
across all three stages) and the **derivation library** (DP3, widened from 2 to 4 FRs, and now a
hard dependency of acquisition itself). The single most valuable *structural* insight of this run
is that presentation re-derives instead of consuming (§2.2), which is the same failure shape as
the optional-`StoreLike`-member bug that already shipped once.

The remediation closed 4 register items' root causes and one cluster's structural defect, and it
introduced exactly one new split: the adjustment marker stops at the prompt (§9.1b). The
highest-value next move is therefore not architectural — **carry the marker into the UI (1–2 h)**
— followed by provenance on the overview slot (2 h), before touching the big structural item
(one derivation surface, ~1 day).

---

## 12. Addendum — 2026-11-28 (register closed, FR4×DP7 removed)

Two independent bodies of work landed today. Both are recorded because one closed the correctness
register and the other changed the matrix itself.

### 12.1 The §8 register is empty

All six silent-wrong-number items plus the prompt-only-marker sub-item are closed. Every fix has a
test that flips when the fix is reverted (`test/apply-collected.test.ts`, `test/pipeline.test.ts`,
`test/turnover.test.ts`, `test/demo-data.test.ts`, `test/agents-prompt-golden.test.ts`).

| # | Item | Closed by |
|---|---|---|
| 1 | adjclose degraded → unadjusted published | `e9ec993` |
| 1b | marker is prompt-only | `e9ec993` |
| 2 | stale overview slots spread as current | `2eca6bd` |
| 3 | CN qfq event degraded to factor 1.0, log-only | `68db12d` |
| 4 | approximated 成交额 no marker | `2eca6bd` |
| 5 | placeholder conclusion treated as analysis | `1bdb874` |
| 6 | demo bars for the real ticker | `de77315` |

None of these moved a matrix cell. That is the expected outcome and not a failure: the register was
Axiom 2 (information), the matrix is Axiom 1 (independence). §9.1b's split is closed by
`src/degradation.ts` owning all four sentences, asserted reachable from both `pipeline.ts` (prompt)
and `DataScreen.tsx` (UI).

### 12.2 FR4×DP7 removed — **28/81 = 34.6 %**

`PipelineDeps.store` → `PipelineDeps.inputs`. The reads moved to `src/stockInputs.ts`
(`readStockInputs(store, ticker)`), which is DP4's *input assembly* half. `src/pipeline.ts` no
longer imports `StoreLike` at all — text assembly does not know the repository exists.

```text
2026-11-28B: 28/81 = 34.6%  可三角化=false
  最小阻塞核心: FR1 + FR2 + FR4 + FR5 + FR7 + FR9
```

§4's table and §5.1's densities are 2026-11-27 snapshots; this block supersedes both. FR4's row is
now `[2, 3, 4, 5, 8]`.

**The obstruction certificate moved, and that is worth reading.** FR6 dropped out and FR7 entered.
FR6's old membership followed from FR4→DP7, not from FR6's own row (FR6 = `[5, 6]`, the healthiest
boundary in the system — §5.3). The certificate is still six FRs and the matrix is still not
triangular: the conclusion survives, the witness changed.

**Why one cell and not five.** The read did not disappear; it moved from DP4's text assembly to
DP4's input assembly. The matrix asks "which FR must know that the repository exists", and that
answer genuinely changed for FR4 only. Recorded as −1.

### 12.3 DP7 scoping: there is no second removable cell

All ~60 non-vendored `store.*` call sites were classified (2026-11-28):

| FR | Consumer files | Sites | Verdict |
|---|---|---|---|
| FR2 land | `collector.ts`, `applyCollected.ts`, `tdx/deviceCollect.ts` | 22 | Inherent — writing is what the store is for |
| FR8 persist | `lastRun.ts`, `historyController.ts` | 4 | Inherent — a run record *is* persistence |
| FR9 present | `DataScreen`, `runner.ts`, `analysisController`, `LevelsScreen` | 26 | Inherent — the UI reads data; a selector layer moves the edge, does not delete it |
| FR4 context | `pipeline.ts` | 8 | **Removable — done above** |
| FR7 reconcile | rides on `pipeline.ts` | 0 own | Shares the FR4 edge; died with it |

DP7 is a repository. Four of its five readers genuinely need it. **Do not budget for a second
DP7 refactor** — there isn't one to find.

### 12.4 FR4×DP5 shares machinery with 12.2

Moving `_prefetch` out of `BillionsInformationAnalyst` and removing `store` from `PipelineDeps`
are the same move: *the layer that reasons stops acquiring its own inputs*. Both want an assembler
that answers "everything we know about ticker X". 12.2 built the first half of that assembler;
the prefetch is one more field it can fill.

Three prerequisites remain before the prefetch extraction is verifiable (currently it is not):
no prompt golden for `information_analyst`, no abort test for `_prefetch`, and the progress string
`'开始信息面素材检索。。。'` is emitted but unasserted. ~4 h of scaffolding, then ~1.5–2 days.

**Update (same day): the scaffolding is in.** `test/agents-prompt-golden.test.ts` now locks the
`information_analyst` query byte-for-byte (material block + `<external_untrusted_data>` framing +
the no-instruction clause), with a second case for the empty-material fallback;
`test/agents.test.ts` now asserts that an already-aborted signal throws `AbortError` with **zero**
billion requests issued, and that `'开始信息面素材检索。。。'` is the first progress message. The
prefetch extraction can now be attempted with a real rollback signal.

### 12.5 FR4×DP5 removed — **27/81 = 33.3 %**

Done the same day, in two commits: `0c42ec1` moved the implementation to `src/prefetch.ts`
(behaviour-identical, no cell moved), then the wiring moved — `events.ts` starts
`prefetchMaterials(...)` **before** building the graph, hands the promise through
`CommitteeDeps.materials`, and the analyst merely awaits it.

```text
2026-11-28C: 27/81 = 33.3%  可三角化=false
  最小阻塞核心: FR1 + FR2 + FR4 + FR5 + FR7 + FR9
```

FR4's row is now `[2, 3, 4, 8]`. DP5 drops from 6 cells to 5 and stops being the sole widest
column — it is no longer the coupling hub it was described as in §5.2.

**What the cell actually meant.** Not "the agent imports the fetch module" but "*the agent decides
when to fetch*" — FR4's acquisition was triggered from inside DP5. `src/agents.ts` now has zero
references to `prefetchMaterials`, `BillionsClient`, or a searcher; `CommitteeDeps` no longer has a
`billionsClient` field at all, so the committee **cannot** initiate a fetch even by accident.
Contract 12 in `test/architecture.test.ts` asserts both halves.

**Parallelism is preserved.** The promise starts before the graph is built, so the four concurrent
source requests still overlap the other experts' LLM calls. Moving the prefetch *before* the graph
without a promise would have serialised ~100 s ahead of every run — that was the reason not to do
the naive version.

**Honest caveat.** The materials are still fetched before the committee runs; only the initiator
changed. FR4×DP2/DP3/DP4/DP8 are untouched: they describe which *knowledge* assembling the context
requires, not who starts the request. One cell, not a hub collapse.

### 12.6 Full per-cell audit — and a bookkeeping correction

All 27 remaining cells were re-verified against HEAD and classified inherent / partial / removable.
See **`docs/ad-scoping-2026-11-28.md`** for the table, the evidence, and the costs.

One correction came out of it, and it is **not** an improvement: `FR7×DP7` never had evidence.
`grep -n "store\." src/committee.ts src/agents.ts src/roleSpecs.ts src/toolLoop.ts src/webSearch.ts
src/mcp.ts src/billionsTools.ts` returns **zero** hits — reconciliation consumes values
(`stock_information` string, `materials` promise), never rows. §12.3 had already written "FR7 rides on
pipeline.ts · 0 own · died with it", yet `MATRIX_2026_11_28B/C` kept the 7. The analysis moved; the
ledger did not.

```text
2026-11-28D: 26/81 = 32.1%  可三角化=false
  最小阻塞核心: FR1 + FR2 + FR3 + FR4 + FR5 + FR6 + FR9
2026-11-28C: 27/81 = 33.3%  可三角化=false
  最小阻塞核心: FR1 + FR2 + FR4 + FR5 + FR7 + FR9
```

Read the density drop as bookkeeping, not progress. The minimal obstruction core grows 6 → 7: FR7
was in the old witness because of a cell that did not exist. The shape of the obstruction changed;
the conclusion did not.

**The two cheapest real removals, neither yet done:**

| Cell | Move | Cost | Catch |
|---|---|---|---|
| `FR7×DP6` | give the manager a tool-free factory (mirror `committee.ts:58-59`) | ~30 min | loses on-demand retrieval during final judgement; contradicts `billionsTools.ts:3` |
| `FR4×DP8` | make `deps.today` required (`pipeline.ts:248` fallback out) | 1–2 h | no capability loss; ripples into `RunOptions` |

Together: **2 cells for ~2 hours**, an order of magnitude cheaper than the two refactors above.

### 12.7 FR4×DP8 removed — **25/81 = 30.9 %**

`FR7×DP6` was dropped from the plan after a second look: the manager's tool loop carries two
separate edges — "can look things up" (a real capability, documented at `billionsTools.ts:3`) and
"the loop can write a placeholder into the verdict" (a risk that `FinalReport.degraded` already
flags). Deleting the capability to erase a matrix cell is trading the product for the number.

`FR4×DP8` was done instead, and it is the cleanest of the four removals so far:
`PipelineDeps.today` is now **required**, the `?? marketToday(market)` fallback is gone, and
`src/pipeline.ts` no longer imports `gates.ts` at all.

```text
2026-11-28E: 25/81 = 30.9%  可三角化=false
  最小阻塞核心: FR1 + FR2 + FR4 + FR5 + FR6 + FR8 + FR9
```

**Three things the audit caught that the plan had wrong:**

1. "No call-site changes needed" was false. Two compile breaks: `src/events.ts:173`
   (`opts = {}` no longer satisfies `RunOptions`) and `tools/probe.mts:74` — the probe was the
   fourth consumer and the only one that omitted `today`. Both fixed; `run(ticker, opts)` is now
   required on the interface, so the compiler asks every entry point for a date.
2. **`today` is not a label.** It flows into `computeStockNumbers` → `composeOverview`, where it
   decides whether the last bar counts as the live day (volume/amount), the YTD base year, and the
   52-week window. A silent default was a silent set of wrong numbers — and that default had
   **zero test coverage** (all 23 `pipeline.test.ts` calls and all 12 `runner.run` calls in
   `events.test.ts` already injected a date). Making it required converts that into a compile error.
3. `src/agents.ts:262` still reads the clock (`getLastBusinessDay(marketToday(market))` for
   `{current_date}`), so `FR5×DP8` survives. Not touched: injecting a raw date there would drop the
   weekend rollback from the prompt with **no failing test**, because `agents.test.ts:372-383`
   recomputes from the real clock and would become an echo. That cell needs the hk/us fake-clock test
   first (see `docs/ad-scoping-2026-11-28.md` §4).

`test/architecture.test.ts` contract 13 pins the result: `src/pipeline.ts` may not import
`gates.ts`, and `PipelineDeps.today` must stay required.

