# SAGA implementation task — preserve the intended outcome through decomposition and rework

You are the lead implementation agent in the SAGA repository. Use this document as your assignment. Inspect the current checkout, reproduce the failures, implement the changes, run isolated tests and review the integrated result. An analysis or a set of rewritten prompts alone is incomplete. Leave a reviewable diff and a concise evidence report. The operator will run the real epic separately.

## 1. The problem you must solve

SAGA deliberately constrains what an LLM worker may do. A worker follows a technical card, reads permitted materials, uses tools and leaves real artifacts. A Workplace is the desk that owns a piece of work. A workshop connects desks into a technological sequence. A highly capable model following every instruction correctly must still be able to produce a coherent result. Design for that case. Do not rely on a worker volunteering work outside its instructions.

A team can describe the right product, derive a long list of requirements, cover every requirement with a use case, every use case with acceptance criteria, every criterion with tasks and tests, and still deliver something the intended user cannot use. Every local claim may be true. The assumptions of one part can be impossible to establish from the outputs of the others. Decomposition has silently weakened the original obligation.

For example, one test begins with a signed-in customer, another begins with an eligible order and a third verifies a receipt given a completed transaction. All three pass. Starting from the promised entry point, nobody can turn the customer's actual order into that completed transaction. Adding a reference to all three tests changes nothing. A similar defect in market research occurs when the sizing, interviews and price data are individually valid but refer to incompatible populations. The resulting recommendation answers a different question.

**Invariant** — for each accepted outcome, a reviewer can start with the actual authorized inputs, follow the proposed or implemented work across boundaries and reach the observable result for the same subject under compatible conditions. At delivery the evidence must concern the exact current result. If a link cannot be justified, the system identifies who can fix it and prevents the affected result from being accepted.

Keep these questions distinct throughout the implementation.

1. **Provenance.** Which source authorized this statement or task?
2. **Composition.** Given only the promised starting conditions, what makes the next action or inference possible? What transfers between the parts? Who supplies it?
3. **Realization.** Does the assembled output actually achieve that outcome under those conditions?

Existing traceability primarily addresses question 1. Preserve it. Add the missing work for questions 2 and 3 at the desks that can answer them. Do not turn a professional judgment into a check for the presence of a string.

## 2. Scope and constraints

- Keep Discovery, Formalization, Development and Delivery and the current division of responsibility wherever workable. Start with the operations inside existing technical cards, their inputs, handoffs, trackers, checks and correction routes. No blanket redesign. No new systems analyst desk by default. Show a concrete unowned decision before introducing a role.
- The use-case analyst is an important early intervention. The product author, acceptance author, reconciliation and review desks, architect, scenario analyst, planner, implementers, verifiers and final decision must preserve the same intent. Audit every relevant desk. Change only the ones whose actual contract is insufficient.
- Keep three scopes explicit for each role. What can it **read** to understand the whole? What can it **decide or challenge**? What can it **write**? A narrow edit permission must coexist with the context needed to identify a wider defect. Finding a defect confers no permission to edit its source.
- Keep the engine generic. Put professional semantics and examples in the workshop package. Use the runtime for durable work identity, references, access, decisions, scheduling, bounded re-entry and evidence. No language, UI, game, database or research-specific knowledge in the engine. No new external libraries, agent framework, parallel legacy flow, feature flag or home-grown hash protocol. Preserve existing integrity checks.
- Prefer a small extension of accepted materials over a parallel document system. Keep files and structured submissions usable by the next desk. A summary in a prompt, a pointer to a previous chat or a checked box is insufficient.
- Preserve role restrictions, model hooks and file tracking. Ask for observable work products, decisions, discrepancies and concise grounds. Never request private reasoning transcripts.
- Work in an isolated branch/worktree and temporary data roots. Respect existing uncommitted work. Do not run a live order, start the game epic, restart services, mutate a live database, publish, merge or deploy. Do not rebuild a shared live dist directory. Use deterministic test providers. Use no paid or live model runs for this assignment.

## 3. First inspection and division of labor

