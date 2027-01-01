# Development planning checklist

Before `product_submit`:

- Frozen AC and repository ids, branches and base commits are unchanged.
- `acceptanceCriterionIds` contains the exact integer atomic criterion ids from the
  machine-filled call; never substitute criterion hashes or document artifact ids.
- On a resubmit, every verification item's ids were RESTORED VERBATIM from the
  machine-prefilled call file — no hand-retyped, substituted, or foreign-project
  ids (brief/PRD artifact ids are not criterion ids).
- Every module declared in the accepted SRS decomposition remains covered.
- Feedback may require targeted additions, changes or removals of proposed
  items before freeze; recheck full coverage and graph invariants afterwards.
  Never directly change published task cards.
- Implementation work expresses coherent product increments, not AC cardinality.
- Shared foundations precede dependent work through `dependsOnKeys`.
- Every implementation item has one repository and non-empty AC coverage.
- Every implementation item has conservative non-empty `changeScopes`.
- Every implementation item has an `objective` and `scenarioStepKeys`.
  Every scenario step has exactly one required owner with intersecting AC
  coverage and authorized files. Supporting items may use `[]`.
- Cross-module connections have explicit owners and file scopes.
- When the accepted outcome map is bound: every critical handoff has exactly
  one required `suppliesHandoffKeys` supplier; every accepted outcome has
  exactly one required `assemblesOutcomeKeys` assembly owner whose
  `changeScopes` cover the whole-result entry and who depends on every
  supplier of its handoffs.
- Every repository assigns all `policy.requiredChangeScopes` to implementation work.
- Same-repository scope overlaps are ordered by a dependency path.
- After every repair, recompute every pairwise same-repository scope overlap;
  do not stop after fixing only the overlaps named in an earlier candidate.
- Parallel items are independent from the same frozen base.
- All dependencies are closed, acyclic and implementation-to-implementation.
- Required implementation work covers every implementation-required AC.
- Exactly one required verification item covers each accepted AC.
- The prefilled `verification.outcome` items (one per accepted outcome) were
  kept verbatim, with their `outcomeKey` and structured `checkPlan` untouched.
- Verification items have one AC, one frozen repository and empty `changeScopes`.
- Every verification item has a `checkPlan` for the observable path, conditions
  and expected outcome on the integrated candidate.
- Every verification item has a non-empty `objective` and explicit
  `scenarioStepKeys` containing all steps linked to its AC and no unrelated steps.
- Integration targets match frozen repositories exactly.
- Required implementation keys form an exact one-target partition.
- Product schema is exactly `factory.development-task-graph-proposal.v1`.
- No placeholder remains; JSON parses; content schemaVersion is exact.
- No task, Git, CI or repository mutation was attempted.
- `product_submit` precedes the single `worker_done` call.
- If `product_submit` rejects the payload, correct the reported field paths and retry
  `product_submit` in the same execution. Call `worker_done` only after acceptance.
