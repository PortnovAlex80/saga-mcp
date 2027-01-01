# Formalization LM Node Pre-Submit Checklist

Run this checklist before every artifact, trace or completion MCP write.

## Execution binding

- [ ] Tracker was read immediately before this check.
- [ ] `process_module_ref` is `solution-formalization@1.1.0`.
- [ ] Process run, node, WorkIntent, task, execution and worker ids match `task_get`.
- [ ] Input snapshot ref/hash match the machine-filled tracker values.
- [ ] No machine-filled id, hash, schema version or authority field was inferred by the LM.

## Ownership and scope

- [ ] The current node owns the artifact type being written.
- [ ] The call uses only tools from the frozen `allowed_tools` list.
- [ ] No downstream Process Module is started or selected.
- [ ] No lifecycle transition is requested by the worker.
- [ ] Existing artifacts and traces were queried before creating replacements.

## Artifact quality

- [ ] `Write`/`Edit` changed only physical bytes; every changed existing
      artifact was subsequently published with `artifact_update` in THIS
      execution. Prior execution ledger rows do not count as current repair
      production.

- [ ] Artifact path is repository-relative.
- [ ] Stable codes are unique and follow the current episode naming convention.
- [ ] Required sections are complete; no TODO/FILL placeholders remain.
- [ ] The artifact is derived only from frozen inputs and explicitly cited sources.
- [ ] Implementation details are absent from WHAT artifacts unless the artifact contract allows them.
- [ ] SRS is created only after the acceptance baseline is frozen.

## Traceability

- [ ] Every required `derived_from`, `covers`, `enforced_by` or other canonical edge is materialized.
- [ ] Source and target artifact ids were read from Saga, not remembered.
- [ ] Trace relation is valid for the two artifact types.
- [ ] Trace calls carry process/node/execution provenance.
- [ ] Created traces are read back before completion.

## Outcome map (model-use-cases and define-acceptance-contract desks only)

- [ ] The map JSON was Written BEFORE `artifact_create` and never edited after
      (the acceptance successor is a NEW artifact with the next stable code).
- [ ] The map artifact has type `OUTCOME_MAP`, a non-null `content_hash`
      (verified via `artifact_list` read-back) and a stable code
      (OUTCOME-MAP-1 at the use-case stage; OUTCOME-MAP-2 successor with
      `parentArtifactId` = the first map at the acceptance stage).
- [ ] Every `supplied` requirement names an existing `supplierStepKey`;
      `authorized` facts name none; an authorized external prerequisite is
      marked `external: true` with no use case.
- [ ] Every step names a use case accepted in this submission; every outcome
      source anchors to an artifact of this run (exact artifactId + anchor).
- [ ] Independent outcomes are separate; optional branches use
      `alternativeOf`; no forced links between independent goals.
- [ ] Acceptance successor fills `atomicCriterionIds` with accepted AC ids.
- [ ] A precondition with no supplier inside the system is an unresolvedGaps
      entry with the owning desk (`use-case`/`acceptance`/`product`/
      `architecture`) or `human` + the precise question — never an invented
      step and never silently dropped.

## Materialized MCP call

- [ ] The call was copied from the canonical template.
- [ ] Every `FILL_` placeholder was replaced.
- [ ] Integer fields are integers and nullable fields are explicit null when required.
- [ ] Tool name and parameter names match the MCP contract exactly.
- [ ] The JSON file was read back after editing.
- [ ] The call does not contain fields owned by the kernel.

## Recovery and completion

- [ ] Retry count is within the profile budget.
- [ ] Accepted artifacts are reused after restart; no duplicate is created.
- [ ] Tracker contains the latest error and resume step.
- [ ] Completion summary names created/updated artifacts and trace refs truthfully.
- [ ] `worker_done` is called once, only after all outputs were read back.
- [ ] After `worker_done`, the single-use worker exits and claims no other task.

## CRITICAL: File-first discipline
- [ ] Every artifact has a physical file written to disk via Write BEFORE artifact_create
- [ ] Every artifact has non-null content_hash (verify via artifact_list read-back)
- [ ] If content_hash is NULL after artifact_create, the file was not found — STOP and fix