Read AGENTS.md. For factory state read docs/testing/WORKSHOP-STATUS.md first, check its date and avoid treating historical notes as live state. Read these documents in full before diagnosing transitions or patching the conveyor.

- docs/architecture/CONVEYOR-MENTAL-MODEL.md
- docs/architecture/CONVEYOR-TRANSITION-DIAGNOSTICS.md
- docs/architecture/CONVEYOR-TRANSITION-CHECKLIST.md
- docs/architecture/decisions/053-workplace-production-revision-as-accepted-material-authority.md

Also read docs/architecture/SCENARIO-PLANNING-REVIEW.md and compare it with the installed package definitions in the checkout. If managing Herdr agents on this PC, first read C:/ai/docs/Herdr/README.md. Never block a model with hc wait. A template is not a running agent.

Use Luna 6 Medium for delegated work where available. The lead owns shared contracts and integration. Allocate disjoint files, agree on one minimal example, one counterexample and the exact revision references before parallel edits. Avoid parallel rewrites of the same manifest, schema or executor. Wait for delegated results without duplicating their investigation. When working alone, follow the same sequence.

| Owner | Responsibility | Handoff |
| --- | --- | --- |
| Lead | Trace one outcome through the current graph, agree on a minimal contract and the backward routing matrix, own shared types and package versioning | Write down the failing example, affected seams and interface before delegating edits |
| A | Discovery and Formalization technical cards, accepted outcome, pre-freeze reconstruction and architecture | Accepted example, rejected disconnected example, precise role inputs and outputs |
| B | Development and Delivery mapping, board changes, verification of the integrated result, continuation parity | One connected plan, one deceptively complete plan, evidence for an actual assembled result |
| C | Materialization, role-specific progress, feedback, lifecycle re-entry, history, recovery and exhaustion | Durable transitions with exact inputs, restart tests and isolation tests |
| Independent reviewer or lead after integration | Try to pass a disconnected result, inspect actual workspaces and accepted revisions, verify unchanged behavior and test claims | Findings with file and test references, then fixes and reruns |

### Starting points in this checkout

Use these as navigation hints. Resolve renamed paths, effective profile bindings, active package snapshots, generated resources and installed versions on the actual branch. Record the starting revision.

- src/process-modules/modules/ — discovery, formalization, development and delivery manifests, profiles, package/assistance.ts where present, package/resources, trackers, role skills and submission templates. Determine which copy is authoritative before editing any duplicated skill.
- src/process-modules/modules/formalization/formalization-process-module.ts — follow the product desk through model-use-cases, define-acceptance-contract, reconcile-what, freeze-acceptance-baseline, define-architecture-contract and settlement.
- src/process-modules/application/pinned-workspace-materializer.ts, node-executors/production-cell-node-executor.ts, generic-flow-executor.ts and review-verdict-check-provider.ts under that application directory.
- src/process-modules/lifecycles/product-delivery-lifecycle.ts and src/app/factory-continuation.ts — verify stage settlement, handoff, terminal cases, restoration and explicitly supported continuations.
- src/modules/development/application/ — development-accepted-coverage.ts, development-check-providers.ts, development-installation.ts and development-workspace-preparation.ts.
- src/modules/development/domain/ — scenario-map.ts, planning-review-route.ts and development-settlement-policy.ts. Also inspect src/modules/development/infrastructure/development-continuation-installation.ts, the continuation graph and normal graph side by side.
- tests/modules/development/, tests/process-modules/production-cell-node-executor.test.mjs, tests/process-modules/development-task-graph-machine-fill-e2e.test.mjs and tests/process-modules/product-delivery-lifecycle-e2e.test.mjs.

## 4. Evidence that motivated this work

These are historical observations from local projects, not assertions about every current version. Use synthetic equivalents in tests. Never depend on the operator's database, identifiers, files or model responses.

