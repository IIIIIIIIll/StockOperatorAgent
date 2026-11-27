# expert keys from ROLES — execution plan

## Steps

1. Read `test/agents-prompt-golden.test.ts` first — it defines the exact target bytes
2. `src/agents.ts` — extract one helper that walks `reportRoles()` filtered to
   `kind === 'expert'` and yields `(stateKey, tabTitle, omitIfEmpty)`
3. Rewrite `expertReportsBlock` (`:222-225`) on top of it with `omitIfEmpty: false`
4. Rewrite `infoSection` (`:193-199`) on top of it with `omitIfEmpty: true`
5. Resolve the import direction (see below) before adding any import

## Watch out

Step 5 is the real risk. `committee.ts` imports the agent classes from `agents.ts`. Importing
`reportRoles` back creates a cycle. Check the existing direction first; prefer passing the role
list through `CompleteOptions` or a constructor argument over a new import.

## Validation

```bash
npx vitest run test/agents-prompt-golden.test.ts
npm test && npm run typecheck
```

## Review gate

The reviewer diffs the **emitted prompt strings**, not just the test result. A green test
alongside a changed test file is a failure, not a pass.

## Rollback

Single commit.
