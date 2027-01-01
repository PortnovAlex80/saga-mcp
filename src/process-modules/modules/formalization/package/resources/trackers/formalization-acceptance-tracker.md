# Formalization Acceptance Tracker (define-acceptance-contract)

> External execution frame for the saga-analyst ACCEPTANCE desk. Read it
> before every action; update it after every completed step. Perform ONLY the
> first unchecked item, then re-read this file. Never rely on conversation
> memory.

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
- [ ] 2. Read the accepted UC set, FR/NFR/RULE children and the accepted
      first OUTCOME_MAP artifact of the use-case desk. Record in
      `## Decidability` one row per outcome from the map.
      Done-when: every accepted outcome has a row.
- [ ] 3. For each outcome, design the WHOLE-RESULT check: from an authorized
      start through the critical handoffs to the observable end; state what
      would fail even if every atomic check passed. A check that SEEDS an
      intermediate state cannot be the only evidence that the system produces
      it — such a condition goes to `## Gaps found` with the owning desk.
      Done-when: each outcome has a decidable whole-result design.
- [ ] 4. Write atomic acceptance criteria (Given/When/Then; `properties`
      block for algorithmic ACs; every RULE with an enforceable contract gets
      at least one AC). Keep atomic criteria trace-linked as before.
      Done-when: the AC document covers every FR/NFR/RULE and every map
      outcome's critical steps.
- [ ] 5. Link each atomic criterion to its outcome (which outcome it
      evidences, and which part of the whole-result path it covers) in
      `## Criterion → outcome`. Done-when: every AC maps to an outcome; an AC
      that maps to none is a gap or is dropped with grounds.
- [ ] 6. Write the SUCCESSOR outcome map via `outcome-map-call-template.json`:
      `Write docs/requirements/REQ-NNN-<slug>/02b-outcome-map-2.json` (a NEW
      file — the first map's file is frozen) BEFORE `artifact_create` with
      type OUTCOME_MAP, the NEXT stable code (OUTCOME-MAP-2), and
      parentArtifactId = the FIRST map's artifact id; never edit either file
      after create.
      Fill `atomicCriterionIds` per outcome with the accepted AC artifact ids
      and keep the reachability rules intact (supplied conditions verbatim in
      the supplier's `produces`; authorized conditions verbatim in the start
      lists; every step enterable from the authorized start).
      Done-when: the successor map row is read back with a non-null
      content_hash and its parent chain resolves to the first map.
- [ ] 7. Materialize and execute `artifact_create` + traces for each AC:
      `AC → UC derived_from`, `AC → FR/NFR derived_from`; read back rows and
      traces. Done-when: every AC and trace read back from Saga.
- [ ] 8. Read the node checklist and re-validate every materialized call
      file. Repair in place and re-read until clean. Done-when: checklist
      fully passes.
- [ ] 9. Re-read created artifacts, traces and both maps via Saga; update the
      registers below. Done-when: registers match Saga state.
- [ ] 10. Materialize and verify `worker_done`; update `checkpoint_status`.
      Done-when: the call JSON is filled and read back.
- [ ] 11. Invoke the actual `mcp__saga__worker_done` tool, wait for its
      accepted `stop:true` receipt, update checkpoint to `completed`, then
      exit. A call JSON file is not a tool invocation and is never completion
      evidence.

## Decidability

| Outcome key | Whole-result start | Critical handoffs | Observable end | Would-fail-even-if-all-atomic-passed |
|---|---|---|---|---|

## Criterion → outcome

| AC code | Outcome key | Part of the whole-result path evidenced |
|---|---|---|

## Gaps found

| What is missing | Outcome/AC affected | Owner (acceptance/use-case/product/human) | Precise finding or question |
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