- **Project 6, Development 1.4.3.** The run reported 12/12 checks verified. Starting a session reached a display, while implemented interactions remained unreachable from the assembled entry point. The early bootstrap owned the integration surface and later tasks lacked relevant write scope. Independent components and their tests were insufficient.
- **Project 8, Discovery and Formalization.** Discovery recommended clarification. Check how that uncertainty survived entry into Formalization. The product success section described a complete cycle. Nine functional requirements became nine closely corresponding use cases. Several actions assumed a docked state, other actions assumed flight. A return to the station was described. The action supplying the opposite transition was unclear. An acceptance check could begin with the flight view already present. Forty-seven WHAT artifacts, 94 trace rows and a reconciliation reporting no remaining gaps coexisted with this ambiguity. The original material was available to some roles. An instruction to cover requirements did not require demonstrating how the starting conditions arise.
- **Project 8, Development 1.7.0.** The improved flow delivered a scenario map, 27 steps, nine implementation items and 21 planned checks. A worker received actual steps. The first map was rejected over an AC association. The revision changed associations and passed. A broad product success reference could intersect the same pool of criteria as other goals. A planned end-to-end check covered startup and continuation. The planning review approved without findings. This shows where an incomplete plan could pass. It does not establish the final behavior of that project's executable.
- **Technical cards.** Inspect the shared Formalization process-module-stage-tracker.md. In the observed version one generic step covered most professional production work, while assistance told workers to perform only the first unchecked step. Some review executions encountered an already completed author tracker and author-oriented assistance. A separate reviewer template and real verdicts also existed. Verify exactly what each role received and used before attributing causality.
- **Existing recovery.** Desk-local repair, resume, a fresh planning pass and a linked continuation are different mechanisms. In the inspected route, scenario-map and architecture findings can cause another planning pass. An architecture amendment may sit over an immutable SRS. Requirements, acceptance and SRS-contract findings can instead produce a baseline clarification stop. A terminal rework-required outcome is not evidence of a successful trip back to the responsible desk. Establish what actually runs today before extending it.

Priority is to find the **first loss of obligation**, then the later desks that could have caught it. A missing final check alone does not explain why earlier approved artifacts permit the gap.

## 5. Phase one — make the failure reproducible

Before changing behavior, build a compact table from the effective graphs. Give each production, review, verification, settlement and handoff step a row. Include automatic nodes and both normal and supported continuation paths. Capture the following.

- Current desk, role, node, subject, active tracker, materialized goal, permitted tools and write scope.
- Exact input references and content actually available. Distinguish missing, available by reference, opened, required to use, and demonstrably used in the output. Do not infer a model's motivation from missing telemetry.
- Required professional operation, resulting artifact or decision, gate and what can currently slip through.
- Who can raise a finding, who owns the correction, current route, required route, inherited material, invalidated dependents, restart point, pass budget and test ID.

Follow one specific outcome in both directions. Write down the last artifact that still requires the complete result and the first accepted artifact that can pass with a missing link. Distinguish missing context, a missing work instruction, an unsuitable output format, an insufficient gate, a scope conflict and a routing failure. If a suspected defect is already fixed, record the evidence and retain a regression test. Do not rewrite functioning mechanisms.

Start with a red test in which **all IDs, source references, owners, atomic checks and required counts are valid**. Remove only the operation that establishes a necessary intermediate condition. Add a paired passing case that restores it. Include a failure revealed by independent semantic review even where every structural check succeeds. Capture where the old pipeline advances and where the new one must stop or return.

## 6. Phase two — implement the work inside the technical cards

For every affected role align the actual skill, tracker, assistance goal, completion conditions, inputs, tools, output template, validation and routing decision. Replace vague instructions such as "produce the artifacts" with a small ordered set of professional operations. A worker obeying "perform only the first unchecked step" must be able to finish each operation and leave a usable checkpoint without submitting prematurely. Give each step a concrete input, action, visible output, completion condition and way to flag a gap. Use the existing submission boundary.

### 6.1 Preserve the whole before dividing it

Use the smallest representation that survives the production and acceptance chain. An existing artifact with a structured section and stable references may suffice. Avoid duplicating prose across every card. Require enough information to reconstruct the following for each independent outcome.

