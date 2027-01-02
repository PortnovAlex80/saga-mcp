// Formalization REVISION module (technical cards §7 — the cross-workshop
// return): dispatch to the earliest owner node, warm start from the EXACT
// accepted subject, the review-boundary finding recorder, resolve-on-acceptance
// and the ledger boundary at freeze.

import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';

import { SCHEMA_SQL } from '../../../dist/schema.js';
import {
  FORMALIZATION_REVISION_DISPATCH_HANDLER_ID,
  formalizationRevisionProcessModule,
} from '../../../dist/process-modules/modules/formalization/formalization-revision-process-module.js';
import { validateProcessModuleDefinition } from '../../../dist/process-modules/application/validate-process-module.js';
import { formalizationRevisionPackageManifest } from '../../../dist/process-modules/modules/formalization/package/revision-manifest.js';
import { formalizationProcessModule } from '../../../dist/process-modules/modules/formalization/formalization-process-module.js';
import {
  createRevisionAcceptProductsEffect,
  createRevisionDispatchHandler,
  createRevisionFindingRecorderProvider,
  readRevisionRequest,
} from '../../../dist/modules/formalization/application/formalization-revision-installation.js';
import {
  correctionLedgerAdapter,
  createFreezeCorrectionFindingRecorder,
} from '../../../dist/modules/formalization/infrastructure/correction-ledger-adapter.js';
import {
  createFormalizationProductionCellKernelHandlers,
} from '../../../dist/modules/formalization/application/formalization-production-cell-installation.js';
import {
  listCorrectionFindings,
  readCorrectionChain,
} from '../../../dist/app/correction-ledger.js';
import { serializeWorkplaceRef } from '../../../dist/process-modules/domain/workplace/workplace-ref.js';
import { sha256Hex } from '../../../dist/shared/canonical-json.js';

const STAGES = ['idea-stage', 'solution-formalization', 'later-stage'];
const PARENT_LIFECYCLE_RUN = 1;
const PARENT_PROCESS_RUN = 10;
const CHILD_PROCESS_RUN = 20;
const CHILD_LIFECYCLE_RUN = 2;
const BASE_REF = 'solution-formalization@1.1.0';
const REVISION_REF = 'solution-formalization-revision@1.0.0';

// Workplaces are keyed by the BASE production cell id (`formalization-acceptance-contract`),
// while the owner order and the findings name the FLOW node (`define-acceptance-contract`).
// The module resolves one from the other through the installed base definition
// (src/modules/formalization/index.ts); the fixture resolves it the same way.
const CELL_ID_BY_NODE = new Map(
  formalizationProcessModule.flow.nodes
    .filter(node => node.kind === 'production-cell')
    .map(node => [node.id, node.cellDefinition.id]),
);
const cellIdOf = nodeId => {
  const id = CELL_ID_BY_NODE.get(nodeId);
  if (!id) throw new Error(`no base production cell for flow node ${nodeId}`);
  return id;
};
const ownerNodeIdOf = cellId => [...CELL_ID_BY_NODE].find(([, id]) => id === cellId)?.[0] ?? null;

function revisionRequest(overrides = {}) {
  return {
    parentLifecycleRunId: PARENT_LIFECYCLE_RUN,
    sourceStageId: 'solution-formalization',
    reason: 'reviewer finding',
    findings: [
      {
        findingRef: 'finding:acceptance-1',
        ownerStageId: 'solution-formalization',
        ownerNodeId: 'define-acceptance-contract',
        outcomeKey: 'checkout',
        expected: 'outcome checkout is reconstructable',
        observed: 'the criterion seeds an intermediate state',
        firstUnsupportedLink: 'checkout/pay',
        requestedChange: 'Specify the whole-result check for checkout',
        subjectRef: 'acceptance:checkout',
      },
      {
        findingRef: 'finding:product-1',
        ownerStageId: 'solution-formalization',
        ownerNodeId: 'define-product-contract',
        outcomeKey: 'checkout',
        expected: 'outcome checkout is reconstructable',
        observed: 'the PRD drops the second success statement',
        firstUnsupportedLink: null,
        requestedChange: 'Restore the dropped success statement',
        subjectRef: 'product:checkout',
      },
    ],
    answers: [],
    correctionChain: { chainId: 'chain:order-1', passNumber: 2, passLimit: 5 },
    ...overrides,
  };
}

function revisionInput(request = revisionRequest()) {
  return {
    schemaVersion: 'factory.formalization-case.v1',
    revisionRequest: request,
  };
}

/**
 * In-memory store with the full production schema plus the process/stage
 * tables the lifecycle persistence owns, one accepted parent desk (the
 * acceptance cell) and the correction chain rows.
 */
