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
import { DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA } from '../../../dist/modules/development/domain/development-schemas.js';
import { sha256Hex } from '../../../dist/shared/canonical-json.js';

// Technical cards §7.1 — a planning review that rejects a baseline must seal a
// durable finding that NAMES the result (outcome key), its source and the
// first unsupported transition. The structured source is the verdict's
// outcome_decisions[]: a free-form finding that restates a missing-link
// decision carries the decision's outcome key and exact link; a decision
// without a free-form finding still becomes one routable finding. The stop
// (architecture/baseline review) records exactly that — one finding per
// defect, idempotent per sealed review.

// File-backed store: the finding idempotency must survive a reopened store.
const directory = mkdtempSync(join(tmpdir(), 'saga-dev-findings-'));
const db = new Database(join(directory, 'findings.sqlite'));
const { parentId } = setup(db);

const DEVELOPMENT_STAGE_RUN = 4;
db.prepare(
  `INSERT INTO factory_process_runs
    (id,project_id,epic_id,module_name,module_version,module_ref_key,
     idempotency_key,executor_kind,input_schema,input_snapshot,input_hash,
     status,local_outcome,authority,completed_at)
   VALUES (?,1,1,'solution-development','1.8.0','solution-development@1.8.0',
     'dev-findings','generic-flow','factory.development-case.v1','{}',?,'running',NULL,'test',datetime('now'))`,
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

// The owner stage is declared on the run's immutable definition snapshot (the
// ledger validates finding owners against it).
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

const FORMALIZATION_NODES = new Set([
  'define-product-contract', 'model-use-cases', 'define-acceptance-contract', 'define-architecture-contract',
  'reconcile-what', 'freeze-acceptance-baseline',
]);
const recordedFindings = [];
const findingPort = {
  record: input => {
    recordedFindings.push(input);
    return ledger.recordCorrectionFinding(db, {
      orderRef: ORDER,
      lifecycleRunId: parentId,
      processRunId: null,
      origin: input.origin,
      sourceRef: input.sourceRef,
      subject: {
        subjectRef: input.subjectRef,
        candidateSetRef: input.candidateSetRef ?? 'candidate-set/a1',
      },
      outcomeKey: input.outcomeKey ?? null,
      expected: input.expected,
      observed: input.observed,
      firstUnsupportedLink: input.firstUnsupportedLink ?? null,
      owner: { stageId: input.ownerStageId, nodeId: input.ownerNodeId },
      requestedChange: input.requestedChange,
    }, { knownNodes: owner => owner.stageId !== 'solution-formalization' || FORMALIZATION_NODES.has(owner.nodeId) });
  },
};

const VERDICT_REF = { schemaId: 'factory.review-verdict.v1', ref: 'managed-node-submission:91', digest: '' };
const PROPOSAL_PAYLOAD = { schemaVersion: 'factory.development-task-graph-proposal.v1', items: [] };
const CASE = {
  schemaVersion: 'factory.development-case.v1', projectId: 1, epicId: 1, initiatedBy: 'test',
  formalizationCertificate: { decision: 'formalized', schema: 's', ref: 'r', hash: 'h1' },
  solutionContract: { schema: 's', ref: 'r', hash: 'h2' },
  acceptanceBaselineHash: 'h3', srs: { schema: 's', ref: 'r', hash: 'h4' },
  acceptanceCriteria: [], repositories: [], policy: { id: 'p', version: '1', contentHash: 'h5' },
};

/** The planning review router over a scripted verdict; returns the route production. */
function routeReview(verdictPayload) {
  const verdictWithDigest = { ...verdictPayload };
  VERDICT_REF.digest = sha256Hex(verdictPayload);
  const reviewerSet = {
    candidateSetRef: 'candidate-set/review-r2', role: 'reviewer',
    subjectCandidateSetRef: 'candidate-set/author-r2',
    workplaceRef: { processRunId: DEVELOPMENT_STAGE_RUN, moduleRef: 'solution-development@1.8.0', productionCellId: 'c', workKey: 'pass-1' },
    members: [{ productRef: VERDICT_REF }],
  };
  const deps = {
    candidateSets: { read: ref => ref === 'candidate-set/review-r2' ? reviewerSet : null },
    plannerSubmissions: { readByProductRef: query => ({ ...query, schema: query.schemaId, artifactRef: query.ref, contentHash: query.digest,
      payload: query.ref === VERDICT_REF.ref ? verdictPayload : PROPOSAL_PAYLOAD }) },
    readAcceptedCoverage: () => null,
    readSrsContent: () => ({ status: 'unavailable', reason: 'test' }),
    correctionChain: chainPort,
    recordCrossWorkshopFinding: findingPort,
    certificateRepository: { issue: command => ({ record: { id: 1, certificateHash: command.certificateHash } }) },
  };
  const handlers = createDevelopmentKernelHandlers(deps);
  const manifest = {
    schema: 'factory.production-cell-output-manifest.v1', artifactRef: 'm', contentHash: 'ch',
    bindings: { final: true, items: [{
      accepted: true, id: 'i', reviewCandidateSetRef: 'candidate-set/review-r2', workKey: 'pass-1',
      workplaceRef: 'wp', candidateSetRef: 'candidate-set/author-r2',
      execution: { intentId: 1, taskId: 2, executionRef: 'e' },
      products: [{ schemaId: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA, ref: 'managed-node-submission:2', digest: sha256Hex(PROPOSAL_PAYLOAD) }],
    }] },
  };
  const ctx = {
    projectId: 1, epicId: 1, processRunId: DEVELOPMENT_STAGE_RUN,
    node: developmentProcessModule.flow.nodes.find(node => node.id === 'route-planning-review'),
    input: manifest,
    frame: { runInput: CASE, productions: {
      'bind-scenario-plan': { bindings: { scenarioMap: { schemaVersion: 'factory.scenario-map.v1', steps: [] }, planningPass: 1 } },
      'analyse-scenarios': { schema: 'factory.production-cell-output-manifest.v1', artifactRef: 'a', contentHash: 'ch', bindings: { final: true, items: [{
        accepted: true, id: 's', workKey: 'pass-1', workplaceRef: 'wp', candidateSetRef: 'candidate-set/author-r2',
        execution: { intentId: 3, taskId: 4, executionRef: 'e2' },
        products: [{ schemaId: 'factory.scenario-map.v1', ref: 'managed-node-submission:3', digest: sha256Hex({}) }],
      }] } },
    }, receipts: {} },
    nodeProducts: { submission: { schema: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA, artifactRef: 'managed-node-submission:2', contentHash: sha256Hex(PROPOSAL_PAYLOAD), payload: PROPOSAL_PAYLOAD } },
    heartbeat: () => {}, initiatedBy: 'test',
  };
  const result = handlers[DEVELOPMENT_KERNEL_HANDLER_IDS.routePlanningReview](ctx);
  assert.equal(result.event, 'baseline-review-required',
    'an acceptance-class defect routes to the baseline stop');
  return result.production.bindings;
}

const MISSING_LINK_DECISION = {
  outcome_key: 'order-fulfilled', decision: 'missing-link', owner: 'acceptance',
  first_unsupported_link: 'acceptance:AC-2 → order-fulfilled: no confirmation is received',
  grounds: "reconstruction of 'order-fulfilled' fails its falsifier: AC-2 never states the confirmation lists every item",
};

test('a free-form finding that restates the missing-link decision carries the outcome key and the exact link', () => {
  const bindings = routeReview({
    subject_candidate_set_ref: 'candidate-set/author-r2',
    verdict: 'changes_requested',
    findings: [{ message: 'AC-2 states only that a confirmation is issued', severity: 'blocking', subjectRef: 'acceptance:AC-2' }],
    outcome_decisions: [MISSING_LINK_DECISION],
  });
  // One finding, not two: the decision does not duplicate its own restatement.
  assert.equal(bindings.reviewFeedback.length, 1, JSON.stringify(bindings.reviewFeedback));
  const [finding] = bindings.reviewFeedback;
  assert.equal(finding.subjectRef, 'acceptance:AC-2');
  assert.equal(finding.outcomeKey, 'order-fulfilled');
  assert.equal(finding.firstUnsupportedLink, 'acceptance:AC-2 → order-fulfilled: no confirmation is received');
});

test('a review that states ONLY the missing-link decision still produces one routable finding', () => {
  const bindings = routeReview({
    subject_candidate_set_ref: 'candidate-set/author-r2',
    verdict: 'changes_requested',
    findings: [],
    outcome_decisions: [MISSING_LINK_DECISION],
  });
  assert.equal(bindings.reviewFeedback.length, 1, JSON.stringify(bindings.reviewFeedback));
  const [finding] = bindings.reviewFeedback;
  assert.match(finding.subjectRef, /^acceptance:/, 'the synthesized subjectRef routes to the owner class');
  assert.equal(finding.outcomeKey, 'order-fulfilled');
  assert.equal(finding.firstUnsupportedLink, 'acceptance:AC-2 → order-fulfilled: no confirmation is received');
});

test('a decision without a named link falls back to the owner class over the affected outcome', () => {
  const bindings = routeReview({
    subject_candidate_set_ref: 'candidate-set/author-r2',
    verdict: 'changes_requested',
    findings: [],
    outcome_decisions: [{
      outcome_key: 'order-fulfilled', decision: 'missing-link', owner: 'acceptance',
      grounds: 'the accepted criteria cannot decide the outcome',
    }],
  });
  assert.equal(bindings.reviewFeedback.length, 1, JSON.stringify(bindings.reviewFeedback));
  const [finding] = bindings.reviewFeedback;
  assert.equal(finding.subjectRef, 'acceptance:order-fulfilled');
  assert.equal(finding.outcomeKey, 'order-fulfilled');
  assert.equal(finding.firstUnsupportedLink, undefined);
});

test('a PROSE link without a routing class is prefixed with the owner class so the finding still routes', () => {
  const bindings = routeReview({
    subject_candidate_set_ref: 'candidate-set/author-r2',
    verdict: 'changes_requested',
    findings: [],
    outcome_decisions: [{
      outcome_key: 'order-fulfilled', decision: 'missing-link', owner: 'acceptance',
      first_unsupported_link: 'AC-2 is weaker than the falsifier',
      grounds: 'reconstruction stops at the accepted criterion',
    }],
  });
  assert.equal(bindings.reviewFeedback.length, 1, JSON.stringify(bindings.reviewFeedback));
  const [finding] = bindings.reviewFeedback;
  assert.equal(finding.subjectRef, 'acceptance: AC-2 is weaker than the falsifier');
  assert.equal(finding.outcomeKey, 'order-fulfilled');
  assert.equal(finding.firstUnsupportedLink, 'AC-2 is weaker than the falsifier');
});

test('a prose-link decision finding is sealed for its owner desk with the exact prose link', () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n;
  const bindings = routeReview({
    subject_candidate_set_ref: 'candidate-set/author-r2',
    verdict: 'changes_requested',
    findings: [],
    outcome_decisions: [{
      outcome_key: 'order-fulfilled', decision: 'missing-link', owner: 'acceptance',
      first_unsupported_link: 'AC-2 is weaker than the falsifier',
      grounds: 'reconstruction stops at the accepted criterion',
    }],
  });
  runStop(bindings.reviewFeedback);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n, before + 1);
  const finding = db.prepare(
    "SELECT * FROM factory_correction_findings WHERE lifecycle_run_id=? AND outcome_key='order-fulfilled'"
    + " AND first_unsupported_link='AC-2 is weaker than the falsifier'").get(parentId);
  assert.ok(finding, 'the prose-link defect is sealed with the exact reviewer link');
  assert.equal(finding.owner_node_id, 'define-acceptance-contract', 'the subjectRef class routed the finding');
});