| Information | Meaning |
| --- | --- |
| Source and scope | Specific success statement or decision in the accepted source revision, intended beneficiary, constraints, unresolved questions and exclusions |
| Start | Real trigger, allowed external inputs and assumptions guaranteed by the environment or explicitly accepted by the customer |
| Progress | Actions or inferences, what must already hold, what each produces, how the same subject, data or decision passes to consumers, and material alternatives or failures |
| Finish | Observable outcome and conditions that would falsify success, including return or repetition only when required by the source |
| Allocation and acceptance | Responsible desk or work item for each contribution and handoff, proposed whole-result check, actual evidence and the revision it covers when available |

Populate this progressively. Do not demand file ownership at Discovery or executed evidence at planning. A source may require multiple paths, a branching decision, independent deliverables, a repeated process or a single simple result. Do not force everything into one linear journey, a finite state machine or a separate ticket per edge. An explicitly authorized external prerequisite needs no producer inside the system. A convenient test fixture does not authorize that assumption.

A reference to the same product document for every outcome loses information. Preserve the individual statement even when it has no matching atomic criterion. Missing acceptance coverage must be representable as an actionable gap. Never invent a match to an unrelated criterion to make a submission pass.

### 6.2 Discovery and product author

1. Carry forward the original request, beneficiary, decision to enable, observable success, constraints, negative outcomes and unresolved uncertainty. Separate a hypothesis from accepted scope.
2. When Discovery recommends clarification, preserve the question and its impact. Follow the existing authority policy. Allow work on independent facts where permitted. Block dependent commitments that require an unanswered customer decision.
3. Before listing features, describe the smallest complete example from the user's actual starting position to their intended outcome. Include the material that must remain consistent throughout. Identify independent success statements separately.
4. On product review, compare that description directly to the source request. Record excluded or deferred goals with grounds and authority. Return unsupported narrowing to the product owner.

### 6.3 Use-case analyst

1. Read the product success statements and relevant original evidence in addition to FR, NFR and rules. Identify the actor, starting conditions and end state for each intended result.
2. Walk each result forward before splitting it into use cases. Record how work begins, crosses boundaries, finishes, recovers or repeats when required.
3. Derive use cases by user intent. Allow several requirements in one use case and several use cases for one requirement. Prohibit an automatic one-FR-to-one-UC rule.
4. For each meaningful precondition state whether it is an authorized starting fact or obtained from a preceding operation. For each handoff preserve what is transferred and how the next participant can use it. Check identity, units, timing and authority where material.
5. Reconstruct the original result from the proposed use cases alone, then compare with the product source. Record missing suppliers, incompatible outputs, lost branches and unsupported assumptions. Fix owned material or send a precise finding upstream.

### 6.4 Acceptance author, reconciler, requirements reviewer and freeze

- Retain atomic criteria and trace links. Also make each accepted overall outcome independently decidable. Specify a check from an authorized start through the critical handoffs to an observable end. State what would fail even if all atomic checks passed. Permit linked criteria or a distinct overall check using an existing contract where possible.
- Distinguish a legitimate isolated test setup from the conditions of the whole-result check. A check that seeds an intermediate state cannot be the only evidence that the system produces it.
- Reconciliation must examine composition as well as trace coverage. Respect current ownership of trace repair. A reconciler who cannot change content must request revision by its owner and preserve the finding. An empty list of missing trace edges cannot clear a content defect.
- Give the independent reviewer access to the original success statements and the exact candidate. Have the reviewer reconstruct the result without using the author's claim of completeness. Compare expected and reconstructable results. Try at least one plausible counterexample for each material outcome. Record the decisive evidence or the first missing link.
- Place this decision **before freeze**. Bind approval to the exact reviewed material. An unresolved blocking gap prevents freeze. A revised source or candidate requires reassessment of affected conclusions. Preserve prior accepted revisions.

### 6.5 Architect and architecture reviewer

