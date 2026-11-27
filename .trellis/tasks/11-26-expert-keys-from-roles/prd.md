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

- [ ] `test/agents-prompt-golden.test.ts` passes with zero edits to the test file
- [ ] One enumeration replaces both hardcoded key lists
- [ ] `expertReportsBlock` and `infoSection` remain separate functions (different semantics)
      but share one role source
- [ ] `npm test && npm run typecheck` green

## Out of scope

- Changing the prompt text. Byte-parity with the original Python prompt is deliberate
  (`src/agents.ts:220-221`).