test('an approved verdict with a missing-link decision is routed as a change request, with the finding', () => {
  const bindings = routeReview({
    subject_candidate_set_ref: 'candidate-set/author-r2',
    verdict: 'approved',
    findings: [],
    outcome_decisions: [MISSING_LINK_DECISION],
  });
  assert.equal(bindings.reviewFeedback.length, 1, JSON.stringify(bindings.reviewFeedback));
  assert.equal(bindings.reviewFeedback[0].outcomeKey, 'order-fulfilled');
});

test('a free-form finding without a decision behind it keeps the subjectRef as its link', () => {
  const bindings = routeReview({
    subject_candidate_set_ref: 'candidate-set/author-r2',
    verdict: 'changes_requested',
    findings: [{ message: 'decision 3 names a module that does not exist', severity: 'blocking', subjectRef: 'architecture:DEC-3' }],
    outcome_decisions: [{
      outcome_key: 'other-outcome', decision: 'missing-link', owner: 'use-case',
      first_unsupported_link: 'use-case:UC-9', grounds: 'g',
    }],
  });
  const finding = bindings.reviewFeedback.find(entry => entry.subjectRef === 'architecture:DEC-3');
  assert.ok(finding, JSON.stringify(bindings.reviewFeedback));
  assert.equal(finding.outcomeKey, undefined, 'no decision restates this finding');
  assert.equal(finding.firstUnsupportedLink, undefined);
});