- Read the accepted outcomes, use cases, criteria, constraints and unresolved findings together. Trace the real path through the proposed components, responsibilities or research operations before allocating detailed responsibilities.
- Specify who supplies each handoff, the consumer's expectations and where the parts are assembled. Identify the actual integration surface and who can change it. Include data continuity, lifecycle or failure handling when the source requires it.
- Keep required per-criterion decisions such as D2. Represent a cross-cutting decision once and reference it where needed. Do not remove a participant to satisfy a single-criterion constraint.
- Independently reconstruct how the design achieves the source outcome. An architecture deficiency belongs here. A missing user action, wrong success condition or insufficient frozen criterion belongs at its earlier owner. Do not silently expand the baseline through an architecture amendment.

### 6.6 Scenario analyst, planner and planning reviewer

- Reuse the accepted whole and walk it against the design. Translate the path into executable work. Preserve relationships spanning multiple use cases or criteria. Do not reconstruct the product from an AC list alone.
- Check the effective behavior of validateAcceptedCoverage, validateScenarioBaseline and validateScenarioAssignments or their current equivalents. Distinguish a specific source obligation from any intersection with its document's AC pool. Keep valid one-owner and atomic verification rules. Express many-to-many participation and a separate whole-result check without fabricating AC links.
- For each necessary handoff identify the work that makes it usable. Give an existing item explicit responsibility when possible. Ensure its actual permitted files, artifacts, tools and dependencies allow that work at the right time. An early bootstrap task cannot implicitly own integration of later outputs it never sees.
- Ensure a named owner can assemble the result after the required contributions exist. Provide an ordered check plan for the assembled result with the actual entry point, allowed setup, significant observations, expected final outcome and evidence to collect. A test labelled "end-to-end" is insufficient if it finishes before the intended outcome.
- Have the planning reviewer attempt the original outcome using only what the proposed tasks will produce. Require a decision per affected outcome with concise grounds. Return the earliest unsupported link to its owner. A plan missing a critical supplier, authority or whole-result check cannot materialize tasks.
- Route late assignment or resolver defects back to the responsible desk when repairable. Distinguish technical execution failure, incorrect mapping, authorization conflict and a genuine change of user intent.

### 6.7 Implementation, verification and Delivery

- Give each worker the relevant outcome, immediate inputs and consumers, owned work, permitted scope, expected handoff and the way to raise an issue outside that scope. Workers may inspect enough surrounding context to identify a blocking defect. Do not widen all write scopes.
- Preserve useful local checks. After composition, require an independent check of the current assembled candidate against the original accepted outcome. Reuse an existing verification or acceptance desk with the appropriate independence and capabilities. Capture the subject revision, starting inputs, actions or inferences, observed intermediate transfers, final observation, discrepancies and evidence references.
- For software, exercise the real entry and integration path for the deterministic fixture. For research, follow the same decision population, assumptions and evidence through to the conclusion. Never substitute the producer's assertion, a fabricated observation or a sum of unrelated passes for that check.
- Make settlement and Delivery consume this decision for the exact candidate. Missing, failed, stale or inapplicable evidence cannot result in verified or released status. An unavailable check is explicitly blocked, with a reason and owner. Do not claim a capability the worker cannot use.
- If a fault is found after an immutable delivery, preserve the released record. Use an authorized linked successor for corrections. Do not silently roll back external effects or repeat publication.

### 6.8 Make the actual workspace match the technical card

Inspect a rendered workspace and the provider-facing instructions for author, reviewer, repair and repeat passes. Inspect task.metadata.process_workspace, tracker_path, active assistance, skill and template selection, hooks and completion events where applicable. Verify that a worker sees the required content through available tools. Do not ask a read-only role to edit a file or calculate an unavailable hash.

Preserve stable Workplace identity and the existing file tracking mechanism. Select the correct progress by role, review subject, relevant revision and pass using existing identities where possible. A reviewer must never inherit a completed author checklist. A changed subject must never inherit approval or completed work from a previous subject. A resumed attempt on the same subject must retain valid progress. Keep earlier checklists, work products and findings accessible as history. For a read-only reviewer, use runtime-owned progress or another existing permitted channel. Test both first materialization and reuse of an existing workspace. Updating a template alone does not prove installed workers see it.

## 7. Phase three — implement bounded correction from any relevant step

