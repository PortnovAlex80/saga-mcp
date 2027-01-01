# Scenario Analysis Tracker

## Machine binding

- process_module_ref: `solution-development@1.6.0`
- process_run_id: `{PROCESS_RUN_ID}`
- node_id: `{NODE_ID}`
- task_id: `{TASK_ID}`
- execution_id: `{EXECUTION_ID}`
- worker_id: `{WORKER_ID}`
- output_schema: `factory.scenario-map.v1`

## Program counter

- current_step: `1`
- attempt: `1`
- checkpoint_status: `ready`

## Steps

- [ ] 1. Read the assigned task, machine binding and frozen DevelopmentCase.
- [ ] 2. Read recovery or review feedback first when present.
- [ ] 3. Read all exact accepted documents and ACs in full, using artifact and trace references.
- [ ] 4. Map complete journeys, alternatives, entry, exit and participant connections.
- [ ] 5. Check unique keys, non-empty participants and AC ids on every step, and coverage of every accepted AC.
- [ ] 6. Submit `factory.scenario-map.v1` with `product_submit`.
- [ ] 7. Record the returned submission ref and hash, call `worker_done` and exit.

## Submission checkpoint

- submission_ref: `{SUBMISSION_REF}`
- submission_hash: `{SUBMISSION_HASH}`
- submission_state: `{SUBMISSION_STATE}`