/** The baseline stop over an effective reviewFeedback; returns the sealed production bindings. */
function runStop(reviewFeedback) {
  const deps = {
    recordCrossWorkshopFinding: findingPort,
    certificateRepository: { issue: command => ({ record: { id: 1, certificateHash: command.certificateHash } }) },
  };
  const handlers = createDevelopmentKernelHandlers(deps);
  const ctx = {
    projectId: 1, epicId: 1, processRunId: DEVELOPMENT_STAGE_RUN,
    node: developmentProcessModule.flow.nodes.find(node => node.id === 'stop-for-architecture-review'),
    input: { bindings: {
      reason: 'Accepted baseline requires revision',
      planningPass: 2,
      srs: { schema: 's', ref: 'r', hash: 'h4' },
      solutionContract: { schema: 's', ref: 'r', hash: 'h2' },
      scenarioProductRef: { schemaId: 's', ref: 'scenario', digest: 'd1' },
      planProductRef: { schemaId: 's', ref: 'plan', digest: 'd2' },
      authorCandidateSetRef: 'candidate-set/a1',
      reviewCandidateSetRef: 'candidate-set/review-r2',
      reviewProductRef: { ...VERDICT_REF },
      reviewFeedback,
    } },
    frame: { runInput: CASE, productions: {}, receipts: {} },
    heartbeat: () => {}, initiatedBy: 'test',
  };
  const result = handlers[DEVELOPMENT_KERNEL_HANDLER_IDS.stopForArchitectureReview](ctx);
  assert.equal(result.event, 'clarification-required');
  return result.production.bindings;
}

