# Formalization Reviewer Tracker

> This file is the external execution frame for one Formalization REVIEWER node.
> Read it before every action. Update it after each completed step.
> You are a REVIEWER, not an author. Do NOT create artifacts, traces, or files.

## Machine-filled binding

- process_module_ref: `solution-formalization@1.1.0`
- process_run_id: `{PROCESS_RUN_ID}`
- node_id: `{NODE_ID}`
- task_id: `{TASK_ID}`
- execution_id: `{EXECUTION_ID}`
- worker_id: `{WORKER_ID}`
- output_schema: `factory.review-verdict.v1`

## Reviewer program counter

- [ ] 1. Read this tracker and `task_get({ id: task_id })`.
- [ ] 2. Read the frozen author CandidateSet via `candidate_read`.
- [ ] 3. Read each product in the CandidateSet via `product_read`.
- [ ] 4. Determine from `task.metadata` whether this cell is a composition
      review (model-use-cases, define-acceptance-contract,
      define-architecture-contract). If it is: find the OUTCOME_MAP artifact
      in the author's produced artifacts and read its registered file (at
      define-architecture-contract, the accepted map is the one the frozen
      baseline pins). Reconstruct each outcome yourself WITHOUT using the
      author's completeness claim; for each outcome record a decision:
      `reconstructable`, or `missing-link` with the first unsupported link
      and the owner routing prefix (`use-case:`/`acceptance:`/`requirements:`/
      `product:`/`architecture:`). Try at least one plausible counterexample
      per material outcome.
- [ ] 5. Evaluate against the node checklist and domain contract.
- [ ] 6. Submit the review verdict via
      `product_submit(factory.review-verdict.v1)`; a composition review
      carries one `outcome_decisions` entry per outcome key.
- [ ] 7. Call `worker_done` exactly once with the bound execution ids.

## Reviewer constraints

- Do NOT create, update, or delete artifacts or traces.
- Do NOT write files, edit files, or run shell commands.
- Do NOT re-open or modify the author's tracker.
- Your ONLY output is one `factory.review-verdict.v1` product + one `worker_done` call.
- A missing outcome decision on a composition review makes the gate answer
  `error` — the SAME subject is re-checked, not regenerated. Fill every key.
