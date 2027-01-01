# Formalization Revision Tracker (define-product-contract)

> External execution frame for the revision pass of the saga-product desk. You are in a
> CORRECTION CONTINUATION: a durable finding names this part of the contract as
> needing revision. Perform ONLY the first unchecked item, then re-read this
> file. Never rely on conversation memory.

## Machine-filled binding

- process_module_ref: `solution-formalization-revision@1.0.0`
- process_run_id: `{PROCESS_RUN_ID}`
- node_id: `{NODE_ID}`
- task_id: `{TASK_ID}`
- execution_id: `{EXECUTION_ID}`
- worker_id: `{WORKER_ID}`
- input_snapshot_hash: `{INPUT_SNAPSHOT_HASH}`
- output_schema: `{OUTPUT_SCHEMA}`
- allowed_tools: `{ALLOWED_TOOLS}`

## Step progress

- [ ] 1. Read this tracker and `task_get({ id: task_id })`; verify the machine
      binding. Done-when: bindings verified.
- [ ] 2. READ THE REVISION SUBJECT FIRST. `task.metadata.cell_input_item.bindings.revision`
      (this desk is the DISPATCH OWNER) carries: the pass number, the correction
      findings (expected vs observed, requested change, first unsupported link),
      any answered human questions, and `desks` — the EXACT accepted material of
      every suffix desk (accepted candidate set ref + artifact ids). If this
      desk is a LATER suffix desk, read the accepted material of this desk
      directly (`artifact_list` status=accepted) — it is your starting point.
      Done-when: you can name the finding(s) this pass must close and the exact
      accepted artifacts you are revising.
- [ ] 3. Perform the findings' requested changes as the FIRST operations:
      apply the requested change to the affected PRD/FR/NFR/RULE statements and the outcome table. A finding that is already satisfied by the current
      material is closed by the review, not by your claim — record why it is
      satisfied in this tracker. Done-when: each finding's requested change is
      either applied or answered with recorded grounds.
- [ ] 4. Re-open and revise the accepted artifacts of this desk with the SAME
      codes (`artifact_create` re-opens an accepted row as your editable draft;
      the accepted brief/PRD/FR/NFR/RULE content is your baseline; change only what the findings require). The outcome-map files are FROZEN: never edit them —
      register the NEXT map artifact (code OUTCOME-MAP-N+1, parentArtifactId =
      the latest map) with the new content. Done-when: every changed artifact
      is a published draft with a read-back hash.
- [ ] 5. Re-add/verify the canonical traces for changed artifacts and read them
      back. Done-when: traces match the revised graph.
- [ ] 6. Read the node checklist and re-validate the materialized call files.
      Done-when: the checklist fully passes.
- [ ] 7. Re-read created/changed artifacts and traces via Saga; update the
      registers below. Done-when: registers match Saga state.
- [ ] 8. Materialize and verify `worker_done`; update `checkpoint_status`.
      Done-when: the call JSON is filled and read back.
- [ ] 9. Invoke the actual `mcp__saga__worker_done` tool, wait for its accepted
      `stop:true` receipt, update checkpoint to `completed`, then exit. A call
      JSON file is not a tool invocation and is never completion evidence.

## Findings this pass must close

| findingRef | Outcome/subject | Expected | Observed | Requested change | First unsupported link | Applied how |
|---|---|---|---|---|---|---|

## Human answers carried into this pass

| findingRef | Question | Answer | How it changed the material |
|---|---|---|---|

## Artifact register

| Role | Artifact type | Artifact id | Code/path | Hash/status | Notes |
|---|---|---:|---|---|---|
| input (accepted subject) |  |  |  |  | frozen revision |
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

1. Reuse this tracker, the same WorkIntent and the warm-start subject; never
   rebuild from memory.
2. Resume from the last verified checkpoint, not from the start by default.
3. Machine-filled ids, hashes and schema versions are immutable.
4. If attempts are exhausted, follow the profile policy: pause or escalate; never fake completion.
5. If `recovery-feedback.json` or `review-feedback.json` exists in this execution directory, READ IT FIRST — never rework blind.
6. `worker_done` is terminal only after an accepted receipt with `stop:true`.
   A validation rejection leaves the fence live: repair, verify and retry.
