# Draft review incident repair

The author completes a Workplace revision and seals an author CandidateSet.
The final gate receives that author subject and a separate reviewer set. The
previous hook scanned only accepted, clean artifact rows and could fall through
to an older acceptance head. The acceptance effect runs only after the final
gate, so a first draft could never satisfy that read. The old tests supplied
accepted maps or injected keys and did not exercise the production draft path.

The review reader now checks the exact Workplace, author set, sealed revision,
bundle membership and sealed payload, then checks the ledger hash and actual
file bytes. It follows the unique connected map lineage. Map desks cannot fall
back to a different subject. Architecture resolves the accepted acceptance head,
including the authorized parent prefix on revision. Strict downstream reads
require the selected successor to be accepted and clean. Only the existing
acceptance effect changes artifact status.

The new Formalization-only availability provider and check entry park unavailable authority with the Workplace and
subject in its diagnostic. The existing gate reducer returns human_required
without dispatching a repair. Missing decisions still target the reviewer and
valid negative reviews retain author routing. GateRun replay returns the stored
decision for identical inputs; a resumed inspection needs a new Workplace
revision. Existing repair accounting counts rejected sets relative to the
recovery epoch, so an external recovery can reset the budget. Older pinned
plans lack the new availability entry and retain their original routing.
Transient unavailable authority can be retried after restoration and explicit
resume; there is no new automatic transient retry mechanism.

## Independent review and follow-up

The first workshop-only implementation lacked a declaration in
FORMALIZATION_CHECK_REFS. Startup refused the undeclared provider in all
15 lifecycle cases attempted. Registering it in the workshop's existing
declaration list fixed startup without changing the generic engine.

Final review added a guard against an inherited map being presented as the
desk's own successor. The reader uses final acceptances for the current run
and its declared revision parent. A previously accepted subject on the same
desk remains eligible for repeat inspection. The availability diagnostic
includes the failure reason.

The executor test drives four additional reconciliations after the pause.
No additional task is activated. Restoring the missing input alone does not
release the pause. Explicit reviewer requeue completes against the original
author candidate without a second author activation. This checks the desk
executor, not live worker scheduling or the operator interface.

The final isolated verification directory was
`C:\Users\User\AppData\Local\Temp\saga-sol-review-svmcospx`.
The pre-fix draft fixture returned zero maps. The new tests exercise real SQLite
CandidateSets, sealed material, file hashes, gate plans, gate persistence and
the acceptance effect with synthetic software and market examples. The effect
test supplies an assertion stub for persisted acceptance authority. A revision
cell uses its actual production ID. These are focused gate tests, not a complete
live-order verification.

From the isolated directory, run `node_modules\.bin\tsc.cmd`, followed by
`node --test --test-concurrency=1` with the following files.

- tests/modules/formalization/draft-review-authority.test.mjs
- tests/modules/formalization/outcome-map-freeze-settlement.test.mjs
- tests/modules/formalization/formalization-revision.test.mjs
- tests/process-modules/outcome-map-contract.test.mjs
- tests/process-modules/formalization-outcome-composition.test.mjs
- tests/process-modules/review-verdict-outcome-decisions.test.mjs
- tests/factory-contract/gate-repair-target.test.mjs
- tests/process-modules/process-module-validation.test.mjs
- tests/process-modules/production-cell-node-executor.test.mjs

Result 131 passed, zero skipped or failed. No live orders, processes or database
were changed. Before deployment, review package and check-plan digests against
the pinned installation. Existing processes do not automatically load these
changes. Preserve the original run and inspect its exact subject and gate
receipt. Use the supported resume or continuation procedure only after the
operator verifies the installed pinned package and resolves any unavailable
material. Do not manually accept artifacts or recreate projects.

The isolated build includes tracked tracker-view, skills and tools files. No generic engine code was changed.

## Final lifecycle verification

The lead independently ran the following on the same final sources.

```powershell
node --test --test-concurrency=2 tests/factory-e2e/*.test.mjs tests/architecture/package-version-pinning.test.mjs tests/architecture/workshop-manifest-parity.test.mjs
```

All 47 passed with zero skips, including 36 lifecycle cases using scripted
workers and 11 package and registration checks. Together with the focused
suite this gives 178 passing tests. This does not establish that an existing
live order has loaded the new plans or been recovered.
