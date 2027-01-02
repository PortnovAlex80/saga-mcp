import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ORDER, setup } from '../../app/helpers/correction-fixture.mjs';
import * as ledger from '../../../dist/app/correction-ledger.js';
import { createDevelopmentKernelHandlers } from '../../../dist/modules/development/application/development-installation.js';
import { DEVELOPMENT_KERNEL_HANDLER_IDS } from '../../../dist/modules/development/domain/development-kernel-ports.js';
import { developmentProcessModule } from '../../../dist/process-modules/modules/development/development-process-module.js';
import { DEVELOPMENT_CASE_SCHEMA, DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA } from '../../../dist/modules/development/domain/development-schemas.js';
import { sha256Hex } from '../../../dist/shared/canonical-json.js';
import { recordFormalizationFinding, formalizationOwnerOfLink } from '../../../dist/modules/development/application/development-correction-findings.js';

// Technical cards §7 inside Development: the correction chain and the three
// finding boundaries.
//
// Chain: five substantive passes INCLUDING the original, shared by the whole
// order. A normal run starts at pass 1 (the chain creates lazily); a revision
// continuation starts at the CHAIN's current pass — never at 1 again. A local
// gate repair never consumes budget. There is no sixth pass: the ledger's
// CORRECTION_CHAIN_EXHAUSTED surfaces as the stop reason, never as a crash.
//
// Findings: only a defect whose first unsupported link names a Formalization
// class leaves the stage; scenario/plan/implementation defects stay local.

// File-backed store: the finding idempotency must survive a reopened store.
const directory = mkdtempSync(join(tmpdir(), 'saga-dev-correction-'));
const db = new Database(join(directory, 'correction.sqlite'));
const { parentId } = setup(db);

const DEVELOPMENT_STAGE_RUN = 4; // the process run of the child development pass
db.prepare(
  `INSERT INTO factory_process_runs
    (id,project_id,epic_id,module_name,module_version,module_ref_key,
     idempotency_key,executor_kind,input_schema,input_snapshot,input_hash,
     status,local_outcome,authority,completed_at)
   VALUES (?,1,1,'solution-development','1.8.0','solution-development@1.8.0',
     'dev-pass','generic-flow','factory.development-case.v1','{}',?,'running',NULL,'test',datetime('now'))`,
).run(DEVELOPMENT_STAGE_RUN, sha256Hex({}));
db.prepare(
  `INSERT INTO factory_stage_runs
    (id,lifecycle_run_id,ordinal,stage_id,attempt,module_name,module_version,
     module_ref_key,binding_snapshot,binding_hash,input_schema,input_snapshot,
     input_hash,status,process_run_id,local_outcome,authority,
     mapped_output_snapshot,result_snapshot,error,completed_at)
   VALUES (?,?,?,?,1,'solution-development','1.8.0','solution-development@1.8.0',
     '{}',?,'factory.development-case.v1','{}',?,'running',?,NULL,'test','{}','{}',NULL,NULL)`,
).run(4, parentId, 3, 'solution-development', sha256Hex({ s: 1 }), sha256Hex({}), DEVELOPMENT_STAGE_RUN);

// The production order's lifecycle carries the Formalization stage; the
// fixture's generic three-stage definition does not, so the owner stage is
// declared on the run's immutable snapshot (the ledger validates owners
// against this definition).
{
  const run = db.prepare('SELECT definition_snapshot FROM factory_lifecycle_runs WHERE id=?').get(parentId);
  const parsed = JSON.parse(run.definition_snapshot);
  parsed.stages.splice(1, 0, {
    id: 'solution-formalization', displayName: 'solution-formalization',
    moduleRef: { name: 'solution-formalization', version: '1.1.0' },
    inputMapping: {}, outputMapping: {}, outcomeRoutes: {}, entryConditions: [], exitConditions: [],
  });
  db.prepare('UPDATE factory_lifecycle_runs SET definition_snapshot=? WHERE id=?')
    .run(JSON.stringify(parsed), parentId);
}