test('a revision continuation binds the chain pass as the ORDER budget but plans LOCALLY at pass 1', () => {
  // The hand-off recorded pass 2 against the parent run before the child
  // started. A FRESH child Development run has no previous planning review in
  // its own process; its local planning starts at pass 1 while the
  // correctionChain binding carries the order-level budget (§7.3).
  chainPort.recordPass(chainPort.ensureChain(ORDER, parentId), 2, parentId);
  const handlers = createDevelopmentKernelHandlers({
    correctionChain: chainPort,
    candidateSets: { read: () => null },
    plannerSubmissions: { readByProductRef: () => null },
    readAcceptedCoverage: () => null,
    readSrsContent: () => ({ status: 'unavailable', reason: 'test' }),
  });
  const ctx = {
    projectId: 1, epicId: 1, processRunId: DEVELOPMENT_STAGE_RUN,
    node: developmentProcessModule.flow.nodes.find(node => node.id === 'bind-correction-chain'),
    input: CASE,
    frame: { runInput: CASE, productions: {}, receipts: {} },
    heartbeat: () => {}, initiatedBy: 'test',
  };
  const result = handlers[DEVELOPMENT_KERNEL_HANDLER_IDS.bindCorrectionChain](ctx);
  assert.equal(result.event, 'bound');
  assert.equal(result.production.bindings.planningPass, 1,
    'the fresh child run plans locally at pass 1');
  assert.equal(result.production.bindings.correctionChain.passNumber, 2,
    'the chain binding keeps the order-level budget position');
  assert.equal(result.production.bindings.correctionChain.passLimit, 5);
});

