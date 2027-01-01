# Formalization Reconciler Tracker (reconcile-what)

> External execution frame for the saga-reconciler desk. Read it before every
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
- [ ] 2. Read the accepted WHAT graph (brief/PRD, FR/NFR/RULE, UC, AC) AND
      the accepted successor OUTCOME_MAP. You cannot edit content — only
      unambiguous trace repair is yours. Done-when: graph + map read.
- [ ] 3. TRACE coverage: verify every canonical edge (PRD→brief, FR/NFR/RULE→PRD,
      UC→PRD + covers→FR, AC→UC + AC→FR/NFR) and the reverse coverage (every
      FR/NFR has an incoming UC/AC edge). Add only unambiguous edges via
      `trace_add`. Done-when: edge walk recorded in `## Findings`.
- [ ] 4. COMPOSITION coverage: walk the accepted outcome map. A supplied
      requirement must name an existing supplier step; every step must name an
      accepted UC; every outcome must own at least one accepted atomic
      criterion. An empty list of missing trace edges does NOT clear a content
      defect found here — record it as a remaining gap with the owning desk.
      Done-when: the walk is recorded and every defect has an owner.
- [ ] 5. For each defect you cannot fix (content owned by another desk),
      record a precise finding (what, where, who can fix it, first unsupported
      link) in the reconciliation report's `remaining_gaps` AND in
      `## Findings`. Done-when: no finding is only in your head.
- [ ] 6. Fill the machine-provisioned `reconciliation-product-call-template.json`
      (status, exact repairs, remaining_gaps with owners, rationale; an empty
      list of both is a valid explicit no-op only when the walk found nothing).
      Read it back; call `product_submit` exactly once; record the ProductRef.
      Done-when: ProductRef recorded below.
- [ ] 7. Read the node checklist and re-validate the materialized call files.
      Done-when: checklist fully passes.
- [ ] 8. Materialize and verify `worker_done`; update `checkpoint_status`.
      Done-when: the call JSON is filled and read back.
- [ ] 9. Invoke the actual `mcp__saga__worker_done` tool, wait for its
      accepted `stop:true` receipt, update checkpoint to `completed`, then
      exit. A call JSON file is not a tool invocation and is never completion
      evidence.

## Findings

| # | Kind (edge/composition/content) | Where (artifact/step/outcome) | Finding | Owner | Repair made or requested |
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
