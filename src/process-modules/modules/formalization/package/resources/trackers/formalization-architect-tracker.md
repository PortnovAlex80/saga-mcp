# Formalization Architect Tracker (define-architecture-contract)

> External execution frame for the saga-architect desk. Read it before every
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
      matches every machine-filled binding above. Done-when: bindings verified.
- [ ] 2. Read the frozen inputs TOGETHER: the accepted outcome map (whole
      outcomes, suppliers, whole-result checks), the frozen AC baseline, the
      accepted PRD/requirements/use cases/ACs, and every unresolved finding
      that survived reconciliation. Done-when: the inputs are read as one
      picture, not as separate artifact lists.
- [ ] 3. Trace the REAL path of each outcome through PROPOSED components
      before allocating detailed responsibilities: record in `## Outcome
      paths` who supplies each handoff, what the consumer expects, and where
      the parts are assembled. Done-when: every map handoff has an owning
      component and consumer expectation.
- [ ] 4. Identify the actual integration surface and who can change it;
      include data continuity, lifecycle and failure handling where the
      source requires it. Record in `## Outcome paths`.
      Done-when: every cross-component seam names its owner.
- [ ] 5. Choose the smallest architecture satisfying the contract
      (complexity gate: complexity.tshirt / topology_hint /
      shared_mutation_risk) and record the choice + rationale for §2.1/§12.
      Done-when: style decision recorded with grounds.
- [ ] 6. Write the SRS file: §2.1 style, §2.2 Module Manifest, Port Registry
      when shared/parallel boundaries require it, §2.3 Invariant Registry with
      checkable predicates, test/reachability strategy, §12 Decision Log
      (cross-cutting decisions represented ONCE and referenced — never remove
      a participant to satisfy a single-criterion constraint), §D1 file
      surface, §D2 per-AC decomposition, §D3 rationale, §D4 patterns.
      Done-when: the file is complete per the pinned SRS contract.
- [ ] 7. `artifact_create` the SRS as draft + `trace_add(SRS → PRD
      derived_from)`; read back row and trace. Done-when: both read back.
- [ ] 8. Read the node checklist and re-validate the materialized call files
      (no `FILL_` left; §D2 covers every accepted AC exactly once with valid
      ac_kind/criticality). Repair in place and re-read until clean.
      Done-when: checklist fully passes.
- [ ] 9. Re-read the SRS + traces via Saga; update the registers below.
      Done-when: registers match Saga state.
- [ ] 10. Materialize and verify `worker_done`; update `checkpoint_status`.
      Done-when: the call JSON is filled and read back.
- [ ] 11. Invoke the actual `mcp__saga__worker_done` tool, wait for its
      accepted `stop:true` receipt, update checkpoint to `completed`, then
      exit. A call JSON file is not a tool invocation and is never completion
      evidence.

## Outcome paths

| Outcome key | Step/handoff | Supplying component | Consumer expectation | Assembly point | Who can change the seam |
|---|---|---|---|---|---|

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