test('the baseline stop seals ONE durable finding with the outcome key, the exact link and the owner desk', () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n;
  const bindings = runStop([{
    message: 'AC-2 states only that a confirmation is issued',
    subjectRef: 'acceptance:AC-2',
    outcomeKey: 'order-fulfilled',
    firstUnsupportedLink: 'acceptance:AC-2 → order-fulfilled: no confirmation is received',
  }]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n, before + 1);
  assert.equal(recordedFindings.at(-1).outcomeKey, 'order-fulfilled');
  const finding = db.prepare(
    'SELECT * FROM factory_correction_findings WHERE lifecycle_run_id=? AND first_unsupported_link=?')
    .get(parentId, 'acceptance:AC-2 → order-fulfilled: no confirmation is received');
  assert.equal(finding.owner_stage_id, 'solution-formalization');
  assert.equal(finding.owner_node_id, 'define-acceptance-contract');
  assert.equal(finding.outcome_key, 'order-fulfilled');
  assert.equal(finding.first_unsupported_link, 'acceptance:AC-2 → order-fulfilled: no confirmation is received');
  assert.match(finding.observed, /AC-2 states only that a confirmation is issued/);
  assert.match(bindings.architectureRevisionRequest.reason, /Accepted baseline requires revision/);
});

test('the stop is idempotent per sealed review: a repeat records nothing new', () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n;
  runStop([{
    message: 'AC-2 states only that a confirmation is issued',
    subjectRef: 'acceptance:AC-2',
    outcomeKey: 'order-fulfilled',
    firstUnsupportedLink: 'acceptance:AC-2 → order-fulfilled: no confirmation is received',
  }]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n, before);
});

test('a decision-only finding is sealed by the stop with its routable link subject', () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n;
  const bindings = routeReview({
    subject_candidate_set_ref: 'candidate-set/author-r2',
    verdict: 'changes_requested',
    findings: [],
    outcome_decisions: [MISSING_LINK_DECISION],
  });
  runStop(bindings.reviewFeedback);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n, before + 1);
  const finding = db.prepare(
    "SELECT * FROM factory_correction_findings WHERE lifecycle_run_id=? AND outcome_key='order-fulfilled'"
    + " AND first_unsupported_link LIKE 'acceptance:AC-2 →%'").get(parentId);
  assert.ok(finding, 'the decision-only defect is sealed with its outcome key and link');
  assert.equal(finding.owner_node_id, 'define-acceptance-contract');
});

test('a free-form architecture finding keeps its subjectRef as the first unsupported link', () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n;
  runStop([{ message: 'decision 3 names a module that does not exist', subjectRef: 'architecture:DEC-3' }]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n, before + 1);
  const finding = db.prepare(
    "SELECT * FROM factory_correction_findings WHERE lifecycle_run_id=? AND owner_node_id='define-architecture-contract' ORDER BY rowid DESC").get(parentId);
  assert.ok(finding, 'the architecture defect still routes to the architecture desk');
  assert.equal(finding.first_unsupported_link, 'architecture:DEC-3');
});

test.after(() => {
  try { db.close(); } catch { /* already closed */ }
  rmSync(directory, { recursive: true, force: true });
});
