# Technical card inspection matrix — where the intended outcome is lost and who can fix it

**Status:** phase-one record for the technical-card and self-correction work
(assignment: `docs/plans/SAGA-TECHNICAL-CARDS-AND-SELF-CORRECTION.md`).
**Starting revision:** `60d5ddfb` (merge of `feature/herdr-worker-provider`
into `feature/saga6-tech-cards`), inspected at `product-discovery@3.0.2`,
`solution-formalization@1.0.0`, `solution-development@1.7.0`,
`delivery-release@1.0.0`. Sections 2–4 describe that phase-one state; the
routes that replaced its boundaries are listed in section 5 (updated at
`f41ac3c9`, installed versions `product-discovery@3.1.0`,
`solution-formalization@1.1.0`, `solution-development@1.8.0`,
`solution-formalization-revision@1.0.0`, `delivery-release@1.0.0`).
**Machine-readable companion:** `tests/architecture/fixtures/correction-routing-matrix.mjs`
— test T15 (`tests/architecture/correction-routing-matrix.test.mjs`) enumerates
the effective graphs from `dist` and fails when a node or role has no row.
This document explains the rows; the fixture is the authority for coverage.

## 1. Method

Every production, review, verification, settlement and handoff step of the
installed modules — the four workshop graphs, the correction revision graph
(`solution-formalization-revision`) and the two supported Development
continuation graphs — has one row with: desk, role, node, subject, tracker,
materialized goal, inputs (by state: missing / by reference / opened / required),
required professional operation, artifact or decision, gate, what can slip
through today, who can raise a finding, who owns the correction, the current
route, the required route, inherited material, invalidated dependents, restart
point, pass budget and test id. Rows were collected by reading the effective
package resources, the gate providers, the kernel handlers and the lifecycle;
nothing below is inferred from model telemetry.

Roles are `author` and, where a cell declares a review, `reviewer`. Fan-out
cells (`implement-work-items`, `verify-acceptance`) materialize one workplace
per item with the same role structure.

## 2. One outcome, traced in both directions

Outcome used throughout: *the player starts a new game, leaves the station,
flies, docks elsewhere, trades and saves* (project 8, Development 1.7.0;
synthetic equivalents are used in tests).

**Last artifact that still requires the complete result.** The Discovery
proposal and the brief/PRD success section. The PRD states the complete cycle
as one success statement and is read by the product author with the Discovery
proposal payload bound to its node input.

**First accepted artifact that can pass with a missing link.** The use-case
document at `model-use-cases`. Nine FRs became nine use cases; several actions
assume a docked state, others assume flight; no step is recorded as the
supplier of the transition between them. The author gate checks trace edges
(UC derived from PRD, UC covers FR) and the reviewer approved a document, not a
reconstruction. Every later desk inherited the gap:

