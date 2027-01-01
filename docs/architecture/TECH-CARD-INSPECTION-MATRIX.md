# Technical card inspection matrix — where the intended outcome is lost and who can fix it

**Status:** phase-one record for the technical-card and self-correction work
(assignment: `docs/plans/SAGA-TECHNICAL-CARDS-AND-SELF-CORRECTION.md`).
**Starting revision:** `60d5ddfb` (merge of `feature/herdr-worker-provider`
into `feature/saga6-tech-cards`), inspected at `product-discovery@3.0.2`,
`solution-formalization@1.0.0`, `solution-development@1.7.0`,
`delivery-release@1.0.0`.
**Machine-readable companion:** `tests/architecture/fixtures/correction-routing-matrix.mjs`
— test T15 (`tests/architecture/correction-routing-matrix.test.mjs`) enumerates
the effective graphs from `dist` and fails when a node or role has no row.
This document explains the rows; the fixture is the authority for coverage.

## 1. Method

Every production, review, verification, settlement and handoff step of the
installed modules — the four workshop graphs and the two supported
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

Observation versus hypothesis: the rows above are observed in code and in the
project 8 artifacts. That a worker *would* have produced a connected map if the
card had asked for it is a hypothesis and is not claimed.

## 3. What each desk can read, decide and write today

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
  certificate and nothing re-enters Formalization (explicit boundary).
- **Continuations** — a child lifecycle run from an accepted prefix for
  Development repair, verification-only repair and local release; operator
  initiated.
- **Operator recovery verbs** — `factory-start.ts` recoveries for lost
  launches, missing products, failed gate runs, paused submissions and worker
  loss; `resumeFromHuman` re-queues a desk but does not carry an answer.
- **Board revision** — none. Graphs are sealed once; a different graph for the
  same cell fails with `PRODUCTION_CELL_GRAPH_REPLAY_MISMATCH`; dependency rows
  are rebuilt from the sealed graph.

## 5. Required routes

The routing column of the fixture records `phase: 'today'` for every row.
Later phases replace `stop` boundaries with exercised routes and record the
test id that proves them; the boundary list in test T15 makes each replacement
visible. Rows that stay a boundary must carry a justified reason in this
document's next revision.

## 6. Coverage

T15 proves that every node and role of the installed graphs has a row and that
no stale row remains. T01–T16 of the assignment map to rows through the
`tests` field of each row.
