# Axiomatic Design Analysis — StockOperatorAgent

> Method: Nam Pyo Suh, *The Principles of Design* (1990) / *Axiomatic Design* (2001).
> Two axioms: (1) Independence — maintain independence of FRs; (2) Information — minimize
> information content. Domains: Customer → Functional (FRs) → Physical (DPs) → Process.
> Date: 2026-11-26. Basis: 5 independent read-only verification lanes + parent spot-check.

## 0. Status of this document

A first-pass analysis (7 FRs × 7 DPs, 33% density, "decoupled on implementation, coupled on
variation") was **blocked** by adversarial review. Two of its seven FRs were constraints, four
bundled multiple requirements, its density arithmetic was wrong, and its headline structural
claim did not survive. This document replaces it. §2 lists every correction so the wrong
version cannot be re-derived.

---

## 1. Method

| Lane | Scope | Verdict |
|---|---|---|
| FR/DP audit | Are FRs minimal, complete, same-level? | 2 constraints misfiled, 4 FRs bundle needs, 5 FRs missing |
| Matrix evidence | Every off-diagonal cell, file:line | 11/11 proposed cells CONFIRMED; 6 couplings missed |
| Zigzag level 2 | Sub-matrices for the 3 coupled clusters | Cluster A COUPLED, B DECOUPLED, C COUPLED |
| Adversarial AD review | Attack the analysis itself | **BLOCK** — 5 overstatements |
| Information axiom | `I = −log₂P` per FR | OK with notes; 6 silent-wrong-number candidates |

Parent spot-checked 5 load-bearing citations. **4 confirmed, 1 refuted** (§2.6).

---

## 2. Corrections to the first pass

### 2.1 Density arithmetic was wrong
The first-pass matrix listed 18 X's, not 16. `18/49 = 36.7%`, not 33%. The analysis did not
sum its own matrix.

### 2.2 FR6 and FR7 are constraints, not FRs
**FR6** ("equivalent behavior on web/desktop/Android") has no output of its own — no result
fails "equivalence" independently of FR1..FR5. `IdbStore`/`FileStore`/`DesktopStore` are DP
*variants* for one persistence FR, not a distinct DP. Moved to **C1**.

**FR7** ("configure keys and switches") is read *inside* other FRs' implementations —
`src/agents.ts:420-422`, `src/committee.ts:147`, `src/pipeline.ts:322-327` — so it constrains
the solution space rather than delivering a function. Moved to **C2**.

**Consequence:** this removes the `FR1⟷FR6` and `FR5⟷FR6` "mutual coupling pairs" from the
first pass. They were FR↔constraint relationships, not FR↔FR couplings. Two of the three
headline pairs were artifacts of the misfiling.

### 2.3 DP4 was a sub-DP of DP3
`expertReportsBlock` (`src/agents.ts:222-225`) and `traderBrief` (`:203-205`) are module-private
functions in the *same file* as DP3, invoked by DP3 node bodies (`:486`, `:510`, `:537`).
There is no DP4 module. **DP4 folds into DP3.**

This is the correction that mattered most: with DP4 gone, **one DP serves FR5, FR6 and FR7**.
The first pass's claim of three clean coupled pairs became a single 6-FR coupling hub (§6).

### 2.4 A cell was missing: FR2 × DP7
`src/collector.ts:33-35` reads `store.getStock` / `store.getPerformanceReports` to compute
`gates`, and `:40` uses those to decide `skipDaily`. Acquisition therefore depends on
persistence. Called from `src/tdx/deviceCollect.ts:85`, `src/yahoo/deviceYahooCollect.ts:540`,
`app/lib/runner.ts:112`.

### 2.5 The `expertReportsBlock` "latent bug" was wrong
First pass claimed the 4th expert key never reaches the traders. **False.** `infoSection`
(`src/agents.ts:193-199`) reads `state['information_analysis']` and is appended inside
`traderBrief` (`:203-205`), used by both traders (`:486`, `:510`) and the manager (`:535-537`).
Test-locked by `test/agents-prompt-golden.test.ts:79-80`, `:101`.

Correct statement: *prompt construction enumerates expert state keys at two hardcoded sites
(`expertReportsBlock` for 3, `infoSection` for the 4th). Current behaviour is correct. The
cost is extensibility: a 5th expert needs manual wiring in both places, with no compile-time
or test guard.* The hardcoding is deliberate byte-parity with the Python prompt
(`src/agents.ts:220-221`), not accidental duplication.

### 2.6 A lane recommendation was refuted on spot-check
The level-2 lane recommended "single-source the market predicate (`isYahooMarket` ↔
`yahooMarketOfTicker`, today two copies)". **Not two copies.** `app/lib/proxies.cjs:477-482`
is a try/catch adapter that *calls* `yahooMarketOfTicker`; the comment records the E9
de-duplication. Already single-sourced. Recommendation dropped.