| Boundary | Class of defect | Evidence |
| --- | --- | --- |
| `model-use-cases` author card | missing work instruction (no walk-forward, no reconstruction) and unsuitable output format (a UC has no field for precondition provenance or what a handoff transfers) | `saga-analyst/SKILL.md` derives UCs by covering FRs; one generic tracker step "Produce or update only the artifacts owned by this node" |
| `model-use-cases` gates | insufficient gate: edges and reverse coverage only | `formalization-contract-validator.ts` `findContractGap`, `formalization-contract-analysis.ts` |
| requirements reviewer | insufficient gate and scope conflict: inherits the author's tracker (one tracker file per workplace), no instruction to reconstruct without the author's claim, verdict carries no per-outcome decision | `pinned-workspace-materializer.ts` writes the tracker only if absent; `factory.review-verdict.v1` |
| `define-acceptance-contract` | missing instruction and format: no whole-result check; an AC may begin with an intermediate state already present | acceptance validator checks traces; AC template is G/W/T |
| `reconcile-what` | insufficient gate plus scope conflict: checks trace coverage only and cannot edit content, with no route to the owner | dimensions `product, useCases, acceptance`; `requireManagedProduction: false` |
| `freeze-acceptance-baseline`, `settle-formalization` | insufficient gate: freeze on drift and code uniqueness; settle on artifact presence | `formalization-production-cell-installation.ts` |
| `analyse-scenarios` | unsuitable format and insufficient gate: a step must carry ≥1 AC and every AC must have a step, so the map is per-AC by construction; a source is cleared by intersection with the document-wide AC pool | `scenario-map.ts:49,63-91`, `development-accepted-coverage.ts:92-110` |
| planning review | insufficient gate: the "full journey" is prose; no decision per outcome is required | `saga-planning-reviewer/SKILL.md:31-50`; verdict gate |
| `plan-task-graph` | missing instruction: no assembly owner or handoff supplier is required (in project 8 the planner happened to put the entry point in a last, dependent item — nothing guarantees it) | `saga-planner/SKILL.md`, `validateScenarioAssignments` |
| `verify-acceptance`, settlement | insufficient gate and routing failure: evidence proves shape and lineage, readiness proves runnability; `verified` needs only readiness; a failure ends in a terminal outcome | `development-check-providers.ts:1004-1006`, `development-settlement-policy.ts:1104-1127` |
| Development → Formalization | routing failure: baseline findings stop the order with a sealed request; there is no re-entry | `development-installation.ts:288-290`, `product-delivery-lifecycle.ts:418` |

The table is the phase-one record. The rows it calls insufficient gates are
now guarded (whole-result verification against the frozen tree, per-outcome
review decisions, plan refusals by name), and the last row's "no re-entry" is
superseded by the revision continuation (section 5); the evidence citations
refer to the phase-one code.

Observation versus hypothesis: the rows above are observed in code and in the
project 8 artifacts. That a worker *would* have produced a connected map if the
card had asked for it is a hypothesis and is not claimed.

## 3. What each desk can read, decide and write today

Phase-one table; the revision desks added later read, additionally, the
findings and answers addressed to them plus their exact accepted revision
(warm start), and write a new chained revision — see section 5.

| Desk | Reads to understand the whole | May decide or challenge | Writes |
| --- | --- | --- | --- |
| Discovery proposal worker | discovery case, source bytes | scope, recommendation | proposal, discovery doc |
| Discovery readiness advisor | exact accepted proposal | readiness verdict | assessment |
| Product author | FormalizationCase incl. Discovery proposal (unknowns, outcome) | product contract | brief, PRD, FR/NFR/RULE, traces |
| Use-case analyst | PRD and children via artifact tools (Discovery proposal not bound) | use cases | UC doc, UC artifacts, traces |
| Acceptance author | PRD, FR/NFR/RULE, UC | criteria | AC doc, AC artifacts, traces |
| Reconciler | all accepted WHAT, traces | trace gaps only | reconciliation product |
| Requirements reviewer | exact author CandidateSet | approve / changes | verdict |
| Architect, architecture reviewer | frozen baseline, PRD/UC/AC | SRS | SRS, verdict |
| Scenario analyst | DevelopmentCase, solution contract coverage sources, previous map/plan/feedback | scenario map | map |
| Planner, planning reviewer | DevelopmentCase, scenario map, SRS, amendments | plan / verdict | graph proposal, verdict |
| Implementation worker, code reviewer | cell input item, desk base, frozen inputs | owned scope | source change, verdict |
| Readiness certifier | frozen candidate | runnability | manifest |
| Verifier | frozen candidate, criterion, check plan | per-AC evidence | evidence |
| Delivery | certificate, bundle | release outcome | receipts |

## 4. Existing correction mechanisms and their boundaries

- **Desk-local repair** — `repair_required` returns work to the author or the
  reviewer of the same workplace with feedback; budget per recovery epoch
  (`maxAttempts`, `onExhausted: pause | requeue`).