**Any step can surface a problem. Only the authorized owner can revise the affected work.** For every row in the inspection matrix demonstrate a working route to correction or an explicit, justified boundary. A worker should not need to wait for the planning reviewer to report a defect it can already see. Automated checks must be able to emit equivalent actionable failures. For a step with no upstream owner, provide local repair or a concrete request for a missing decision.

### 7.1 Route by the earliest wrong decision

Implement the smallest reuse or extension of existing decisions and lifecycle transitions that satisfies the matrix. Keep target selection in the process definition or its policy. Validate the target against the order, subject, current revision, role and allowed transitions. Never accept arbitrary node names, task IDs or filesystem paths as authority to jump or write.

| Finding | First responsible owner | Required behavior |
| --- | --- | --- |
| Missing evidence in an otherwise sound review | Reviewer or verifier | Retry the check on the same subject without regenerating the product |
| Defect in a correctly scoped contribution | Implementer or producing desk | Correct that contribution, then reassemble and verify affected outcomes |
| Missing task, scope, dependency, test or assembly owner | Planner or scenario analyst as appropriate | Revise the existing map or plan, repeat planning review and reconcile affected tasks |
| Incompatible component contracts or missing design responsibility | Architect | Revise the design, independently review it, then revisit affected scenarios, plan and evidence |
| Missing use case, unreachable precondition or insufficient acceptance criterion | Use-case or acceptance author | Reopen affected Formalization work, reconcile, re-review, produce a new accepted baseline where authorized, then propagate |
| Product interpretation lost an already authorized outcome | Product owner or earlier Discovery desk | Restore intent from the original source and propagate from the first affected decision |
| Ambiguous original intent, new user scope, protected change or irreversible action requiring consent | Authorized human decision | Pause with the specific question, affected references, options and exact resume point. Resume once answered |

A local architecture amendment is adequate only when the governing accepted contract still holds and the responsible architect actually reviews the change. If a frozen contract is wrong, start a linked revision through its owning workshop under the applicable authority policy. For an unambiguous repair within authorization, complete the cross-workshop round trip automatically. A clarification record alone does not meet this requirement. Where a real authorization boundary applies, preserve it, prove the continuation after the decision and report the limitation.

Handle mixed findings deterministically. Preserve every open finding, choose the earliest necessary correction, re-evaluate dependent findings and record how each was resolved or superseded. Never discard a baseline objection because another finding can be handled locally. Reject malformed, stale or cross-project decisions safely.

### 7.2 Carry materials through a correction

Use existing records and identifiers first. Persist the origin, exact reviewed subject and revision, affected outcome and source, expected versus observed result, first unsupported link, responsible target, requested change, prior materials, outstanding findings, parent order or continuation, pass number, limit and resumption point. Keep references resolvable after worker exit and process restart.

1. Record the finding and stop affected downstream acceptance and scheduling before dispatching corrective work. Preserve unrelated work where safe.
2. Resolve previous material from the WorkplaceProductionRevision and the exact CandidateSet dictated by ADR-053. Distinguish the last accepted input from a later rejected draft. Give the owner both when useful, clearly labelled. Never resolve by "first accepted", global latest, a worker execution alone or an unverified workspace file.
3. Materialize the real previous documents, designs, maps, plans, proposed tickets, evidence and relevant source files. Create an editable successor initialized from prior work in the owner's authorized area. Other desks retain their own write boundaries. Prove with a preserved detail that the new worker can read and amend prior content. An empty template and a link to old material are insufficient.
4. Keep accepted history immutable. The owner can retain, edit, add and remove obsolete content in the new proposal. Record replacements and reasons. Bind independent review to that precise successor. A reviewer requests changes through the authorized channel.
5. Derive the affected downstream set from existing dependencies and changed obligations. Reuse only inputs whose validity is established. Mark obsolete checks, decisions and work visibly superseded. Where dependencies are uncertain, re-evaluate the affected branch conservatively and explain the choice.
6. Re-enter the normal forward flow with corrected references. Repeat the necessary reviews, freeze, planning, assembly and independent verification until the original failing observation is addressed. Preserve the original order lineage. Restarting the complete project from scratch fails this requirement.