### 2.7 "Data fetch never retries" is too strong
`src/yahoo/yahooClient.ts:19` states `**不重试**` for network/timeout/HTTP-non-2xx errors, but
`:22-24` documents one crumb-401 retry. Precise form: *no retry on transient transport failure;
one retry on auth-crumb expiry.*

---

## 3. The corrected requirement set

### Functional requirements (9)

| ID | FR | Evidence it is delivered |
|---|---|---|
| FR1 | Resolve raw input to a canonical `(ticker, market)` pair | `src/market.ts:57,72,81`, `app/lib/startGuards.ts` |
| FR2 | Fetch a vendor payload for market M | `src/tdx/quoteClient.ts`, `src/yahoo/yahooClient.ts`, `src/webCollect.ts:83` |
| FR3 | Derive quantitative series from the payload | `src/indicators.ts:221`, `src/overview.ts:106`, `src/reports.ts:87`, `src/adjust.ts` |
| FR4 | Assemble complete analysis context without loss or fabrication | `src/pipeline.ts:261-330` |
| FR5 | Produce independent per-discipline analyses | `src/committee.ts:51,71`, `src/agents.ts:135` |
| FR6 | Ground theses in retrieved external evidence | `src/toolLoop.ts`, `src/webSearch.ts:254`, `src/mcp.ts:249`, `src/billionsTools.ts:113` |
| FR7 | Reconcile opposing theses into one decision | `src/committee.ts:97-110`, `src/agents.ts:527` |
| FR8 | Persist market data and analysis runs; reuse when still valid | `src/store.ts:62`, `app/lib/runArchive.ts:27`, `src/gates.ts:120` |
| FR9 | Present results (reports, charts, price levels, per-role progress) | `src/chartLayout.ts:23`, `src/levels.ts:219`, `src/events.ts:103` |

### Constraints

| ID | Constraint | Why it is a constraint |
|---|---|---|
| **C1** | One behaviour spec across web / Electron / Android; no per-host business logic | No FR output of its own; it bounds *how* FR1..FR9 may be realized. Honoured structurally: `src/` has zero platform deps, `app/` only injects (`app/lib/capabilities.ts:55-61`, `app/lib/collectorSelection.ts:20`). |
| **C2** | Runtime configurability + credential locality (no secret in bundle) | Switches are predicates read inside FR2/FR4/FR5 implementations (`src/agents.ts:420`, `src/committee.ts:147`, `src/pipeline.ts:322-327`). |
| **C3** | Latency / cancellation / timeout bounds | `app/lib/runWatchdog.ts:12` (300 s), `src/events.ts:99-107` (`AbortSignal.any`) |

### Design parameters (9)

| ID | DP | Module |
|---|---|---|
| DP1 | Market model | `src/market.ts`, `app/lib/startGuards.ts` |
| DP2 | Collector implementations + transport | `src/tdx/*`, `src/yahoo/*`, `src/webCollect.ts`, `app/lib/proxies.cjs` |
| DP3 | Derivation functions | `src/indicators.ts`, `overview.ts`, `reports.ts`, `f10.ts`, `adjust.ts` |
| DP4 | Context assembly | `src/pipeline.ts`, `src/prompt.ts` |
| DP5 | Agent graph | `src/agents.ts`, `src/committee.ts` |
| DP6 | Tool layer | `src/toolLoop.ts`, `webSearch.ts`, `mcp.ts`, `billionsTools.ts` |
| DP7 | Persistence | `src/store*.ts`, `app/lib/runArchive.ts`, `app/lib/desktopBridge.ts` |
| DP8 | Freshness gates | `src/gates.ts`, `src/collector.ts:29-50` |
| DP9 | Presentation | `app/screens/*`, `app/components/*`, `src/chartLayout.ts`, `src/levels.ts`, `src/events.ts` |

**FR/DP parity: 9/9.** Square.

---

## 4. The corrected design matrix

`{FR} = [A]{DP}`, X = DP_j affects FR_i.

