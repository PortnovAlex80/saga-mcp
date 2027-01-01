# Discovery Readiness Cell Tracker

## Machine binding

- process_module_ref: `{PROCESS_MODULE_REF}`
- process_run_id: `{PROCESS_RUN_ID}`
- node_id: `{NODE_ID}`
- work_intent_id: `{WORK_INTENT_ID}`
- project_id: `{PROJECT_ID}`
- epic_id: `{EPIC_ID}`
- task_id: `{TASK_ID}`
- execution_id: `{EXECUTION_ID}`
- worker_id: `{WORKER_ID}`
- input_snapshot_hash: `{INPUT_SNAPSHOT_HASH}`
- output_schema: `{OUTPUT_SCHEMA}`

## Step progress

Each step: input → action → visible output → done-when. Perform ONLY the
first unchecked item, then re-read this file.

- [ ] 1. Read this tracker and `task_get({id: task_id})`; verify the machine
      binding. Done-when: bindings verified.
- [ ] 2. Read the exact accepted Proposal ProductRef from `process_node_input`.
      Done-when: the triple (schema_id, ref, digest) is recorded below.
- [ ] 3. Call `product_read` using that exact schema_id/ref/digest and record
      the immutable Proposal + submission_id. Done-when: the Proposal content
      is read (never a memory or a latest lookup).
- [ ] 4. Compare the Proposal's complete example DIRECTLY to the source
      request, statement by statement (tracker `Scope comparison`): does the
      example start where the requester actually starts? Does every source
      outcome survive into the proposal's scope? Is anything excluded or
      narrowed without grounds? Done-when: every source statement is marked
      carried / narrowed-with-grounds / dropped-unsupported.
- [ ] 5. Unsupported narrowing (a source outcome dropped or shrunk without
      grounds or authority) becomes a BLOCKING gap addressed to the product
      owner — the proposal returns there for correction; record it with the
      exact source statement and the precise question. Done-when: every
      unsupported narrowing is a blocking_gaps entry, never a silent pass.
- [ ] 6. Assess all seven readiness dimensions from that Proposal only;
      cite exact source refs (`$.path` or a literal evidence ref).
      Done-when: every dimension has status + rationale + sources.
- [ ] 7. Fill the readiness product JSON from that Proposal only. Done-when:
      proposal_id/proposal_content_hash bind the exact read values.
- [ ] 8. Read the checklist and product JSON back; verify proposal id/hash and
      all seven dimensions. Done-when: the checklist fully passes.
- [ ] 9. Call `product_submit` exactly once. Done-when: the receipt is durable.
- [ ] 10. Record the returned ProductRef, call `worker_done` exactly once and
      exit.

## Durable result

- source_proposal_schema:
- source_proposal_ref:
- source_proposal_digest:
- product_schema:
- product_ref:
- product_digest:

## Scope comparison

| Source statement (exact) | In the complete example? | Carried / narrowed-with-grounds / dropped-unsupported | Grounds or question |
|---|---|---|---|

## Repair rule

If the Cell gate requests repair, a fresh execution receives the durable
feedback. Read it first, reuse the exact Proposal ProductRef, correct only the
rejected assessment fields and submit a new immutable product.