- **Planning loop** — `scenario-revision` returns to `analyse-scenarios` and
  `architecture-revision-required` to the amendment desk; `pass-N` workplaces,
  `MAX_PLANNING_PASSES = 5`; the previous map and plan reach the next pass as
  route bindings and editable warm-start files. It works only before any task
  is materialized, and each pass is a fresh workplace with its own local budget.
- **Architecture amendment** — an append-only chain over the immutable SRS.
- **Baseline stop** — `requirements | acceptance | srs-contract` findings stop
  the order with `clarification-required`; the request is sealed in the
  certificate and nothing re-enters Formalization (explicit boundary). Since
  the technical-card round the same stop also seals a durable finding per
  Formalization-owned defect in the correction ledger
  (`development-installation.ts`, `stopForArchitectureReview` handler), and a
  declared stage override lets the engine hand the order back to the owner
  desk as a linked revision run — see section 5.
- **Correction chain** (`src/app/correction-ledger.ts`) — append-only
  findings, resolutions, passes and human questions per order lineage; five
  substantive passes including the original; the kernel node
  `bind-correction-chain` enters a run at the chain's current pass and emits
  `CORRECTION_CHAIN_EXHAUSTED` as the exhausted stop.
- **Revision continuation** (`solution-formalization-revision@1.0.0`,
  `src/app/factory-revision-continuation.ts`) — a child run that enters at the
  earliest owner node of a sealed finding; every suffix desk warm-starts from
  its exact accepted revision; resolve-on-acceptance closes findings against
  the owner's exact accepted candidate set. Declared in
  `tracker-view/product-delivery-composition.mjs`
  (`correction.revisionStageOverrides`); operator verb `factory.mjs revise`
  answers human questions and hands off.
- **Continuations** — a child lifecycle run from an accepted prefix for
  Development repair, verification-only repair and local release; operator
  initiated.
- **Operator recovery verbs** — `factory-start.ts` recoveries for lost
  launches, missing products, failed gate runs, paused submissions and worker
  loss; `resumeFromHuman` re-queues a desk but does not carry an answer.
- **Board revision** — none. Graphs are sealed once; a different graph for the
  same cell fails with `PRODUCTION_CELL_GRAPH_REPLAY_MISMATCH`; dependency rows
  are rebuilt from the sealed graph. (Deferred: T11.)

## 5. Phases of the routing column

The fixture's `phase` field records when a row's route was established. At the
phase-one record every row was `phase: 'today'`. Since then two new values
exist, and this section is the agreement between the document and the fixture:

- `added in 1.8.0` — rows of the Development graph introduced by the technical
  cards inside the existing module version: `bind-correction-chain` (chain
  budget binding, route `stop` on exhaustion) and `verify-outcomes` (executed
  whole-result authority per accepted outcome, route `stop`: failed executed
  journey settles `rework-required ['outcome-journey-failed']` naming the
  assembly owner; a technical failure must surface as `error`/`blocked`).
- `TZ phase 3 — revision continuation` — the whole
  `solution-formalization-revision` module: `dispatch-owner-node`
  (route `continuation`), the five owner desks with warm start and the finding
  recorder (route `local`), and its freeze / settle / outcome rows (route
  `terminal`, with findings sealed before any fail-closed outcome).

Rows that remain `phase: 'today'` keep their pre-existing route unchanged;
among them the explicit boundaries: the baseline stop itself (now with a
sealed finding and a declared continuation route, see section 4),
`resolve-task-graph` (no board revision, T11 deferred) and the Development
terminal outcomes (return to an upstream owner only via an operator-initiated
or finding-driven continuation). Where this document and the fixture
disagreed before this revision, the fixture was right and this section now
matches it: the previous text claimed every row was `phase: 'today'` and that
nothing re-enters Formalization.

## 6. Coverage

T15 proves that every node and role of the installed graphs has a row and that
no stale row remains. T01–T16 of the assignment map to rows through the
`tests` field of each row.