|  | DP1 | DP2 | DP3 | DP4 | DP5 | DP6 | DP7 | DP8 | DP9 |
|---|---|---|---|---|---|---|---|---|---|
| **FR1** resolve | **X** | | | | | | | | |
| **FR2** fetch | | **X** | | | | | X | X | |
| **FR3** derive | | X | **X** | | | | | | |
| **FR4** context | | X | X | **X** | X | | X | | |
| **FR5** analyses | | | | X | **X** | X | | | |
| **FR6** evidence | | | | | X | **X** | | | |
| **FR7** reconcile | | | | | X | X | **X** | | |
| **FR8** persist | | | | | X | | X | X | |
| **FR9** present | | | | | X | | X | | **X** |

**Density: 25/81 = 30.9%.** 9 on the diagonal, 16 off-diagonal.

**Direction split:** 5 entries above the diagonal (`FR2×DP7`, `FR2×DP8`, `FR4×DP5`, `FR4×DP7`,
`FR5×DP6`), 11 below. Both sides populated, so the design is coupled as displayed.

> **Terminology, because it is easy to invert:** both lower- and upper-triangular matrices are
> **decoupled** and both satisfy Axiom 1. The direction only fixes the adjustment order — lower
> means adjust `DP1→DP9`, upper means `DP9→DP1`. Only a matrix with entries on *both* sides is
> **coupled**. Reversing row *and* column order maps one triangle onto the other, so the
> non-existence proof in §5.1 covers both directions.

Cell evidence (off-diagonal only):

- `FR2×DP7` — `src/collector.ts:33-40` (skip gate reads store)
- `FR2×DP8` — `src/collector.ts:35` → `src/gates.ts:120`, called at `deviceCollect.ts:85`, `runner.ts:112`
- `FR3×DP2` — `app/lib/analysisController.ts:539-548` (payload shape bounds derivable series)
- `FR4×DP2` — `src/pipeline.ts:286,292,316` reads collector-written meta slots (`src/metaKeys.ts`)
- `FR4×DP3` — `src/pipeline.ts:305` (indicators), `:309-317` (financials)
- `FR4×DP5` — `src/agents.ts:325` `BillionsInformationAnalyst` prefetches context inside the agent
- `FR4×DP7` — `src/pipeline.ts:264-269` store reads
- `FR5×DP4` — `src/agents.ts:245-247` `stockInfo()` reads `state['stock_information']`
- `FR5×DP6` — `src/committee.ts:147` tool list per role
- `FR6×DP5` — `src/agents.ts:479` tools injected into trader nodes
- `FR7×DP5` — `src/committee.ts:97-111` `buildEdges` enforces expert→trader→revise→manager
- `FR7×DP6` — `src/agents.ts:531-534` manager reads `bullish_opinions.at(-1)`
- `FR8×DP5` — `app/lib/historyController.ts:322-334` persisted artifact keyed by `ROLES[].stateKey`
- `FR9×DP5` — `src/events.ts:139-155` nodeName→roleKey map
- `FR9×DP7` — `app/lib/runArchive.ts:27` archive → history UI

---

## 5. Classification

### 5.1 Not even decoupled — the design is coupled

A decoupled design permits a DP ordering making the matrix lower-triangular (adjust DPs in
sequence, one pass, no rework). **No such ordering exists here.**

Proof by contradiction. FR4 requires columns `{DP2,DP3,DP4,DP5,DP7}` — five DPs — so FR4 must
occupy position ≥5. FR1 requires only `{DP1}`, so FR1 occupies position 1 with `DP1` at column 1.
FR3 requires `{DP2,DP3}` — two columns — so FR3 needs position ≥3, forcing positions 2–3 to be
`DP2`,`DP3`. The row at position 2 may then use only `{DP1,DP2}`. The only row whose column set
fits is FR1 itself, already placed. No valid ordering exists. ∎

The first pass called this "decoupled on implementation". It is not decoupled at all.

### 5.2 The coupling hub is the agent graph

DP5 (`src/agents.ts` + `src/committee.ts`) touches **6 of 9 FRs**: FR4, FR5, FR6, FR7, FR8, FR9.
No other DP exceeds 5 (DP7 touches FR2, FR4, FR7, FR8, FR9).

