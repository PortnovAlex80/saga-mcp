# Formalization Product Contract Tracker (define-product-contract)

> External execution frame for the saga-product desk. Read it before every
> action; update it after every completed step. Perform ONLY the first
> unchecked item, then re-read this file. Never rely on conversation memory.

## Machine-filled binding

- process_module_ref: `solution-formalization@1.1.0`
- process_run_id: `{PROCESS_RUN_ID}`
- lifecycle_run_id: `{LIFECYCLE_RUN_ID}`
- stage_binding_id: `{STAGE_BINDING_ID}`
- node_id: `{NODE_ID}`
- work_intent_id: `{WORK_INTENT_ID}`
- project_id: `{PROJECT_ID}`
- epic_id: `{EPIC_ID}`
- project_repository_id: `{PROJECT_REPOSITORY_ID}`
- task_id: `{TASK_ID}`
- execution_id: `{EXECUTION_ID}`
- worker_id: `{WORKER_ID}`
- input_snapshot_ref: `{INPUT_SNAPSHOT_REF}`
- input_snapshot_hash: `{INPUT_SNAPSHOT_HASH}`
- output_schema: `{OUTPUT_SCHEMA}`

## Authority snapshot

- allowed_tools: `{ALLOWED_TOOLS}`
- authority_scope: `{AUTHORITY_SCOPE}`
- authority_enforcement: `runtime`

The worker must not add tools, widen the scope or change immutable binding values.
On `AUTHORITY_DENIED`, record the error and do not call that tool again.

## Current node program counter

- current_step: `1`
- current_action: `read assigned task and frozen input`
- attempt: `1`
- max_attempts: `{MAX_ATTEMPTS}`
- checkpoint_status: `ready`

## Step progress

Each step: input → action → visible output → done-when.

- [ ] 1. Read this tracker and `task_get({ id: task_id })`. Verify metadata
      matches every machine-filled binding above. Done-when: bindings verified
      and this box checked.
- [ ] 2. Read the frozen Discovery input (proposal payload, certificate
      lineage, original request, evidence) and recovery/review feedback when
      present. Record in `## Carried intent` below: beneficiary, decision to
      enable, observable success, constraints, negative outcomes, unresolved
      uncertainty. Done-when: the section distinguishes hypothesis from
      accepted scope and cites the source of each statement.
- [ ] 3. Write the smallest complete example from the user's ACTUAL starting
      position to their intended outcome (who starts where, what happens, what
      must stay consistent throughout, what is observable at the end). List
      the independent success statements separately. Record it in
      `## Complete example`. Done-when: the example starts from the real
      entry point, not from a convenient mid-state.
- [ ] 4. Compare the example to the source request. Unsupported narrowing
      (a source outcome dropped or shrunk without grounds) goes to
      `## Gaps found` with owner `product` or `human` and the precise
      question. Done-when: every source outcome is either carried into the
      brief/PRD or recorded as excluded/deferred WITH grounds and authority.
- [ ] 5. Write the brief file (`Write`, then `artifact_create` with the
      materialized call JSON, then read back a non-null `content_hash`).
      Include problem/objective, actors, accepted scope and explicit
      non-scope, evidence/constraints from Discovery, assumptions/unknowns,
      complexity profile. Done-when: brief artifact row read back with hash.
- [ ] 6. Write the PRD file: actors, capabilities, constraints, exclusions
      and ONE success statement per independent outcome in the outcome table
      (exact source statement + anchor per outcome; a statement with no
      matching atomic criterion stays listed — never remapped to an unrelated
      criterion). `artifact_create` PRD; materialize and execute
      `trace_add(PRD → brief derived_from)`; read back.
      Done-when: PRD row + trace read back.
- [ ] 7. Write FR/NFR/RULE content — only requirements that make the PRD
      testable and bounded, each citing its exact source statement.
      `artifact_create` each; materialize and execute
      `trace_add(child → PRD derived_from)` for each; read back.
      Done-when: every FR/NFR/RULE row + trace read back.
- [ ] 8. Read the node checklist and re-validate every materialized call
      file (no `FILL_` left, ids read from Saga). Repair in place and re-read
      until clean. Done-when: checklist fully passes.
- [ ] 9. Re-read created artifacts and traces via `artifact_get`/`trace_list`.
      Update `## Artifact register` and `## Trace register` with real ids and
      hashes. Done-when: registers match Saga state.
- [ ] 10. Materialize and verify `worker_done`; update `checkpoint_status`.
      Done-when: the call JSON is filled and read back.
- [ ] 11. Invoke the actual `mcp__saga__worker_done` tool, wait for its
      accepted `stop:true` receipt, update checkpoint to `completed`, then
      exit. A call JSON file is not a tool invocation and is never completion
      evidence.

## Carried intent

| Item | Source (artifact/anchor) | Statement or question |
|---|---|---|

## Complete example

- Starting position:
- Steps and what must stay consistent:
- Observable outcome:
- Independent success statements:

## Gaps found

| Step | What is missing | Owner (product/human) | Precise question | Impact if unanswered |
|---|---|---|---|---|

## Artifact register

| Role | Artifact type | Artifact id | Code/path | Hash/status | Notes |
|---|---|---:|---|---|---|
| input | `{INPUT_ARTIFACT_TYPE}` | `{INPUT_ARTIFACT_ID}` | `{INPUT_ARTIFACT_REF}` | `{INPUT_ARTIFACT_HASH}` | immutable |
| output |  |  |  |  |  |

## Trace register

| From | Relation | To | Recorded | Verified |
|---|---|---|---|---|
|  |  |  | no | no |

## Materialized MCP calls

| Call file | Tool | State | Result/ref |
|---|---|---|---|
|  |  | draft |  |

## Errors and recovery

| Time | Step | Error/code | Action taken | Resume step |
|---|---:|---|---|---:|
|  |  |  |  |  |

Recovery rules:

1. Reuse this tracker, the same WorkIntent and accepted artifacts.
2. Do not create duplicate artifacts or trace links before querying existing state.
3. Resume from the last verified checkpoint, not from the start by default.
4. Machine-filled ids, hashes and schema versions are immutable.
5. If attempts are exhausted, follow the profile policy: pause or escalate; never fake completion.
6. If `recovery-feedback.json` exists in this execution directory, READ IT FIRST — it carries gate or submission-preflight findings about what to fix. If `review-feedback.json` exists, READ IT FIRST — it carries the reviewer's findings (changes_requested) about what to fix. Never rework blind.
7. `worker_done` is terminal only after an accepted receipt with `stop:true`.
   A validation rejection leaves the fence live: repair, verify and retry.