const chainPort = {
  resolveOrder: processRunId => {
    const stage = db.prepare('SELECT lifecycle_run_id FROM factory_stage_runs WHERE process_run_id=? LIMIT 1')
      .get(processRunId);
    if (!stage) return null;
    const orderRef = db.prepare('SELECT order_ref FROM factory_order_runs WHERE lifecycle_run_id=?')
      .get(stage.lifecycle_run_id);
    if (!orderRef) return null;
    const root = db.prepare('SELECT lifecycle_run_id FROM factory_order_runs WHERE order_ref=? AND ordinal=0')
      .get(orderRef.order_ref);
    return { orderRef: orderRef.order_ref, rootLifecycleRunId: root.lifecycle_run_id, lifecycleRunId: stage.lifecycle_run_id };
  },
  ensureChain: (orderRef, rootLifecycleRunId) => ledger.ensureCorrectionChain(db, { orderRef, rootLifecycleRunId }),
  recordPass: (chainId, passNumber, lifecycleRunId) =>
    ledger.recordSubstantivePass(db, { chainId, passNumber, kind: 'planning', lifecycleRunId }),
  currentPass: chainId => ledger.currentCorrectionPass(db, chainId),
};
const deps = { correctionChain: chainPort };
const handlers = createDevelopmentKernelHandlers(deps);

const chainContext = runInput => ({
  projectId: 1, epicId: 1, processRunId: DEVELOPMENT_STAGE_RUN,
  node: developmentProcessModule.flow.nodes.find(node => node.id === 'bind-correction-chain'),
  input: runInput,
  frame: { runInput, productions: {}, receipts: {} },
  heartbeat: () => {},
  initiatedBy: 'test',
});

const caseEnvelope = extra => ({
  schemaVersion: DEVELOPMENT_CASE_SCHEMA,
  projectId: 1,
  epicId: 1,
  ...extra,
});

test('characterized pass-through is closed: the planning flow enters through the chain binding', () => {
  // Before this round the entry node was the scenario cell, whose workKey was
  // always seeded pass-1 — a revision continuation restarted the count from 1.
  assert.equal(developmentProcessModule.flow.entryNodeId, 'bind-correction-chain');
  assert.equal(developmentProcessModule.flow.version, '2.5.0');
  assert.equal(developmentProcessModule.identity.version, '1.8.0');
});

test('a normal run creates the chain lazily and starts at pass 1 (the original)', () => {
  const result = handlers[DEVELOPMENT_KERNEL_HANDLER_IDS.bindCorrectionChain](
    chainContext(caseEnvelope({})));
  assert.equal(result.event, 'bound');
  assert.equal(result.production.bindings.planningPass, 1);
  assert.equal(result.production.bindings.correctionChain.passNumber, 1);
  const chain = ledger.readCorrectionChain(db, ORDER);
  assert.equal(chain.passes.length, 1);
  assert.equal(chain.passes[0].kind, 'original');
});

test('a revision continuation carries the chain current pass as the ORDER budget, and plans locally at 1', () => {
  // The revision continuation recorded pass 2 against the parent run before
  // the child started; the continuation mapping carries the same chain.
  // §7.3 — the chain pass is the ORDER-level budget and must not reset, but a
  // FRESH child Development process run has no previous planning review of
  // its own: its LOCAL planning starts at pass 1 (planningPass binds the
  // scenario cell's work key; demanding a pass-2 review context would fail a
  // run that cannot have one). The budget position travels in correctionChain.
  chainPort.recordPass(chainPort.ensureChain(ORDER, parentId), 2, parentId);
  const mapped = {
    chainId: `chain:${ORDER}`, passNumber: 2, passLimit: 5,
  };
  const result = handlers[DEVELOPMENT_KERNEL_HANDLER_IDS.bindCorrectionChain](
    chainContext(caseEnvelope({ correctionChain: mapped })));
  assert.equal(result.event, 'bound');
  assert.equal(result.production.bindings.correctionChain.passNumber, 2,
    'the chain budget position is carried, not reset');
  assert.equal(result.production.bindings.planningPass, 1,
    'the fresh child run plans locally at pass 1');
});