The blockers to any triangular form are exactly the **stage-spanning** DPs: DP5 serves FR4
(context assembly, upstream) *and* FR5–FR9 (analysis through presentation, downstream); DP7
serves FR2 (fetch), FR4 (context) and FR7–FR9 (output) — three stages. No row/column ordering
can place a DP on one side of every FR it touches, so no triangle exists in either direction.

This is the single dominant structural fact, and the first pass missed it by splitting DP4 out
of DP3. The agent graph is not one design parameter among nine — it is the spine that FR4 through
FR9 all hang from.

### 5.3 What *is* decoupled

- **FR1 ← DP1** alone. Single cell. Clean.
- **FR8 ← DP7** is the closest thing to a working decoupling mechanism: one `StoreLike`
  interface, five implementations. It works because the interface is narrow.
- **FR3 ← DP3** with one leak (`FR3×DP2`).

---

## 6. Level-2 decomposition (zigzag)

### Cluster A — acquisition × platform: **COUPLED**

Sub-FRs of FR2: A1 routing · A2 payload fetch · A3 freshness skip · A4 payload→store.
Sub-FRs of C1: P1 contract · P2 dispatch · P3 module boundary · P4 endpoint/gate · P5 store wiring.

|  | P1 | P2 | P3 | P4 | P5 |
|---|---|---|---|---|---|
| **A1** | `MarketCollector` `collector.ts:20` | `selectCollector` `collectorSelection.ts:21` | — | `isYahooMarket` `proxies.cjs:477` | — |
| **A2** | `collectAll` `quoteClient.ts:159` | — | `deviceBridge` `:8-10` | `doCollect` `proxies.cjs:378` vs `makeClient` `deviceCollect.ts:74` | `setDeviceStore` `:27` |
| **A3** | `resolveSkipGates` `collector.ts:35` | — | `deviceCollect.ts:85` omits `market`; `runner.ts:116` passes it | `proxies.cjs:384,393` query params | — |
| **A4** | `applyCollectedToStore` `webCollect.ts:65` **vs** `applyYahooCollectedToStore` | — | — | — | `setYahooStore` `runner.ts:60` |

**Defect:** A4 owns **two DPs** — the only row that cannot be decoupled by tuning.
**Fix:** collapse the two apply functions into one.

### Cluster B — context acquisition: **DECOUPLED**

Sub-FRs of FR4 (in `pipeline.ts:261`): B1 store reads · B2 meta parses · B3 intel injection · B4 degradation text.
Sub-FRs of FR5 (in `agents.ts:325`): Q1 prefetch · Q2 web fallback · Q3 degradation · Q4 abort · Q5 framing.

Only B3×Q1/Q2 and B4×Q1/Q2 are populated. Class: **DECOUPLED** — adjustable in order, no rework.

**Three defects, none structural:**
1. Same module, divergent semantics — `billionsEnabled('FINDB')` gates the pipeline port
   (`app/lib/runner.ts:190`) while `billionsEnabled('SEARCH'|'TWITTER')` gates the node
   (`src/agents.ts:423-424`).
2. Three literals for one failure class (`src/pipeline.ts:340`, `src/agents.ts:355`, `:463`).
3. Pipeline injectors are **sync closures** (`src/pipeline.ts:323-327`) and cannot see
   `deps.signal`; the analyst honours it (`src/agents.ts:419`).

### Cluster C — persistence × platform: **COUPLED**

|  | `IdbStore` | `FileStore` | `DesktopStore` | `Store` (sqlite) | `InMemory` |
|---|---|---|---|---|---|
| **C1** durable write | `:318` | `:336` | `:161` | `:170` | `:27` |
| **C2** cold read-back | `:147` | `:203` | `:94` | — | — |
| **C3** write ordering | `:210` | `:117` | `:76` | — | — |
| **C4** failure surfacing | write `:205` / read **absent** | write `:250` / read `:257` | write `:82` / read **absent** | **absent** | **absent** |
| **C5** readiness | `:116` | `:134` | `:94` | **absent** | **absent** |

**Defect:** C4/C5 are `—` or absent for 3 of 5 backends. The optionality *is* the coupling.
`analysisController` must probe (`app/lib/analysisController.ts:690`, `:702`) instead of calling.
`ready()` is not on `StoreLike` at all (`src/store.ts:62-83`) — it lives on a local type
(`app/lib/runner.ts:34-36`) reached by cast (`:66`).