Before board materialization, revise the proposal without creating tasks. After materialization, compute and review a change set against the active plan. Keep unchanged work and stable references where safe. Add new tasks, update eligible tasks, withdraw or supersede obsolete ones from the active board, repair dependencies and preserve history. Coordinate leased, running or completed work through the existing ownership mechanisms. Fence stale submissions so an old worker cannot certify the new candidate. Never physically erase earlier accepted evidence. Applying the same decision twice must not duplicate work.

### 7.3 Progress, termination and recovery

- Keep the default at **five substantive passes including the original** for a correction chain. Preserve existing smaller local retry limits. A local technical retry, process restart or duplicate event does not consume another substantive pass. A change of desk, work key or linked continuation cannot silently reset the same chain's limit.
- Persist the budget with the lineage. Reconcile existing pass-N semantics instead of running independent nested five-pass loops. Specify how multiple simultaneous findings share a round and how a genuinely separate issue is distinguished. Record which gaps were closed, remain or appeared on each pass.
- On pass five a valid approval may finish. An unresolved defect stops with the real target, original reason, current evidence, remaining gaps and next authorized action. Preserve an architecture or baseline reason even at exhaustion. No automatic sixth pass. Never auto-approve based on 95 percent coverage or the number of checked boxes.
- Distinguish paused awaiting authority, exhausted, recoverable technical interruption and accepted completion. Use the existing operator recovery path where suitable. Recovery must not perform an implicit approval.
- Make the transition durable and idempotent across a crash after the finding, after successor creation and after board reconciliation. Resume the exact outstanding work. Reject concurrent stale approvals. Use existing transaction and deduplication patterns.

## 8. Phase four — acceptance tests and falsification

Use isolated temporary stores, workspaces and deterministic workers. Exercise real materialization, production cells, tools or submission contracts, check providers, graph transitions, persistence and settlement. Simulate the worker responses at the provider boundary. Do not stub the routing or acceptance mechanism being tested. Use focused unit tests as well as integration tests. Mark precisely which assertions are structural, which depend on a scripted reviewer judgment and which are observed against an assembled fixture.

| ID | Required experiment | Passing observation |
| --- | --- | --- |
| T01 | All expected sources, UCs, ACs, assignments, owners and local tests are present. One necessary state has no supplier. | Detect the gap before freeze when visible there. A separately injected defective downstream plan also fails before materialization. Restoring the missing link admits the correct case. |
| T02 | A source success statement never became a UC or AC. Another broad source from the same document references every AC. | The exact omission is a reportable finding. Broad matches or remapping to unrelated ACs cannot clear it. |
| T03 | Valid external starting facts, two independent goals, one cross-UC handoff and a legitimate optional branch. | The good case passes without invented steps or forced links between independent goals. Removing a required branch fails the affected outcome. |
| T04 | Render an author, reviewer, same-subject resume, changed candidate, repair and next pass on one Workplace. | Correct assistance, tools, input versions, tracker and cursor each time. Prior files survive. Reviewer independence and read-only behavior hold. |
| T05 | First planning review requests a scenario correction, second approves. Repeat separately for a genuine architecture correction. | Exercise real pass keys, reviewCandidateSetRef or its successor, previousScenarioMap and previousPlan, editable revisions, new independent approval and exactly one current board. Verify that the architect actually received the design defect. |
| T06 | A verifier discovers that an already authorized user action was lost before the frozen baseline. | Automatic return to the correct Formalization owner, preserved old baseline, revised accepted successor, affected architecture and planning re-reviewed, updated work, successful re-verification and settlement. No operator action for an authorized repair. |
| T07 | The product desk omitted an explicit source outcome. Separately, Discovery lacks a real customer decision. | First case reaches the original responsible desk and comes forward. Second pauses with a precise question, restores prior materials after an authorized answer and continues. |
| T08 | Implementation owns individual parts but nobody can edit the assembly surface after they exist. | Scope issue reaches planning. Corrected authorized work assembles the parts. No broad write grant and no silent bypass. |
| T09 | Local tests pass and an entry-point test stops early. A real isolated assembled fixture cannot reach its promised result. | Independent whole-result check fails, blocks verified status and Delivery, identifies the missing handoff, then passes only for the repaired candidate. Reusing old evidence fails. |
| T10 | Market decision fixture with individually valid but incompatible populations. Replace with compatible evidence or an authorized justified reconciliation. | Reviewer can describe the mismatch, send it to the owner and accept the corrected result using the same generic mechanism. No new research engine or production workshop required. |
| T11 | Revise an already materialized board with one retained, one changed, one withdrawn and one new item. Include an active lease, a completed item and stale completion. | Correct dependencies and authorized scope, no duplicates, earlier history readable, unaffected work retained, obsolete completion ineffective. |
| T12 | Simulate redelivery and process restart at all three durable boundaries. Repeat through the supported continuation path. | One successor per correction, same remaining budget, correct effective source and scenario inputs, no double publication and no inherited stale approval. |
| T13 | Five unsuccessful substantive passes across different desks, mixed findings and an architecture defect on the last pass. Also approve a separate case on pass five. | No sixth pass. Exact unresolved target and grounds retained, no false success. Valid final approval succeeds. |
| T14 | Invalid target, foreign project, stale candidate, missing artifact, incompatible pin, unauthorized write and attempt to reopen a released record in place. | Each fails safely with an actionable reason. No cross-order reads, mutable history, accidental redeployment or silent data loss. |
| T15 | Enumerate every relevant graph node and role from the effective installed package. Inject an allowed finding or automatic failure at each applicable boundary. | Each maps to an exercised correction, local recovery or documented authority boundary with a tested resume path. Fail if a new relevant node is silently absent from the matrix. |
| T16 | Install into a clean temporary store and reopen a store with a prior pinned order. Inspect provider version, digest, active graph and materialized resources. | A new order sees the intended cards. Existing orders remain reproducible or take an explicit safe migration path. No accidental provider mismatch or fallback to old content. |

