# Discovery Proposal Cell Tracker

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
- allowed_tools: `{ALLOWED_TOOLS}`

## Step progress

Each step: input → action → visible output → done-when. Perform ONLY the
first unchecked item, then re-read this file.

- [ ] 1. Read this tracker and `task_get({id: task_id})`; verify the machine
      binding. Done-when: bindings verified.
- [ ] 2. If gate/recovery feedback is present, read it before changing the
      product. Done-when: feedback (or its absence) recorded below.
- [ ] 3. Inspect the bounded evidence/context of this DiscoveryCase and
      separate what the SOURCE authorizes from what you would only hypothesize:
      record beneficiary, decision to enable, observable success, constraints,
      negative outcomes and unresolved uncertainty in the discovery document's
      carried-intent section. Done-when: every statement cites its source;
      hypotheses are marked as hypotheses.
- [ ] 4. Write the smallest complete example from the user's ACTUAL starting
      position to their intended outcome: who starts where, what happens, what
      must stay consistent throughout, what is observable at the end. List the
      independent success statements separately. Done-when: the example starts
      at the real entry point, not at a convenient mid-state.
- [ ] 5. Decide the recommendation honestly: if a real customer/authority
      decision is missing, `clarify` preserves the exact question AND its
      impact (what is blocked until it is answered, which commitments depend
      on it) — dependent commitments are blocked, work may continue only on
      independent facts. Record question + impact in the document.
      Done-when: recommended_outcome follows from the recorded evidence.
- [ ] 6. Fill the machine-provisioned discovery document completely (problem,
      observed context, stakeholders, candidate scope + explicit non-scope,
      assumptions, unknowns, risks, evidence, recommendation, complete
      example, carried intent). Done-when: no section is empty and no
      placeholder remains.
- [ ] 7. Fill and re-read the machine-provisioned product call JSON.
      Done-when: the JSON matches the document and no `FILL_` remains.
- [ ] 8. Verify the Proposal product checklist and remove every placeholder.
      Done-when: the checklist fully passes.
- [ ] 9. Call `product_submit` exactly once with the verified schema/content.
      Done-when: the receipt is durable.
- [ ] 10. Record the returned exact ProductRef, call `worker_done` exactly
      once, exit.

## Durable result

- product_schema:
- product_ref:
- product_digest:

## Clarify record (question → impact → blocked commitments)

| Question | Who must answer | Impact if unanswered | Blocked commitments |
|---|---|---|---|

## Repair rule

A rejected CandidateSet never becomes accepted by editing task status. A repair
is a new fenced execution in this same Workplace. Reuse accepted context, change
only what the GateDecision/feedback identifies, submit a new immutable product.
