# Formalization Use-Case Tracker (model-use-cases)

> External execution frame for the saga-analyst USE-CASE desk. Read it before
> every action; update it after every completed step. Perform ONLY the first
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
- [ ] 2. Read the accepted PRD outcome table (one success statement per
      independent outcome) and the FR/NFR/RULE children, plus the original
      evidence they cite. Record in `## Result walk` one row per outcome:
      actor, real starting conditions, observable end state.
      Done-when: every PRD outcome has a row BEFORE any use case is split.
- [ ] 3. Walk each result forward (tracker `## Result walk`): how work begins,
      crosses boundaries, finishes, recovers or repeats when the source
      requires it. Note every precondition and whether it is an authorized
      starting fact or must be produced by a preceding operation.
      Done-when: each row names supplier-or-authorized for every precondition.
- [ ] 4. Derive use cases BY USER INTENT from the walked results (several
      requirements may share one use case; one requirement may need several;
      an automatic 1-FR→1-UC split is prohibited). Write the UC document:
      actor, preconditions, main flow, alternate/error flows, postconditions
      per UC. Done-when: the document reconstructs every walked result and no
      UC exists only to satisfy a coverage count.
- [ ] 5. For each handoff between UCs, record what transfers and how the next
      participant can use it (identity, units, timing, authority) in
      `## Handoffs`. Done-when: every cross-UC dependency has a row.
- [ ] 6. Write the first OUTCOME MAP via `outcome-map-call-template.json`:
      `Write docs/requirements/REQ-NNN-<slug>/02b-outcome-map.json` BEFORE
      `artifact_create` (type OUTCOME_MAP, code OUTCOME-MAP-1,
      parentArtifactId = PRD artifact id; never edit the file after create).
      For every PRD outcome record source, start, progress steps with
      requires(origin authorized|supplied + supplierStepKey), produces,
      finish with falsifiers, whole-result check, and every handoff. The
      three reachability rules must hold: a supplied condition appears
      verbatim in the supplier's `produces`; an authorized condition appears
      verbatim in `start.authorizedInputs`/`assumptions`; every step is
      enterable from the authorized start (no entry-less cycle, no
      self-supply). A precondition with no supplier inside the system is an
      unresolvedGaps entry with the owning desk (`product`/`use-case`) or
      `human` + exact question — never an invented step. Done-when: the map
      artifact row is read back with a non-null content_hash.
- [ ] 7. Materialize and execute `artifact_create` + traces for each UC:
      `UC → PRD derived_from`, `UC → covered FR covers`; read back rows and
      traces. Done-when: every UC and trace read back from Saga.
- [ ] 8. Reconstruct each original result FROM THE UCs AND THE MAP ALONE and
      compare with the PRD source. Record missing suppliers, incompatible
      outputs, lost branches, unsupported assumptions in `## Gaps found`;
      fix owned material (UC/map) or send a precise finding upstream via
      unresolvedGaps owner. Done-when: reconstruction gaps are empty or owned.
- [ ] 9. Read the node checklist and re-validate every materialized call
      file. Repair in place and re-read until clean. Done-when: checklist
      fully passes.
- [ ] 10. Re-read created artifacts, traces and the map via Saga; update the
      registers below. Done-when: registers match Saga state.
- [ ] 11. Materialize and verify `worker_done`; update `checkpoint_status`.
      Done-when: the call JSON is filled and read back.
- [ ] 12. Invoke the actual `mcp__saga__worker_done` tool, wait for its
      accepted `stop:true` receipt, update checkpoint to `completed`, then
      exit. A call JSON file is not a tool invocation and is never completion
      evidence.

## Result walk

| Outcome key | Actor | Authorized start | End state | Precondition → supplier-or-authorized |
|---|---|---|---|---|

## Handoffs

| Handoff | From UC/step | To UC/step | What transfers | Consumer compatibility (identity/units/timing/authority) |
|---|---|---|---|---|

## Gaps found

| What is missing | Outcome/UC affected | Owner (use-case/product/human) | Precise finding or question |
|---|---|---|---|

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