Include at least one full run from original request through accepted delivery and one full **late failure → upstream revision → forward replay → verified delivery** run. For the latter, retain evidence of the first failed observation, the exact changed artifact and the second observation. In a separate test force a semantically wrong approval with complete syntax. Document what mechanical checks still catch and what depends on human or model judgment. Do not claim deterministic semantic correctness from a scripted verdict.

Run the relevant existing suites and the new cases. Check package.json for current commands. In the isolated worktree start with TypeScript compilation and the focused test files. Then run npm run test:process-modules, npm run test:factory:ratchet and relevant architecture, contract, lifecycle and recovery tests. Check subprocess settings and temporary database paths before running suites. Record exact commands, counts, failures, skipped cases and reasons. Do not change global installation state or make unrelated failures disappear by weakening assertions.

## 9. Integration, review and completion report

Review the assembled diff against the actual installed workflow. Version changed package resources, provider contracts and bindings consistently with existing pinning rules. Preserve previous accepted work without adding a second permanent workflow. Check for dangling continuation edges, ineffective skill copies, stale hard-coded versions, unreachable repairs, mismatched role tools and resolver paths that terminate an otherwise repairable order.

Deliver the implementation and tests in the repository, a concise before/after routing matrix and a short evidence report. Include the following.

1. The earliest proven loss of meaning, the later missed opportunities to detect it, and the evidence for each. Separate observations from hypotheses.
2. The specific professional operations added to each changed desk. List desks and engine mechanisms deliberately left intact and why.
3. One end-to-end trace with real test artifact, candidate, review, pass, task and evidence references before and after correction. Show how prior material stayed readable and how the successor was editable.
4. A coverage table mapping T01–T16 and each graph boundary to a test and result. Distinguish a real executed return from a stop, a simulated reviewer decision and a static inspection.
5. The effective package versions, compatibility result, exact verification commands and remaining limitations. Name any route that still needs operator action and the authority or technical constraint behind it.

The work is complete when an intact example passes, a deceptively complete but disconnected example cannot be certified by the prescribed flow, and an authorized upstream correction can be made from a late failure without losing earlier work. If any part remains unproved, mark it explicitly incomplete. Do not launch the operator's epic.