function makeFixture({ withParentDesk = true, desks = null } = {}) {
  const db = new Database(':memory:');
  db.exec(SCHEMA_SQL);
  db.exec(`
    CREATE TABLE factory_stage_runs (
      id INTEGER PRIMARY KEY, lifecycle_run_id INTEGER, process_run_id INTEGER,
      stage_id TEXT, attempt INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE factory_process_runs (id INTEGER PRIMARY KEY, input_snapshot TEXT);
  `);
  const definition = JSON.stringify({ stages: STAGES.map(id => ({ id })) });
  db.prepare('INSERT INTO projects (id,name) VALUES (1,?)').run('p1');
  db.prepare('INSERT INTO epics (id,project_id,name) VALUES (1,1,?)').run('e1');
  db.prepare(
    'INSERT INTO factory_orders (order_ref,project_id,epic_id,state,source_kind) VALUES (?,1,1,?,?)',
  ).run('order-1', 'running', 'idea_url');
  for (const [id, status] of [[PARENT_LIFECYCLE_RUN, 'completed'], [CHILD_LIFECYCLE_RUN, 'running']]) {
    db.prepare(
      `INSERT INTO factory_lifecycle_runs
         (id,lifecycle_name,lifecycle_version,lifecycle_ref_key,display_name,description,
          definition_snapshot,definition_hash,project_id,epic_id,initiated_by,idempotency_key,
          input_schema,input_snapshot,input_hash,status,entry_stage_id,version,started_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id, 'product-delivery', '1.0.0', 'pd', 'pd', 'd', definition, 'h',
      1, 1, 'tester', `k-${id}`, 'case.v1', '{}', 'ih', status, 'idea-stage', 1,
      '2027-01-01 00:00:00',
    );
  }
  db.prepare(
    'INSERT INTO factory_order_runs (order_ref,ordinal,lifecycle_run_id,kind) VALUES (?,?,?,?)',
  ).run('order-1', 0, PARENT_LIFECYCLE_RUN, 'root');
  db.prepare(
    'INSERT INTO factory_order_runs (order_ref,ordinal,lifecycle_run_id,kind,parent_lifecycle_run_id,continuation_ref) VALUES (?,?,?,?,?,?)',
  ).run('order-1', 1, CHILD_LIFECYCLE_RUN, 'continuation', PARENT_LIFECYCLE_RUN, 'cont:order-1');
  db.prepare(
    'INSERT INTO factory_stage_runs (id,lifecycle_run_id,process_run_id,stage_id) VALUES (?,?,?,?)',
  ).run(100, PARENT_LIFECYCLE_RUN, PARENT_PROCESS_RUN, 'solution-formalization');
  db.prepare(
    'INSERT INTO factory_stage_runs (id,lifecycle_run_id,process_run_id,stage_id) VALUES (?,?,?,?)',
  ).run(101, CHILD_LIFECYCLE_RUN, CHILD_PROCESS_RUN, 'solution-formalization');
  db.prepare('INSERT INTO factory_process_runs VALUES (?,?)')
    .run(PARENT_PROCESS_RUN, JSON.stringify({ schemaVersion: 'factory.formalization-case.v1' }));
  db.prepare('INSERT INTO factory_process_runs VALUES (?,?)')
    .run(CHILD_PROCESS_RUN, JSON.stringify(revisionInput()));

  if (withParentDesk) {
    for (const desk of desks ?? [defaultDesks]) desk(db);
  }
  const candidateSets = {
    read: ref => {
      const row = db.prepare(
        'SELECT candidate_set_ref,workplace_ref,production_revision_ref,role,subject_candidate_set_ref FROM factory_candidate_sets WHERE candidate_set_ref=?',
      ).get(ref);
      if (!row) return null;
      // Sealed revision members carry `product/<schemaId>/<ordinal>` keys and
      // string refs; the readers consume ProductRef objects.
      const members = (JSON.parse(sealedMembersOf(db, row.production_revision_ref) ?? '[]'))
        .map(member => {
          const decoded = /^product\/([^/]+)\/\d+$/.exec(member.memberKey ?? '');
          return {
            memberKey: member.memberKey,
            productRef: {
              schemaId: decoded ? decodeURIComponent(decoded[1]) : member.productRef,
              ref: member.productRef,
              digest: member.contentDigest,
            },
          };
        });
      return {
        candidateSetRef: row.candidate_set_ref,
        workplaceRef: deserialize(row.workplace_ref),
        productionRevisionRef: row.production_revision_ref,
        role: row.role,
        subjectCandidateSetRef: row.subject_candidate_set_ref,
        members,
      };
    },
  };
  return { db, candidateSets };
}

function deserialize(ref) {
  const parts = ref.split('/');
  return {
    processRunId: Number(parts[1]),
    moduleRef: parts[2],
    productionCellId: parts[3],
    workKey: parts.slice(4).join('/'),
  };
}

function sealedMembersOf(db, revisionRef) {
  const row = db.prepare(
    'SELECT members FROM factory_workplace_production_revisions WHERE revision_ref=?',
  ).get(revisionRef);
  return row?.members ?? null;
}

/** Accepted desks for every suffix cell: artifact ids 1..N, one per desk. */
function defaultDesks(db) {
  let artifactId = 0;
  for (const [nodeId, artifacts] of [
    ['define-product-contract', [['PRD', 'PRD', 'docs/formalization/PRD.md']]],
    ['model-use-cases', [['UC', 'UC-1', 'docs/formalization/UC-1.md']]],
    ['define-acceptance-contract', [['AC', 'AC-1', 'docs/formalization/AC-1.md']]],
    ['define-architecture-contract', [['SRS', 'SRS', 'docs/formalization/SRS.md']]],
    ['reconcile-what', []], // typed reconciliation product: no artifacts on the desk
  ]) {
    artifactId += 1;
    seedAcceptedDesk(db, {
      nodeId,
      candidateSetRef: `candidate-set/parent-${nodeId}`,
      artifacts: artifacts.map(([type, code, path]) => ({
        artifactId, type, code, path, contentHash: `hash-${artifactId}`,
      })),
    });
  }
}

function seedAcceptedDesk(db, { nodeId, candidateSetRef, artifacts }) {
  const workplace = serializeWorkplaceRef({
    processRunId: PARENT_PROCESS_RUN,
    moduleRef: BASE_REF,
    productionCellId: cellIdOf(nodeId),
    workKey: 'singleton',
  });
  for (const artifact of artifacts) {
    db.prepare('INSERT INTO artifacts (id,project_id,epic_id,type,code,title,path,status,content_hash,accepted_hash,drift_state) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(artifact.artifactId, 1, 1, artifact.type, artifact.code, artifact.code, artifact.path, 'accepted', artifact.contentHash, artifact.contentHash, 'clean');
  }
  const snapshot = {
    schemaVersion: 'factory.workplace-production-snapshot.v3',
    workplaceRef: workplace,
    expectedSchemaRef: 'factory.formalization-acceptance-bundle.v1',
    artifacts: artifacts.map(artifact => ({
      artifactId: artifact.artifactId,
      artifactType: artifact.type,
      artifactStatus: 'accepted',
      contentHash: artifact.contentHash,
    })),
    traces: [],
  };
  const digest = sha256Hex(snapshot);
  const schemaId = 'factory.formalization-acceptance-bundle.v1';
  db.prepare('INSERT INTO factory_sealed_product_materials (schema_id,content_digest,payload_snapshot,payload_hash) VALUES (?,?,?,?)')
    .run(schemaId, digest, JSON.stringify(snapshot), digest);
  db.prepare('INSERT INTO factory_sealed_product_aliases (product_ref,schema_id,content_digest) VALUES (?,?,?)')
    .run(`process-product:${nodeId}`, schemaId, digest);
  db.prepare(
    `INSERT INTO factory_workplaces
       (workplace_ref,process_run_id,module_ref,production_cell_id,work_key,kanban_phase,loop_state,next_role,revision)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(workplace, PARENT_PROCESS_RUN, BASE_REF, cellIdOf(nodeId), 'singleton', 'done', 'terminal', 'author', 1);
  db.prepare(
    `INSERT INTO factory_workplace_production_revisions
       (revision_ref,workplace_ref,members,contributing_execution_refs,presenter_ref,material_digest,semantic_digest,sealed_at)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(
    `revision-parent-${nodeId}`,
    workplace,
    JSON.stringify([{
      memberKey: `product/${schemaId}/0`,
      productRef: `process-product:${nodeId}`,
      contentDigest: digest,
    }]),
    '[]', 'exec-parent', 'md', 'sd', '2027-01-01 00:00:00',
  );
  db.prepare(
    `INSERT INTO factory_candidate_sets
       (candidate_set_ref,workplace_ref,production_revision_ref,role,candidate_set_digest,seal_receipt_ref,sealed_at)
     VALUES (?,?,?,?,?,?,?)`,
  ).run(candidateSetRef, workplace, `revision-parent-${nodeId}`, 'author', 'd', 'receipt', '2027-01-01 00:00:00');
  db.prepare(
    'INSERT INTO factory_accepted_authority_head (workplace_ref,accepted_author_candidate_set_ref,accepted_author_gate_decision_key,revision,recorded_at) VALUES (?,?,?,?,?)',
  ).run(workplace, candidateSetRef, `gate-${nodeId}`, 1, '2027-01-01 00:00:00');
}

// ---------------------------------------------------------------------------
// 1. The module validates.
// ---------------------------------------------------------------------------

test('the revision module validates with the dispatch entry and complete transitions', () => {
  const validation = validateProcessModuleDefinition(formalizationRevisionProcessModule);
  assert.equal(validation.valid, true, JSON.stringify(validation.errors));
  const flow = formalizationRevisionProcessModule.flow;
  assert.equal(flow.entryNodeId, 'dispatch-owner-node');
  for (const nodeId of ['define-product-contract', 'model-use-cases', 'define-acceptance-contract', 'define-architecture-contract', 'reconcile-what']) {
    assert.ok(
      flow.transitions.some(t => t.from === 'dispatch-owner-node' && t.to === nodeId
        && t.on === `domain.owner-${nodeId}`),
      `dispatch must route to ${nodeId}`,
    );
  }
});

test('the revision package manifest validates and pins dispatch plus trackers', () => {
  assert.ok(formalizationRevisionPackageManifest.resourceIndex
    .some(entry => entry.logicalId === 'formalization.revision.tracker.product'));
  assert.ok(formalizationRevisionPackageManifest.handlerRefs
    .some(ref => ref.logicalId === FORMALIZATION_REVISION_DISPATCH_HANDLER_ID));
});

// ---------------------------------------------------------------------------
// 2. Dispatch: earliest owner wins; unknown owners and missing input fail closed.
// ---------------------------------------------------------------------------

function dispatch({ ctx, runInput }) {
  const handler = createRevisionDispatchHandler({ db: ctx.db, candidateSets: ctx.candidateSets, productionCellIdOf: cellIdOf });
  return handler({
    processRunId: CHILD_PROCESS_RUN,
    epicId: 1,
    projectId: 1,
    frame: { runInput: runInput ?? revisionInput(), productions: {}, receipts: {} },
    heartbeat: () => {},
    initiatedBy: 'test',
    nodeProducts: {},
    node: { id: 'dispatch-owner-node' },
  });
}

test('dispatch routes to the EARLIEST owner node (product before acceptance)', () => {
  const ctx = makeFixture();
  const result = dispatch({ ctx, runInput: revisionInput() });
  assert.equal(result.event, 'owner-define-product-contract');
  const revision = result.production.bindings.revision;
  assert.equal(revision.ownerNodeId, 'define-product-contract');
  assert.equal(revision.passNumber, 2);
  assert.equal(revision.chainId, 'chain:order-1');
});

test('dispatch binds the EXACT accepted desk subjects for the whole suffix', () => {
  const ctx = makeFixture();
  const acceptanceOnly = revisionRequest({
    findings: [revisionRequest().findings[0]],
  });
  const result = dispatch({ ctx, runInput: revisionInput(acceptanceOnly) });
  assert.equal(result.event, 'owner-define-acceptance-contract');
  const desks = result.production.bindings.revision.desks;
  const acceptance = desks['define-acceptance-contract'];
  // The accepted authority head's EXACT set — never a reconstructed or latest one.
  assert.equal(acceptance.candidateSetRef, 'candidate-set/parent-define-acceptance-contract');
  assert.equal(acceptance.productionRevisionRef, 'revision-parent-define-acceptance-contract');
  assert.deepEqual(
    acceptance.artifacts.map(artifact => [artifact.artifactType, artifact.code, artifact.frozen]),
    [['AC', 'AC-1', false]],
  );
  // The suffix continues past the owner: architecture and reconcile desks follow.
  assert.ok(desks['define-architecture-contract']);
  assert.ok(desks['reconcile-what']);
  // Desks BEFORE the owner are not re-run and carry no warm-start subject.
  assert.equal(desks['define-product-contract'], undefined);
});

test('dispatch fails closed on an unknown owner node, missing request and empty findings', () => {
  const ctx = makeFixture();
  const unknown = dispatch({ ctx, runInput: revisionInput(revisionRequest({
    findings: [{
      findingRef: 'f', ownerStageId: 'solution-formalization', ownerNodeId: 'plan-task-graph',
      outcomeKey: null, expected: 'e', observed: 'o', firstUnsupportedLink: null,
      requestedChange: 'r', subjectRef: 's',
    }],
  })) });
  assert.equal(unknown.event, 'failed');
  assert.match(unknown.production.bindings.error, /FORMALIZATION_REVISION_OWNER_NODE_UNKNOWN: plan-task-graph/);

  const missing = dispatch({ ctx, runInput: {} });
  assert.match(missing.production.bindings.error, /FORMALIZATION_REVISION_REQUEST_MISSING/);

  const shape = dispatch({ ctx, runInput: { revisionRequest: { parentLifecycleRunId: 1, findings: [] } } });
  assert.match(shape.production.bindings.error, /FORMALIZATION_REVISION_REQUEST_INVALID/);

  const empty = dispatch({ ctx, runInput: revisionInput(revisionRequest({ findings: [] })) });
  assert.match(empty.production.bindings.error, /FORMALIZATION_REVISION_REQUEST_INVALID: findings/);
});

test('dispatch fails closed when a suffix desk has no accepted subject', () => {
  const ctx = makeFixture({ withParentDesk: false });
  const result = dispatch({ ctx });
  assert.equal(result.event, 'failed');
  assert.match(
    result.production.bindings.error,
    /FORMALIZATION_REVISION_SUBJECT_MISSING: define-product-contract/,
  );
});

// ---------------------------------------------------------------------------
// 3. Review finding recorder + supersede.
// ---------------------------------------------------------------------------

function reviewerFixture({ reviewedNode = 'model-use-cases', request } = {}) {
  const ctx = makeFixture();
  const { db } = ctx;
  const childWorkplace = serializeWorkplaceRef({
    processRunId: CHILD_PROCESS_RUN,
    moduleRef: REVISION_REF,
    productionCellId: cellIdOf(reviewedNode),
    workKey: 'singleton',
  });
  db.prepare(
    `INSERT INTO factory_workplaces
       (workplace_ref,process_run_id,module_ref,production_cell_id,work_key,kanban_phase,loop_state,next_role,revision)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(childWorkplace, CHILD_PROCESS_RUN, REVISION_REF, cellIdOf(reviewedNode), 'singleton', 'in_progress', 'verifying', 'author', 1);
  const verdict = {
    subject_candidate_set_ref: 'candidate-set/child-author',
    verdict: 'approved',
    findings: [],
    outcome_decisions: [{
      outcome_key: 'checkout',
      decision: 'missing-link',
      grounds: 'nothing produces the eligible order',
      owner: 'product:PRD',
      first_unsupported_link: 'checkout/pay',
    }],
  };
  db.exec(`
    CREATE TABLE IF NOT EXISTS factory_managed_node_submissions (
      id INTEGER PRIMARY KEY, schema_version TEXT,
      payload_snapshot TEXT, content_hash TEXT
    );
  `);
  const digest = sha256Hex(verdict);
  db.prepare('INSERT INTO factory_managed_node_submissions VALUES (1, ?, ?, ?)')
    .run('factory.review-verdict.v1', JSON.stringify(verdict), digest);
  // Revisions are immutable: seal with the FINAL members up front.
  db.prepare(
    `INSERT INTO factory_workplace_production_revisions
       (revision_ref,workplace_ref,members,contributing_execution_refs,presenter_ref,material_digest,semantic_digest,sealed_at)
     VALUES ('revision-child',?,?,?,?,?,?,?)`,
  ).run(childWorkplace, JSON.stringify([{
    memberKey: 'product/factory.review-verdict.v1/0',
    productRef: 'managed-node-submission:1',
    contentDigest: digest,
  }]), '[]', 'exec-child', 'md', 'sd', '2027-01-01 00:00:00');
  db.prepare(
    `INSERT INTO factory_candidate_sets
       (candidate_set_ref,workplace_ref,production_revision_ref,role,subject_candidate_set_ref,candidate_set_digest,seal_receipt_ref,sealed_at)
     VALUES ('candidate-set/child-author',?,?,?,?,?,?,?)`,
  ).run(childWorkplace, 'revision-child', 'author', null, 'd', 'receipt', '2027-01-01 00:00:00');
  db.prepare(
    `INSERT INTO factory_candidate_sets
       (candidate_set_ref,workplace_ref,production_revision_ref,role,subject_candidate_set_ref,candidate_set_digest,seal_receipt_ref,sealed_at)
     VALUES ('candidate-set/child-reviewer',?,?,?,?,?,?,?)`,
  ).run(childWorkplace, 'revision-child', 'reviewer', 'candidate-set/child-author', 'd', 'receipt', '2027-01-01 00:00:00');
  // Seed the request finding owned by product (same outcome) so supersession
  // has a target, and record it against the PARENT run like the ledger does.
  seedFinding(db, {
    findingRef: 'finding:product-1',
    lifecycleRunId: PARENT_LIFECYCLE_RUN,
    processRunId: PARENT_PROCESS_RUN,
    ownerNodeId: 'define-product-contract',
    outcomeKey: 'checkout',
  });
  const provider = createRevisionFindingRecorderProvider({
    db, candidateSets: ctx.candidateSets, ledger: correctionLedgerAdapter(),
  });
  return {
    db,
    run: () => provider.run({
      subjectCandidateSetRef: 'candidate-set/child-author',
      parameters: {
        processRunId: CHILD_PROCESS_RUN,
        reviewedNode,
        assessmentCandidateSetRefs: ['candidate-set/child-reviewer'],
      },
    }),
  };
}

function seedFinding(db, { findingRef, lifecycleRunId, processRunId, ownerNodeId, outcomeKey }) {
  db.prepare(
    `INSERT INTO factory_correction_findings
       (finding_ref,order_ref,lifecycle_run_id,process_run_id,workplace_ref,chain_id,pass_number,origin,
        source_ref,subject,outcome_key,expected,observed,first_unsupported_link,owner_stage_id,owner_node_id,
        requested_change,requires_human,question)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    findingRef, 'order-1', lifecycleRunId, processRunId, null, 'chain:order-1', 1, 'reviewer',
    'seed', JSON.stringify({ subjectRef: 'acceptance:checkout' }), outcomeKey,
    'expected', 'observed', null, 'solution-formalization', ownerNodeId,
    'requested', 0, null,
  );
}

test('the recorder records an EARLIER-owner missing-link decision and supersedes the replaced finding', () => {
  const { db, run } = reviewerFixture({ reviewedNode: 'model-use-cases' });
  const result = run();
  assert.equal(result.outcome, 'passed');
  const findings = listCorrectionFindings(db, { chainId: 'chain:order-1' });
  const recorded = findings.find(finding => finding.source_ref.startsWith('formalization-revision-review:'));
  assert.ok(recorded, 'the cross-desk finding must be durable');
  assert.equal(recorded.owner_stage_id, 'solution-formalization');
  assert.equal(recorded.owner_node_id, 'define-product-contract');
  assert.equal(recorded.origin, 'reviewer');
  assert.equal(recorded.first_unsupported_link, 'checkout/pay');
  // The replaced request finding is closed as superseded with the new ref.
  const superseded = findings.find(finding => finding.finding_ref === 'finding:product-1');
  assert.equal(superseded.status, 'superseded');
  // Idempotent: a redelivered review records nothing new.
  run();
  assert.equal(
    listCorrectionFindings(db, { chainId: 'chain:order-1' })
      .filter(finding => finding.source_ref.startsWith('formalization-revision-review:')).length,
    1,
  );
});

test('the recorder stays inside formalization: no finding for the reviewed node itself', () => {
  const { run } = reviewerFixture({ reviewedNode: 'define-product-contract' });
  const result = run();
  // No decision recorded → the provider answers the bare 'passed' string; the
  // verdict entry alone remains the decision authority.
  assert.equal(result, 'passed');
});

// ---------------------------------------------------------------------------
// 4. Resolve-on-acceptance.
// ---------------------------------------------------------------------------

test('the revision accept effect resolves the owned open findings against the accepted set', () => {
  const ctx = makeFixture();
  const { db } = ctx;
  for (const [ref, owner] of [
    ['finding:acceptance-1', 'define-acceptance-contract'],
    ['finding:product-1', 'define-product-contract'],
  ]) {
    seedFinding(db, {
      findingRef: ref, lifecycleRunId: PARENT_LIFECYCLE_RUN, processRunId: PARENT_PROCESS_RUN,
      ownerNodeId: owner, outcomeKey: 'checkout',
    });
  }
  const effect = createRevisionAcceptProductsEffect(db, {
    assertPersisted: () => {},
    readSealedProduct: () => ({}),
  }, correctionLedgerAdapter(), { ownerNodeIdOf });
  const authority = {
    workplaceRef: deserialize(serializeWorkplaceRef({
      processRunId: CHILD_PROCESS_RUN,
      moduleRef: REVISION_REF,
      productionCellId: cellIdOf('define-acceptance-contract'),
      workKey: 'singleton',
    })),
    candidateSetRef: 'candidate-set/child-accepted',
    productionRevisionRef: 'revision-child-2',
    acceptedProductRefs: [],
    productSchema: 'factory.formalization-acceptance-bundle.v1',
    gateDecisionKey: 'gate-child-1',
    productContractRef: null,
    acceptanceDigest: 'ad',
  };
  const outcome = effect.run({ authority });
  assert.equal(outcome, undefined);
  const findings = listCorrectionFindings(db, { chainId: 'chain:order-1' });
  assert.equal(findings.find(f => f.finding_ref === 'finding:acceptance-1').status, 'resolved');
  // The product finding is owned by a node that has not re-run yet: still open.
  assert.equal(findings.find(f => f.finding_ref === 'finding:product-1').status, 'open');
});

// ---------------------------------------------------------------------------
// 5. Ledger boundary at freeze.
// ---------------------------------------------------------------------------

function freezeFixture({ map, recorder = true }) {
  const base = makeFixture();
  const { db } = base;
  const recorded = [];
  const handlers = createFormalizationProductionCellKernelHandlers({
    graph: {
      readAcceptedArtifacts: () => ({
        prd: 2, frs: [10], nfrs: [], rules: [], ucs: [20], acs: [30], srs: null,
        outcomeMaps: [9],
      }),
      readArtifactsByIds: ids => ids.map(id => ({
        id, projectId: 1, epicId: 100,
        type: id === 30 ? 'AC' : id === 20 ? 'UC' : 'OTHER',
        code: id === 30 ? 'AC-1' : id === 20 ? 'UC-1' : `X-${id}`,
        status: 'accepted', contentHash: `hash-${id}`, acceptedHash: `hash-${id}`,
        driftState: 'clean', tags: [], metadata: {},
      })),
      readAcceptanceBaselineHash: () => ({ hash: 'baseline', clean: true, dirty: [] }),
      readOwningLifecycleRunId: () => CHILD_LIFECYCLE_RUN,
    },
    baselineRepository: {
      freeze: payload => ({
        record: { artifactRef: 'baseline:1', snapshotHash: 'snap', baselineHash: payload.baselineHash, payload },
        replayed: false,
      }),
    },
    solutionContractRepository: {},
    settlementPolicy: {},
    certificateRepository: {},
    readArtifactContent: () => JSON.stringify(map),
    readAcceptedSrsRevision: () => {
      throw new Error('not used by freeze');
    },
    readAcceptedOutcomeMap: () => ({ artifactId: 9, contentHash: 'map-hash', map, candidateSetRef: 'candidate-set/parent-define-acceptance-contract' }),
    ...(recorder ? {
      recordFreezeCorrectionFinding: createFreezeCorrectionFindingRecorder({ db }),
    } : {}),
  });
  const freeze = handlers['formalization-baseline-freezer'];
  const ctx = {
    projectId: 1,
    epicId: 100,
    processRunId: CHILD_PROCESS_RUN,
    input: { artifactRef: 'reconciliation:1', contentHash: 'c'.repeat(64) },
    frame: {
      runInput: revisionInput(),
      productions: {
        'define-acceptance-contract': {
          schema: 'factory.production-cell-output-manifest.v1',
          artifactRef: 'cell:1', contentHash: 'h',
          bindings: {
            final: true,
            items: [{
              accepted: true, id: 'i', workKey: 'singleton',
              workplaceRef: 'workplace/x', candidateSetRef: 'candidate-set/parent-define-acceptance-contract',
              execution: { intentId: 1, taskId: 1, executionRef: 'exec-1' }, products: [],
            }],
          },
        },
      },
      receipts: {},
    },
    heartbeat: () => {},
    initiatedBy: 'test',
    nodeProducts: {},
  };
  return { db, freeze, ctx, recorded };
}

function gapMap(gaps) {
  return {
    schemaVersion: 'factory.outcome-map.v1',
    parentArtifactId: 2,
    outcomes: [{
      key: 'checkout',
      source: { artifactId: 2, anchor: 'PRD:success-1', statement: 'A buyer completes checkout.' },
      beneficiary: 'buyer',
      start: { trigger: 'cart opened', authorizedInputs: ['cart non-empty'], assumptions: [] },
      progress: [{
        key: 'pay', useCaseCode: 'UC-1', actor: 'buyer',
        requires: [{ condition: 'cart non-empty', origin: 'authorized' }],
        produces: ['receipt'],
      }],
      finish: { observable: 'receipt shown', falsifiers: [] },
      wholeResultCheck: { entry: 'cart', setup: [], criticalHandoffs: [], expectedEnd: 'receipt' },
      atomicCriterionIds: [30],
    }],
    handoffs: [],
    unresolvedGaps: gaps,
  };
}

test('the freeze recorder maps every gap owner class to its exact node id', () => {
  const { db } = makeFixture();
  const record = createFreezeCorrectionFindingRecorder({ db });
  const sourceRef = 'formalization-freeze:unit';
  const cases = [
    ['product', 'define-product-contract'],
    ['use-case', 'model-use-cases'],
    ['acceptance', 'define-acceptance-contract'],
    ['architecture', 'define-architecture-contract'],
    ['human', 'define-product-contract'],
  ];
  cases.forEach(([owner], index) => {
    record({
      processRunId: CHILD_PROCESS_RUN,
      ownerNode: owner,
      outcomeKey: 'checkout',
      missing: `gap ${index + 1}`,
      requiresHuman: owner === 'human',
      question: owner === 'human' ? 'Q' : undefined,
      subjectCandidateSetRef: 'candidate-set/parent-define-acceptance-contract',
      sourceRef: `${sourceRef}:${index + 1}`,
    });
  });
  // A raw node id passes through; an unknown class is dropped by the mapping
  // (the freezer keeps its own fail-closed outcome regardless).
  record({
    processRunId: CHILD_PROCESS_RUN,
    ownerNode: 'define-product-contract',
    outcomeKey: 'checkout',
    missing: 'raw node id gap',
    requiresHuman: false,
    subjectCandidateSetRef: 'candidate-set/parent-define-acceptance-contract',
    sourceRef: `${sourceRef}:raw`,
  });
  record({
    processRunId: CHILD_PROCESS_RUN,
    ownerNode: 'someone-else',
    outcomeKey: 'checkout',
    missing: 'unmappable gap',
    requiresHuman: false,
    subjectCandidateSetRef: 'candidate-set/parent-define-acceptance-contract',
    sourceRef: `${sourceRef}:unknown`,
  });
  const findings = listCorrectionFindings(db, { chainId: 'chain:order-1' })
    .filter(finding => finding.source_ref.startsWith('formalization-freeze:unit'));
  const bySource = new Map(findings.map(finding => [finding.source_ref, finding]));
  cases.forEach(([owner, expectedNode], index) => {
    const finding = bySource.get(`${sourceRef}:${index + 1}`);
    assert.ok(finding, `owner ${owner} must record a finding`);
    assert.equal(finding.owner_node_id, expectedNode, `owner ${owner} maps to ${expectedNode}`);
  });
  const raw = bySource.get(`${sourceRef}:raw`);
  assert.ok(raw, 'a raw node id records verbatim');
  assert.equal(raw.owner_node_id, 'define-product-contract');
  assert.equal(
    bySource.get(`${sourceRef}:unknown`), undefined,
    'an unmappable owner records nothing',
  );
});

test('freeze records a desk-owned gap as a durable finding, then fails closed', () => {
  const { db, freeze, ctx } = freezeFixture({
    map: gapMap([{
      key: 'g-1', outcomeKey: 'checkout', missing: 'outcome checkout owns no accepted atomic criterion',
      owner: 'acceptance',
    }]),
  });
  const result = freeze(ctx);
  assert.equal(result.event, 'failed');
  const findings = listCorrectionFindings(db, { chainId: 'chain:order-1' });
  const recorded = findings.find(finding => finding.source_ref.startsWith('formalization-freeze:'));
  assert.ok(recorded, 'the gap must be durable');
  assert.equal(recorded.owner_node_id, 'define-acceptance-contract');
  assert.equal(recorded.requires_human, 0);
  assert.equal(recorded.subject, JSON.stringify({
    subjectRef: 'acceptance:checkout',
    candidateSetRef: 'candidate-set/parent-define-acceptance-contract',
  }));
});

test('freeze records a human-owned gap with the question, then pauses for the operator', () => {
  const { db, freeze, ctx } = freezeFixture({
    map: gapMap([{
      key: 'g-human', outcomeKey: 'checkout', missing: 'legal status of the provider',
      owner: 'human', question: 'Is the provider licensed?',
    }]),
  });
  const result = freeze(ctx);
  assert.equal(result.event, 'clarification-required');
  const findings = listCorrectionFindings(db, { chainId: 'chain:order-1' });
  const recorded = findings.find(finding => finding.source_ref.startsWith('formalization-freeze:'));
  assert.equal(recorded.requires_human, 1);
  assert.equal(recorded.question, 'Is the provider licensed?');
  assert.equal(recorded.owner_node_id, 'define-product-contract');
});

// ---------------------------------------------------------------------------
// 6. Request parsing shape.
// ---------------------------------------------------------------------------

test('the revision request parser accepts the continuation shape and rejects malformed input', () => {
  const parsed = readRevisionRequest(revisionInput());
  assert.equal(parsed.parentLifecycleRunId, PARENT_LIFECYCLE_RUN);
  assert.equal(parsed.findings[1].ownerNodeId, 'define-product-contract');
  assert.equal(parsed.correctionChain.passNumber, 2);
  assert.throws(() => readRevisionRequest({ revisionRequest: { findings: [] } }),
    /FORMALIZATION_REVISION_REQUEST_INVALID/);
  assert.equal(readRevisionRequest({}), null);
});
