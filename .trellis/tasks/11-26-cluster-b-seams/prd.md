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

- [ ] (1) resolved — either unified, or both sites carry a comment naming why they differ
- [ ] (2) one module-level constant per failure class; no duplicated literal
- [ ] (3) aborting mid-run cancels the injected intel fetch, proven by a test
- [ ] `npm test && npm run typecheck` green

## Out of scope

Moving `BillionsInformationAnalyst`'s prefetch out of the agent. That is the `FR4 × DP5` blocker
and the reason the matrix is not triangular — deferred at parent level (est. 2–3 days).
