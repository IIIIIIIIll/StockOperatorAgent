# Axiomatic design remediation — execution plan

## Preconditions

- [ ] `docs/axiomatic-design-2026-11-26.md` present on the branch
- [ ] `npm test && npm run typecheck` green on base

## Per-child cycle (repeat 5×)

1. `python3 ./.trellis/scripts/task.py start <child>` — status → `in_progress`
2. Dispatch `worker`. Prompt **must** start with
   `Active task: .trellis/tasks/<child-dir>`
3. Dispatch `reviewer` (fresh context) on the diff, against the child `prd.md`
4. Address findings; re-run the check if the diff changed materially
5. `npm test && npm run typecheck`
6. Phase 3.3 — spec update if a documented contract changed
7. Phase 3.4 — commit. One commit; message references the child directory
8. `python3 ./.trellis/scripts/task.py archive <child>`

## Order

Serialized on file conflicts (see `design.md`). Do not parallelize.

| Seq | Child | Gate beyond unit tests |
| --- | --- | --- |
| 1 | `adjclose-loud-degradation` | `test/hk-us-parity.test.ts` + new all-null-adjclose case |
| 2 | `expert-keys-from-roles` | `test/agents-prompt-golden.test.ts` byte-identical |
| 3 | `storelike-required-diagnostics` | `tsc` + `test/store-file.test.ts`, `test/desktopBridge.test.ts` |
| 4 | `cluster-b-seams` | `test/agents.test.ts`, pipeline tests |
| 5 | `collapse-apply-functions` | `npm run e2e:web` + `e2e:web:hk` + `e2e:android` |

## Validation commands

```bash
npm test && npm run typecheck
npx vitest run test/hk-us-parity.test.ts test/gates.test.ts test/prompt.test.ts
npm run e2e:web && npm run e2e:web:hk
```

## Rollback points

- After each child's commit — revert that commit only.
- Child 5 carries all e2e exposure. Do not stack it with any other uncommitted change.

## Final integration review

- [ ] Each child's claimed register/cell effect verified against doc §6 / §8
- [ ] `git log` shows five child commits and no unrelated changes
- [ ] Parent `notes` records which register items remain open
- [ ] `task.py archive 11-26-axiomatic-design-remediation`