**Consequence, already shipped:** `app/lib/desktopBridge.ts:73-77` records it verbatim —
`DesktopStore` implemented neither member, "于是桌面端的保存失败永远不可见": mirror holds the
new bar, `lastDataUpdate` advances, the freshness gate skips re-collection, data is gone after
restart.

---

## 7. Information axiom

`I = −log₂P`, P = probability the design meets the FR within its design range.

| FR | P | I (bits) | What sets P |
|---|---|---|---|
| FR1 resolve | 0.95–0.99 | 0.01–0.07 | Closed lookup, no I/O (`src/market.ts:57-81`) |
| FR2 fetch | 0.5–0.8 | 0.3–1.0 | No retry on transport failure (`yahooClient.ts:19`); 45 s proxy ceiling; 40 s per request; `quoteSummary` failure degrades to empty |
| FR3 derive | 0.85–0.95 | 0.07–0.23 | NaN→`N/A`, never a fabricated 0 (`pipeline.ts:19-22`); **but** adjclose fallback returns unadjusted (§8.1) |
| FR4 context | 0.85–0.95 | 0.07–0.23 | Deterministic assembly, golden-tested; stale overview slots spread as current (§8.2) |
| FR5 analyses | 0.75–0.9 | 0.15–0.4 | 3 attempts + backoff (`retry.ts:19-21`); 15 tool rounds (`toolLoop.ts:14`); empty→placeholder + `'degraded'` status, visible not silent |
| FR6 evidence | 0.6–0.8 | 0.32–0.74 | Per-run call caps; `EXHAUSTED_NO_ANSWER_TEXT` (`toolLoop.ts:48`) |
| FR7 reconcile | 0.6–0.85 | 0.23–0.74 | Single LLM call, no schema, no vote; placeholder text fed downstream as analysis (§8.5) |
| FR8 persist | 0.8–0.95 | 0.07–0.3 | Freshness gates; **no holiday calendar** — "today" is a weekend-only proxy (`gates.ts:13-25`) |
| FR9 present | 0.9–0.97 | 0.04–0.15 | Static render, e2e-covered |

**C1 (platform equivalence) carries I ≈ 1.3–2.7 bits** — roughly 4× every FR combined. Three
independent transport paths, and the web and Android e2e assertion sets are separate files that
have already diverged (`tools/web-e2e-hk.mjs:171-295` vs `tools/android-e2e-hk.mjs:260-283`).
Under Axiom 2, **C1 is where design effort belongs**, not FR7 or FR1.

**The design already instruments this.** `src/agents.ts:185-188` pushes status `'degraded'` when
`closingFallback !== null` or the report is empty — that flag is a live per-node measurement of
`−log₂P`. Keep it. It is the most valuable diagnostic in the codebase.

---

## 8. Silent-wrong-number register

Ordered by damage. These are cases where design range and system range fail to overlap, so
`I → ∞` rather than merely being high.

1. **adjclose degraded → whole series unadjusted.** `src/adjust.ts:134-137` (all-null),
   `:161-164` (invalid last factor), and the `k === 1` passthrough each return the **raw**
   series with only a `warn`. After a 4:1/10:1 split every window spanning the split yields a
   fabricated `Change Percent`. This is the same silent-wrong-number state the HK/US parity
   work closed on the happy path — still reachable from a degraded Yahoo response.
2. **Stale overview slots resurrected and spread as current.**
   `src/yahoo/applyYahooCollectedToStore.ts:63-78` keeps old finite values when the incoming one
   is invalid; `src/pipeline.ts:286` then spreads that slot over freshly computed values. A
   partially degraded collection publishes yesterday's `volume`/`turnover_rate` as today's.
3. **CN qfq event degraded to factor 1.0.** Bad denominator leaves that corporate action
   unadjusted for the whole pre-event prefix; log-only (`src/adjust.ts:59-70`).
4. **Approximated turnover presented as real 成交额.** `amount = volume × latest price` when the
   EastMoney fill is missing — documented 0.6–3% error, no marker in the prompt
   (`src/yahoo/composeYahooOverview.ts:107-111`).
5. **Placeholder conclusion treated as analyst output.** `NO_CONCLUSION_TEXT` /
   `EXHAUSTED_NO_ANSWER_TEXT` are written into state and re-injected verbatim into
   bull/bear/manager prompts (`src/agents.ts:186-188`, `:222-223`); the decision is then formed
   over a discipline that produced nothing.
