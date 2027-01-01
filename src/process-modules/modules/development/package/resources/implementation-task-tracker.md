# Development Implementation Worker Tracker

> External checkpoint for one claimed implementation task. The worker does NOT
> self-hire: it was assigned this task through the shared `worker_next` queue
> (infrastructure), after the `resolve-task-graph` kernel materialized it onto
> the kanban from the validated task graph.

## Machine binding

- process_module_ref: `{PROCESS_MODULE_REF}`
- execution_profile: `{PROFILE_ID}`
- project_id: `{PROJECT_ID}`
- epic_id: `{EPIC_ID}`
- task_id: `{TASK_ID}`
- execution_id: `{EXECUTION_ID}`
- project_repository_id: `{PROJECT_REPOSITORY_ID}`
- integration_branch: `{INTEGRATION_BRANCH}`
- work_item_key: `{WORK_ITEM_KEY}`

## Program counter

- current_step: `1`
- attempt: `1`
- checkpoint_status: `ready`

## Steps

- [ ] 1. Read this tracker and the assigned task with `task_get`.
- [ ] 2. Verify the machine binding and execution mode against immutable task metadata.
- [ ] 3. Read the frozen item, its `objective`, `scenarioStepKeys`, available `scenarioSteps` and exact ACs.
- [ ] 4. Confirm the assigned repository desk and base match the frozen work item.
- [ ] 5. Implement the assigned change within its scopes using the declared execution mode.
- [ ] 6. Run the applicable local checks and record observed results.
- [ ] 7. Read repair feedback when present and address it within the frozen scope.
- [ ] 8. Submit the required typed product and record its receipt.
- [ ] 9. Call `worker_done` and exit. Do not claim further tasks.

The Production Cell gate and Factory integration effects own acceptance and
integration. The tracker records progress and does not authorize either.

Rework rules (CGAD P18 — a rework worker arrives at the workplace and must see the feedback):

- If `recovery-feedback.json` exists, READ IT FIRST — it carries the gate/kernel rejection (settlement or task-graph repair feedback).
- If `review-feedback.json` exists, READ IT FIRST — it carries the reviewer's findings (changes_requested).
- Never rework blind.
