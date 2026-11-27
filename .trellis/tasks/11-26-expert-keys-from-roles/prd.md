# Enumerate expert prompt keys from ROLES instead of two hardcoded sites

## Goal

`src/agents.ts` builds trader/manager queries from expert state keys at two hardcoded sites:
`expertReportsBlock` (`:222-225`, three keys, unconditional) and `infoSection` (`:193-199`, one
key, conditional). `src/committee.ts:71-78` already declares all four experts as data in `ROLES`.

After this child both sites derive from `reportRoles()`, so a fifth expert needs no prompt
wiring.

Parent doc: `docs/axiomatic-design-2026-11-26.md` §9.5.

**This is not a bug fix.** Current behaviour is correct and test-locked
(`test/agents-prompt-golden.test.ts:79-80`, `:101`). It is a decoupling move — DP5 touches 6 of
9 FRs partly because prompt wiring is duplicated.

## Requirements

- **R1** Output bytes unchanged. Both functions must emit exactly what they emit today,
  including indentation and the `\n        \n` separators.
- **R2** The golden test is the gate and must not be edited.
- **R3** The two sites' differing semantics are preserved: `expertReportsBlock` emits every
  expert unconditionally; `infoSection` emits only when the key is non-empty.
- **R4** Emitted role order follows `ROLES` order — today fundamental → trend → technical →
  information.
- **R5** No new import cycle between `agents.ts` and `committee.ts`.

## Acceptance Criteria

- [x] `test/agents-prompt-golden.test.ts` passes with zero edits to the test file
- [x] One enumeration replaces both hardcoded key lists
- [x] `expertReportsBlock` and `infoSection` remain separate functions (different semantics)
      but share one role source
- [x] `npm test && npm run typecheck` green

## Out of scope

- Changing the prompt text. Byte-parity with the original Python prompt is deliberate
  (`src/agents.ts:220-221`).

## Execution notes

- **Import direction resolved with a new leaf module, not an injection.**
  `committee.ts` imports the role classes from `agents.ts`, so `agents.ts → committee.ts`
  would be a cycle. Instead the *data* half of the role registry moved to
  `src/roleSpecs.ts` — a zero-import leaf holding `RoleSpec`, `ROLE_SPECS`, and
  `promptRoleSpecs()`. `committee.ts` keeps what cannot live in a leaf: `enabled()`
  (reads `switches`, and module-level evaluation of switches is forbidden) and
  `factory` (constructs the classes). `ROLES` is now `ROLE_SPECS.map(...)` over two
  small lookup tables, so `ROLES` order, length and node names are unchanged.
- **Deriving from `reportRoles()` was rejected on purpose.** `reportRoles()` filters by
  `enabled()`, i.e. by runtime switch state. Prompt text is a static template; reading
  switches at prompt-build time would either freeze a switch snapshot at import or inject
  run state into a constant. The PRD's goal (“a fifth expert needs no prompt wiring”) is
  met by enumerating `ROLE_SPECS` instead.
- **New field:** `promptLabel` per expert (`基本面报告` / `趋势报告` / `技术指标分析报告` /
  `信息面分析报告`). The labels are not derivable from `tabTitle` (`基本面分析` → `基本面报告`
  is not a suffix rule), so they are data, not formatting.
- Byte parity: `expertReportsBlock` joins the unconditional segments with
  `'\n        \n        '`; `conditionalExpertSection` keeps its own leading
  `'\n        '` and trailing `'\n        '` because the two call sites (`traderBrief`, the
  manager's `\n${info}\n`) depend on them. Golden test file untouched; `git diff` on it
  is empty.
- `test/role-specs.test.ts` added: two tables stay in lockstep, `stateKey` and prompt
  labels unique, prompt order equal to `ROLE_SPECS` order. This guards the split — a spec
  without a factory would otherwise surface as an `undefined` factory at run time.
