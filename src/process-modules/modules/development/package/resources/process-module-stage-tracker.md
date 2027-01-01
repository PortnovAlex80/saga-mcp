# Development Task-Graph Planner Tracker

> External checkpoint for one managed planning execution. The planner proposes;
> it never creates tracker tasks or dependencies itself.

## Machine binding

- process_module_ref: `solution-development@1.7.0`
- process_run_id: `{PROCESS_RUN_ID}`
- node_id: `{NODE_ID}`
- work_intent_id: `{WORK_INTENT_ID}`
- project_id: `{PROJECT_ID}`
- epic_id: `{EPIC_ID}`
- task_id: `{TASK_ID}`
- execution_id: `{EXECUTION_ID}`
- input_snapshot_hash: `{INPUT_SNAPSHOT_HASH}`
- output_schema: `factory.development-task-graph-proposal.v1`

## Program counter

- current_step: `1`
- attempt: `1`
- checkpoint_status: `ready`

## Steps

- [ ] 1. Read this tracker and the assigned task with `task_get`.
- [ ] 2. Verify the machine binding against immutable task metadata.
- [ ] 3. Read the bound DevelopmentCase, scenario map and exact workspace paths.
- [ ] 4. Assign objectives, scenario steps, ACs, connections and file scopes to implementation work.
- [ ] 5. Propose one required verification item per accepted AC with non-empty `objective`, explicit `scenarioStepKeys` for all and only that AC's steps, and `checkPlan`.
- [ ] 6. Match integration targets exactly to the bound repositories and bases.
- [ ] 7. Check unique keys, closed dependencies and an acyclic graph.
- [ ] 8. Fill and validate the submission call template.
- [ ] 9. Call `product_submit` exactly once.
- [ ] 10. Record its submission ref/hash, then call `worker_done` and exit.

## Submission checkpoint

- submission_ref: `{SUBMISSION_REF}`
- submission_hash: `{SUBMISSION_HASH}`
- submission_state: `{SUBMISSION_STATE}`

If payload submission is rejected, correct the reported fields and retry in the
same execution. A gate rejection starts a fresh fenced execution. Never invent
ids or widen tool authority.

Rework rules (CGAD P18 — a rework worker arrives at the workplace and must see the feedback):

- If `recovery-feedback.json` exists in this execution directory, READ IT FIRST — it carries the gate's findings about what to fix.
- If `review-feedback.json` exists, READ IT FIRST — it carries the reviewer's findings (changes_requested) about what to fix.
- Never rework blind.
- Before freeze, revise the proposal with targeted additions, changes or removals
  required by findings; recheck complete coverage and graph invariants. Do not
  directly alter published task cards.