6. **Demo bars for the real ticker.** `app/lib/runner.ts:71-81` writes demo bars for `600036`
   with `lastDataUpdate = demo last bar`; a date collision would let `dailyFresh` skip real
   collection. No marker distinguishes demo rows. Not currently firing.

**Clean by inspection:** no `?? 0` / `|| 0` fallbacks anywhere in `src/` (only on `.length` at
`src/toolLoop.ts:154,160`). Arrested arithmetic goes to `NaN`/`N/A`, not 0. Volume units are
market-switched explicitly rather than assumed.

---

## 9. Ranked actions

### 1. Promote persistence diagnostics to required members — ~2 h
Make `ready()`, `flush()`, `getLastPersistError()`, `getLastLoadError()` **required** on
`StoreLike` (`src/store.ts:62-83`); implement all five backends (sync ones return trivially);
remove the probes at `app/lib/analysisController.ts:690,696,702-706`.
*Effect:* cluster C table becomes rectangular; a new backend fails typecheck instead of failing
silently. Closes a defect class that already shipped once (`desktopBridge.ts:73-77`).

### 2. Collapse the two apply functions — ~1 day
`applyCollectedToStore` (`src/webCollect.ts:65`) + `applyYahooCollectedToStore` → one DP.
*Effect:* cluster A loses its only two-DP row. A4 is the one cell that cannot be decoupled by
reordering, so it must be merged, not tuned.

### 3. Make adjclose degradation loud — ~1 h
`src/adjust.ts:134-137`, `:161-164`. Return a typed "unadjusted" marker the pipeline renders as
`N/A` for any window spanning a corporate action, instead of a warn-and-proceed.
*Effect:* removes the highest-damage `I → ∞` branch in the system. Smallest change with the
largest safety return.

### 4. Unify cluster B's three seams — ~half day
Single `billionsEnabled` semantics for pipeline vs node (`app/lib/runner.ts:190` vs
`src/agents.ts:423-424`); one degradation vocabulary (`src/pipeline.ts:340`,
`src/agents.ts:355,463`); thread `deps.signal` into the pipeline injectors
(`src/pipeline.ts:323-327`).
*Effect:* cluster B is already decoupled — this removes three drift surfaces, not a structural
defect.

### 5. Enumerate expert keys from `ROLES` — ~1 h
Replace the two hardcoded sites (`src/agents.ts:193-199`, `:222-225`) with one enumeration over
`reportRoles()` filtered to `kind === 'expert'`. **Not a bug fix** — current behaviour is correct
and test-locked. It is a decoupling move: DP5 currently touches 6 FRs partly because prompt
wiring is duplicated.
*Effect:* a 5th expert stops needing manual wiring at two sites.

### Not recommended
Single-sourcing the market predicate. Already done (`app/lib/proxies.cjs:477` delegates to
`yahooMarketOfTicker`; E9). See §2.6.

---

## 10. What remains unproven

1. **No in-repo FR numbering exists.** `grep -rln "FR1\|Suh\|zigzag" --include=*.md .` returns
   nothing. Every FR in this document is derived, not quoted. The decomposition is
   reproducible from code; the labels are not authoritative.
2. **UI equivalence under C1 is under-sampled.** Lanes read `app/lib` and `app/screens` but not
   the full TSX component tree. FR9's platform-equivalence cells are the weakest in the matrix.
3. **"Until 2026-11-21" provenance is from the doc, not git history.** `docs/hk-us-cn-parity-gaps.md:17,44-52`
   is the only record; the code proves the fix is *present*, not when it landed.
4. **No unproven coupling was found by accident.** Cells marked `—` were checked; DP4/DP5 and
   DP2/DP3 were confirmed *not* to write store or mutate switches, so `FR1×DP4`, `FR2×DP3` as a
   write, `C2×DP4` and `FR6×DP4` are genuinely absent.

---

## 11. One-paragraph summary

The system is a **coupled design** (25/81, no triangular ordering in either direction) whose spine is the agent
graph — DP5 alone touches 6 of 9 FRs. Its decoupling mechanisms that *do* work are narrow
interfaces (`StoreLike` for data, `MarketCollector` for transport, `Role` for graph topology);
its failure mode is that the narrow interfaces stop short of the observable contract, so
capability differences leak as optional members and silent divergence. The two highest-value
moves are not architectural: make persistence diagnostics required (§9.1, 2 h) and make
unadjusted-price degradation loud (§9.3, 1 h). Both remove `I → ∞` branches that have already
shipped bugs.