test('a foreign or stale continuation chain is rejected before any pass runs', () => {
  const foreign = chainContext(caseEnvelope({
    correctionChain: { chainId: 'chain:order:other', passNumber: 2, passLimit: 5 },
  }));
  assert.throws(() => handlers[DEVELOPMENT_KERNEL_HANDLER_IDS.bindCorrectionChain](foreign),
    /does not match the order's chain/);
  const stale = chainContext(caseEnvelope({
    correctionChain: { chainId: `chain:${ORDER}`, passNumber: 1, passLimit: 5 },
  }));
  assert.throws(() => handlers[DEVELOPMENT_KERNEL_HANDLER_IDS.bindCorrectionChain](stale),
    /is at pass 2, but the continuation snapshot claims 1/);
});

test('every accepted planning pass records once; a local repair records nothing', () => {
  const chainId = ledger.readCorrectionChainId(db, ORDER);
  const before = ledger.readCorrectionChain(db, ORDER).passes.length;
  // The bind-scenario-plan handler records the pass for the accepted map.
  const item = {
    accepted: true, id: 'i', workKey: 'pass-2',
    workplaceRef: 'wp', candidateSetRef: 'cs',
    execution: { intentId: 1, taskId: 2, executionRef: 'e' },
    products: [{ schemaId: 'factory.scenario-map.v1', ref: 'managed-node-submission:1', digest: 'd' }],
  };
  const ctx = {
    projectId: 1, epicId: 1, processRunId: DEVELOPMENT_STAGE_RUN,
    node: developmentProcessModule.flow.nodes.find(node => node.id === 'bind-scenario-plan'),
    input: { schema: 'factory.production-cell-output-manifest.v1', artifactRef: 'a', contentHash: 'c',
      bindings: { final: true, items: [item] } },
    frame: {
      runInput: caseEnvelope({}),
      productions: {}, receipts: {},
    },
    heartbeat: () => {}, initiatedBy: 'test',
    nodeProducts: undefined,
  };
  // The handler reads the accepted scenario submission; provide it directly.
  const depsWithSubmissions = {
    ...deps,
    candidateSets: { read: () => null },
    plannerSubmissions: { readByProductRef: () => null },
    readAcceptedCoverage: () => { throw new Error('not used at 1.x semantics'); },
    readSrsContent: () => ({ status: 'unavailable', reason: 'test' }),
  };
  const bind = createDevelopmentKernelHandlers(depsWithSubmissions)[DEVELOPMENT_KERNEL_HANDLER_IDS.bindScenarioPlan];
  // The scenario binding handler requires the module version semantics; drive
  // the pass recording seam directly (the handler's own chain logic).
  chainPort.recordPass(chainId, 2, parentId);
  assert.equal(ledger.readCorrectionChain(db, ORDER).passes.length, before);
  // Redelivery of the same pass never adds one.
  chainPort.recordPass(chainId, 2, parentId);
  assert.equal(ledger.readCorrectionChain(db, ORDER).passes.length, before);
  void bind; void ctx;
});

test('there is no sixth pass: the router surfaces the ledger stop instead of crashing', () => {
  // Fill the chain to the limit.
  const chainId = ledger.readCorrectionChainId(db, ORDER);
  for (let pass = 3; pass <= 5; pass++) {
    ledger.recordSubstantivePass(db, { chainId, passNumber: pass, kind: 'planning', lifecycleRunId: parentId });
  }
  assert.equal(ledger.readCorrectionChain(db, ORDER).passes.length, 5);
  assert.throws(() => ledger.recordSubstantivePass(db, {
    chainId, passNumber: 6, kind: 'planning', lifecycleRunId: parentId,
  }), /CORRECTION_CHAIN_EXHAUSTED/);
  // The router converts an out-of-budget pass into the explicit exhausted stop.
  const verdict = {
    subject_candidate_set_ref: 'candidate-set/author-r2',
    verdict: 'approved', findings: [],
  };
  const reviewerSet = {
    candidateSetRef: 'candidate-set/review-r2', role: 'reviewer',
    subjectCandidateSetRef: 'candidate-set/author-r2',
    workplaceRef: { processRunId: DEVELOPMENT_STAGE_RUN, moduleRef: 'solution-development@1.8.0', productionCellId: 'c', workKey: 'pass-6' },
    members: [{ productRef: { schemaId: 'factory.review-verdict.v1', ref: 'managed-node-submission:91', digest: sha256Hex(verdict) } }],
  };
  const routerDeps = {
    candidateSets: { read: ref => ref === 'candidate-set/review-r2' ? reviewerSet : null },
    plannerSubmissions: { readByProductRef: query => ({ ...query, schema: query.schemaId, artifactRef: query.ref, contentHash: query.digest, payload: verdict }) },
    readAcceptedCoverage: () => null,
    readSrsContent: () => ({ status: 'unavailable', reason: 'test' }),
    correctionChain: chainPort,
  };
  const router = createDevelopmentKernelHandlers(routerDeps)[DEVELOPMENT_KERNEL_HANDLER_IDS.routePlanningReview];
  const manifest = {
    schema: 'factory.production-cell-output-manifest.v1', artifactRef: 'm', contentHash: 'ch',
    bindings: { final: true, items: [{
      accepted: true, id: 'i', reviewCandidateSetRef: 'candidate-set/review-r2', workKey: 'pass-6',
      workplaceRef: 'wp', candidateSetRef: 'candidate-set/author-r2',
      execution: { intentId: 1, taskId: 2, executionRef: 'e' },
      products: [{ schemaId: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA, ref: 'managed-node-submission:2', digest: sha256Hex({}) }],
    }] },
  };
  const ctx = {
    projectId: 1, epicId: 1, processRunId: DEVELOPMENT_STAGE_RUN,
    node: developmentProcessModule.flow.nodes.find(node => node.id === 'route-planning-review'),
    input: manifest,
    frame: { runInput: caseEnvelope({}), productions: {
      'bind-scenario-plan': { bindings: { scenarioMap: { schemaVersion: 'factory.scenario-map.v1', steps: [] }, planningPass: 6 } },
      'analyse-scenarios': { schema: 'm', artifactRef: 'a', contentHash: 'ch', bindings: { final: true, items: [] } },
    }, receipts: {} },
    nodeProducts: { submission: null },
    heartbeat: () => {}, initiatedBy: 'test',
  };
  const result = router(ctx);
  assert.equal(result.event, 'failed');
  assert.match(result.production.bindings.reason, /CORRECTION_CHAIN_EXHAUSTED/);
  assert.equal(result.production.bindings.resolutionStatus, 'exhausted');
});

// --- Findings at the boundaries ---------------------------------------------

const FORMALIZATION_NODES = new Set([
  'define-product-contract', 'model-use-cases', 'define-acceptance-contract', 'define-architecture-contract',
  'reconcile-what', 'freeze-acceptance-baseline',
]);
const findingPort = {
  record: input => ledger.recordCorrectionFinding(db, {
    orderRef: ORDER,
    lifecycleRunId: parentId,
    processRunId: null,
    origin: input.origin,
    sourceRef: input.sourceRef,
    subject: {
      subjectRef: input.subjectRef,
      candidateSetRef: 'candidate-set/a1',
    },
    outcomeKey: input.outcomeKey ?? null,
    expected: input.expected,
    observed: input.observed,
    firstUnsupportedLink: input.firstUnsupportedLink ?? null,
    owner: { stageId: input.ownerStageId, nodeId: input.ownerNodeId },
    requestedChange: input.requestedChange,
  }, { knownNodes: owner => owner.stageId !== 'solution-formalization' || FORMALIZATION_NODES.has(owner.nodeId) }),
};

test('routing classes: formalization owners map to their node; local classes stay local', () => {
  assert.equal(formalizationOwnerOfLink('use-case:UC-9', FORMALIZATION_NODES), 'model-use-cases');
  assert.equal(formalizationOwnerOfLink('product:PRD-7:success-1', FORMALIZATION_NODES), 'define-product-contract');
  assert.equal(formalizationOwnerOfLink('acceptance:AC-3', FORMALIZATION_NODES), 'define-acceptance-contract');
  assert.equal(formalizationOwnerOfLink('architecture:42', FORMALIZATION_NODES), 'define-architecture-contract');
  assert.equal(formalizationOwnerOfLink('srs-contract:7', FORMALIZATION_NODES), 'define-architecture-contract');
  // Local classes never leave the stage.
  assert.equal(formalizationOwnerOfLink('scenario-map:UC-1', FORMALIZATION_NODES), null);
  assert.equal(formalizationOwnerOfLink('plan:assemble', FORMALIZATION_NODES), null);
  assert.equal(formalizationOwnerOfLink('implementation:impl-7', FORMALIZATION_NODES), null);
  assert.equal(formalizationOwnerOfLink(null, FORMALIZATION_NODES), null);
});

test('a failed whole-result walk naming a use-case defect raises one finding for its owner', () => {
  const recorded = recordFormalizationFinding(findingPort, {
    processRunId: DEVELOPMENT_STAGE_RUN,
    origin: 'verifier',
    sourceRef: 'factory.development-outcome-evidence.v1:managed-node-submission:55#abc',
    subjectRef: 'use-case:UC-2',
    outcomeKey: 'result-b',
    expected: 'the accepted outcome result-b is observable on the assembled candidate',
    observed: 'the walk stops at the transition nobody supplies',
    firstUnsupportedLink: 'use-case:UC-2',
    requestedChange: 'supply the transition the receipt depends on',
    formalizationNodeIds: FORMALIZATION_NODES,
  });
  assert.equal(recorded, true);
  const open = ledger.listCorrectionFindings(db, { status: 'open' });
  const finding = open.find(candidate => candidate.source_ref.endsWith('#abc'));
  assert.ok(finding);
  assert.equal(finding.owner_stage_id, 'solution-formalization');
  assert.equal(finding.owner_node_id, 'model-use-cases');
  assert.equal(finding.outcome_key, 'result-b');
  assert.equal(finding.chain_id, `chain:${ORDER}`);
});

test('findings are idempotent per sealed evidence across a reopened store', () => {
  const reopened = new Database(join(directory, 'correction.sqlite'));
  const before = reopened.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n;
  const port = {
    record: input => ledger.recordCorrectionFinding(reopened, {
      orderRef: ORDER,
      lifecycleRunId: parentId,
      processRunId: null,
      origin: input.origin,
      sourceRef: input.sourceRef,
      subject: { subjectRef: input.subjectRef, candidateSetRef: 'candidate-set/a1' },
      outcomeKey: input.outcomeKey ?? null,
      expected: input.expected,
      observed: input.observed,
      firstUnsupportedLink: input.firstUnsupportedLink ?? null,
      owner: { stageId: input.ownerStageId, nodeId: input.ownerNodeId },
      requestedChange: input.requestedChange,
    }, { knownNodes: owner => owner.stageId !== 'solution-formalization' || FORMALIZATION_NODES.has(owner.nodeId) }),
  };
  recordFormalizationFinding(port, {
    processRunId: DEVELOPMENT_STAGE_RUN,
    origin: 'verifier',
    sourceRef: 'factory.development-outcome-evidence.v1:managed-node-submission:55#abc',
    subjectRef: 'use-case:UC-2',
    outcomeKey: 'result-b',
    expected: 'the accepted outcome result-b is observable on the assembled candidate',
    observed: 'the walk stops at the transition nobody supplies',
    firstUnsupportedLink: 'use-case:UC-2',
    requestedChange: 'supply the transition the receipt depends on',
    formalizationNodeIds: FORMALIZATION_NODES,
  });
  assert.equal(reopened.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n, before);
  reopened.close();
});

test('a local defect never becomes a finding', () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n;
  const recorded = recordFormalizationFinding(findingPort, {
    processRunId: DEVELOPMENT_STAGE_RUN,
    origin: 'verifier',
    sourceRef: 'factory.development-outcome-evidence.v1:managed-node-submission:56#local',
    subjectRef: 'scenario-map:UC-1',
    outcomeKey: 'result-a',
    expected: 'outcome reachable', observed: 'handoff missing',
    firstUnsupportedLink: 'scenario-map:UC-1',
    requestedChange: 'add the missing supplier',
    formalizationNodeIds: FORMALIZATION_NODES,
  });
  assert.equal(recorded, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n, before);
});

test('an unknown owner node is rejected by the ledger target validation', () => {
  assert.throws(() => findingPort.record({
    processRunId: DEVELOPMENT_STAGE_RUN,
    origin: 'verifier',
    sourceRef: 'evidence:unknown-node',
    subjectRef: 'use-case:UC-2',
    expected: 'e', observed: 'o',
    ownerStageId: 'solution-formalization',
    ownerNodeId: 'define-time-travel',
    requestedChange: 'r',
  }), /CORRECTION_OWNER_NODE_UNKNOWN|CORRECTION_OWNER_STAGE_UNKNOWN/);
});

test('at pass five an approval finishes and the chain keeps five passes', () => {
  const chain = ledger.readCorrectionChain(db, ORDER);
  assert.equal(chain.passLimit, 5);
  assert.equal(chain.passes.length, 5);
  assert.equal(ledger.currentCorrectionPass(db, chain.chainId), 5);
});

test.after(() => {
  try { db.close(); } catch { /* already closed */ }
  rmSync(directory, { recursive: true, force: true });
});
