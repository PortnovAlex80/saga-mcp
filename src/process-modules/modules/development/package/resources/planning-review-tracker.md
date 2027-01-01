# Development Planning Review Tracker

## Machine binding

- process_module_ref: `solution-development@1.6.0`
- process_run_id: `{PROCESS_RUN_ID}`
- node_id: `{NODE_ID}`
- task_id: `{TASK_ID}`
- execution_id: `{EXECUTION_ID}`
- worker_id: `{WORKER_ID}`
- output_schema: `factory.review-verdict.v1`

## Program counter

- current_step: `1`
- attempt: `1`
- checkpoint_status: `ready`

## Steps

- [ ] 1. Read the assigned task, machine binding and frozen input bindings.
- [ ] 2. Read the exact author CandidateSet and its products.
- [ ] 3. Read the exact accepted brief, PRD, requirements, all use cases, ACs, SRS and architecture in full via frozen references and artifact/trace lineage; cross-check every use case and architecture connection against the complete scenario map, tasks and verification plans. Do not approve when exact evidence is missing.
- [ ] 4. Check ownership, file scopes, dependencies and integration targets; each item has objective and explicit scenarioStepKeys; each verification item has checkPlan and all and only its AC's steps.
- [ ] 5. Submit `factory.review-verdict.v1` with the exact subject and findings.
- [ ] 6. Call `worker_done` once and exit.

## Reviewer constraints

Request targeted additions, changes or removals of proposed items before freeze
where findings require them; preserve full coverage. Do not edit the proposal
or published task cards, create tasks or mutate repositories. Review the new
author CandidateSet on rework.
