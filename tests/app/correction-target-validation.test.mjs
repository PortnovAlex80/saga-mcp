import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';

import { ORDER, REVISION_MODULE, WORKPLACE, definition, setup } from './helpers/correction-fixture.mjs';
import { canonicalJson, sha256Hex } from '../../dist/shared/canonical-json.js';
const ledger = await import('../../dist/app/correction-ledger.js');
const { prepareRevisionContinuation } = await import('../../dist/app/factory-revision-continuation.js');

// T14 — every unsafe request against the correction machinery fails with an
// actionable reason and leaves the durable state exactly as it was: an invalid
// target, a foreign project, a stale candidate, a missing artifact, an
// incompatible pin, an unauthorized write and an attempt to reopen a released
// record in place. No cross-order reads, no mutable history, no accidental
// redeployment, no silent data loss.

const finding = (db, parentId, overrides = {}) => ledger.recordCorrectionFinding(db, {
  orderRef: ORDER,
  lifecycleRunId: parentId,
  processRunId: 3,
  workplaceRef: WORKPLACE,
  origin: 'verifier',
  sourceRef: 'evidence:run-1',
  subject: { subjectRef: 'acceptance:AC-3', candidateSetRef: 'candidate-set/a1' },
  outcomeKey: 'result-b',
  expected: 'the receipt shows the paid order',
  observed: 'no receipt can be reached from the entry point',
  firstUnsupportedLink: 'result-b/b-open-report',
  owner: { stageId: 'stage-two', nodeId: 'model-use-cases' },
  requestedChange: 'supply the transition the receipt depends on',
  ...overrides,
}, { knownNodes: owner => owner.nodeId === 'model-use-cases' || owner.nodeId === 'write-cases' });

const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const correctionCounts = db => ({
  findings: count(db, 'factory_correction_findings'),
  resolutions: count(db, 'factory_correction_finding_resolutions'),
  questions: count(db, 'factory_correction_questions'),
  passes: count(db, 'factory_correction_passes'),
  authorizations: count(db, 'factory_continuation_authorizations'),
});

test('an invalid target is refused and nothing is recorded', () => {
  const db = new Database(':memory:');
  const { parentId } = setup(db);
  assert.throws(() => finding(db, parentId, { owner: { stageId: 'no-such-stage', nodeId: 'model-use-cases' } }), /CORRECTION_OWNER_STAGE_UNKNOWN: no-such-stage/);
  assert.throws(() => finding(db, parentId, { owner: { stageId: 'stage-two', nodeId: '../../etc/passwd' } }), /CORRECTION_OWNER_NODE_UNKNOWN/);
  assert.throws(() => finding(db, parentId, { owner: { stageId: 'stage-two', nodeId: 'a-task-id-42' } }), /CORRECTION_OWNER_NODE_UNKNOWN/);
  assert.deepEqual(correctionCounts(db), { findings: 0, resolutions: 0, questions: 0, passes: 0, authorizations: 0 });
});

test('a foreign project is refused at every boundary: finding, resolution, question, continuation', () => {
  const db = new Database(':memory:');
  const { parentId, lifecycleRuns } = setup(db);
  db.prepare("INSERT INTO projects (id,name,status) VALUES (2,'q','active')").run();
  db.prepare("INSERT INTO epics (id,project_id,name,status) VALUES (2,2,'f','planned')").run();
  const foreignDefinition = definition();
  const foreignInput = { source: 'foreign' };
  const foreign = lifecycleRuns.start({
    lifecycle: { name: 'three-stage', version: '1.0.0', displayName: 'x', description: 'x' },
    definitionSnapshot: canonicalJson(foreignDefinition), definitionHash: sha256Hex(foreignDefinition), entryStageId: 'stage-one',
    input: { schema: 'test.input.v1', payload: foreignInput, contentHash: sha256Hex(foreignInput) },
    invocationContext: { projectId: 2, epicId: 2, initiatedBy: 'operator', idempotencyKey: 'foreign' },
  }).record;
  db.prepare(`INSERT INTO factory_orders (order_ref,project_id,epic_id,source_kind,state) VALUES ('order:2',2,2,'idea_url','running')`).run();
  db.prepare(`INSERT INTO factory_order_runs (order_ref,ordinal,lifecycle_run_id,kind) VALUES ('order:2',0,?,'root')`).run(foreign.id);
  db.prepare(`INSERT INTO factory_process_runs (id,project_id,epic_id,module_name,module_version,module_ref_key,idempotency_key,executor_kind,input_schema,input_snapshot,input_hash,status,authority)
               VALUES (20,2,2,'test-module','1.0.0','test-module@1.0.0','foreign-20','generic-flow','s','{}','h','completed','test')`).run();
  db.prepare(`INSERT INTO factory_workplaces (workplace_ref,process_run_id,module_ref,production_cell_id,work_key,kanban_phase,loop_state,next_role,revision)
               VALUES ('workplace/20/test-module@1.0.0/cell-x/pass-1',20,'test-module@1.0.0','cell-x','pass-1','in_progress','verifying','author',1)`).run();
  const FOREIGN_WORKPLACE = 'workplace/20/test-module@1.0.0/cell-x/pass-1';

  const stored = finding(db, parentId);
  assert.throws(() => finding(db, parentId, { orderRef: 'order:2' }), /CORRECTION_ORDER_MISMATCH/);
  assert.throws(() => finding(db, parentId, { lifecycleRunId: foreign.id }), /CORRECTION_ORDER_MISMATCH/);
  assert.throws(() => finding(db, parentId, { processRunId: 20 }), /CORRECTION_PROCESS_RUN_FOREIGN/);
  assert.throws(() => finding(db, parentId, { workplaceRef: FOREIGN_WORKPLACE, processRunId: undefined }), /CORRECTION_SUBJECT_FOREIGN/);
  assert.throws(() => ledger.resolveCorrectionFinding(db, {
    findingRef: stored.finding_ref, status: 'resolved', resolutionRef: 'foreign-evidence', passNumber: 1, resolvedBy: { lifecycleRunId: foreign.id },
  }), /CORRECTION_RESOLUTION_UNAUTHORIZED/);

  const human = finding(db, parentId, {
    sourceRef: 'evidence:run-1#human', requiresHuman: true, question: 'Which population is the recommendation for?',
    owner: { stageId: 'stage-two', nodeId: 'write-cases' },
  });
  const questionRef = ledger.askHuman(db, { findingRef: human.finding_ref, lifecycleRunId: parentId, question: human.question, resumePoint: 'stage-two/write-cases' });
  // Reading another order's question through its ref is not possible, even with a valid ref.
  assert.throws(() => ledger.answerQuestion(db, { questionRef, orderRef: 'order:2', answer: 'x', actorId: 'operator' }), /CORRECTION_QUESTION_NOT_FOUND/);
  assert.equal(db.prepare('SELECT answer FROM factory_correction_questions WHERE question_ref=?').get(questionRef).answer, null);

  assert.throws(() => prepareRevisionContinuation(db, {
    orderRef: 'order:2', parentLifecycleRunId: parentId, actorId: 'engine', reason: 'r', stageOverrides: [],
  }), /REVISION_CONTINUATION_ORDER_MISMATCH/);

  // No cross-order reads: the foreign order sees none of this chain.
  assert.equal(ledger.readCorrectionChain(db, 'order:2'), null);
  assert.deepEqual(ledger.listCorrectionFindings(db, { chainId: 'chain:order:2' }), []);
  assert.deepEqual(correctionCounts(db), { findings: 2, resolutions: 0, questions: 1, passes: 1, authorizations: 0 });
});

test('a stale candidate and an incompatible pin are refused by name', () => {
  const db = new Database(':memory:');
  const { parentId } = setup(db);
  // A second sealed revision with its own author set becomes the accepted
  // material: the head names the exact set (ADR-053), never "the latest".
  db.prepare(`INSERT INTO factory_workplace_production_revisions
      (revision_ref,workplace_ref,parent_revision_ref,members,contributing_execution_refs,presenter_ref,material_digest,semantic_digest,sealed_at)
     VALUES ('revision-r2',?,'revision-r1','[]','[]','exec-2','md-2','sd-2','2027-01-02 00:00:00')`).run(WORKPLACE);
  db.prepare(`INSERT INTO factory_candidate_sets (candidate_set_ref,workplace_ref,production_revision_ref,role,candidate_set_digest,seal_receipt_ref,sealed_at)
     VALUES ('candidate-set/a2',?,'revision-r2','author','d-3','receipt-3','2027-01-02 00:00:00')`).run(WORKPLACE);
  // While the head names a1, the new set is not yet evidence of anything accepted.
  assert.throws(() => finding(db, parentId, { subject: { subjectRef: 'acceptance:AC-3', candidateSetRef: 'candidate-set/a2' } }), /CORRECTION_SUBJECT_STALE/);
  db.prepare(`UPDATE factory_accepted_authority_head SET accepted_author_candidate_set_ref='candidate-set/a2' WHERE workplace_ref=?`).run(WORKPLACE);
  // Incompatible pin: the finding names a set pinned to a revision the accepted head no longer names.
  assert.throws(() => finding(db, parentId), /CORRECTION_SUBJECT_STALE/);
  // The set the head names is accepted...
  const current = finding(db, parentId, { sourceRef: 'evidence:run-1#current', subject: { subjectRef: 'acceptance:AC-3', candidateSetRef: 'candidate-set/a2' } });
  assert.equal(JSON.parse(current.subject).candidateSetRef, 'candidate-set/a2');
  // ...until a newer accepted author set supersedes it.
  db.prepare(`UPDATE factory_accepted_authority_head SET accepted_author_candidate_set_ref='candidate-set/a9' WHERE workplace_ref=?`).run(WORKPLACE);
  assert.throws(() => finding(db, parentId, { sourceRef: 'evidence:run-1#late', subject: { subjectRef: 'acceptance:AC-3', candidateSetRef: 'candidate-set/a2' } }), /CORRECTION_SUBJECT_STALE/);
});

test('a missing artifact — unknown candidate set, unknown gate decision, absent subject — is refused', () => {
  const db = new Database(':memory:');
  const { parentId } = setup(db);
  assert.throws(() => finding(db, parentId, { subject: { subjectRef: 'x', candidateSetRef: 'candidate-set/missing' } }), /CORRECTION_SUBJECT_NOT_FOUND/);
  assert.throws(() => finding(db, parentId, { subject: { subjectRef: 'x', gateDecisionKey: 'decision:missing' } }), /CORRECTION_SUBJECT_NOT_FOUND/);
  assert.throws(() => finding(db, parentId, { subject: { subjectRef: 'x' } }), /CORRECTION_SUBJECT_REQUIRED/);
  // A real gate decision is a valid subject.
  db.prepare(`INSERT INTO factory_gate_decisions
      (decision_key,workplace_ref,gate_ref,gate_run_ref,gate_phase,transition_ref,subject_candidate_set_ref,verdict,
       check_plan_ref,check_plan_digest,decision_policy_ref,decision_policy_digest,installation_digest,decision_digest)
     VALUES ('decision:1',?,'gate:1','run:1','final','transition:1','candidate-set/a1','accepted',
       'plan:1','pd','policy:1','polld','inst','dd')`).run(WORKPLACE);
  const byDecision = finding(db, parentId, { subject: { subjectRef: 'workplace verdict', gateDecisionKey: 'decision:1' } });
  assert.ok(byDecision.finding_ref);
  // A gate decision of another workplace is not this finding's subject.
  db.prepare(`INSERT INTO factory_workplaces (workplace_ref,process_run_id,module_ref,production_cell_id,work_key,kanban_phase,loop_state,next_role,revision)
     VALUES ('workplace/3/test-module@1.0.0/cell-y/pass-1',3,'test-module@1.0.0','cell-y','pass-1','done','terminal','author',1)`).run();
  db.prepare(`INSERT INTO factory_gate_decisions
      (decision_key,workplace_ref,gate_ref,gate_run_ref,gate_phase,transition_ref,subject_candidate_set_ref,verdict,
       check_plan_ref,check_plan_digest,decision_policy_ref,decision_policy_digest,installation_digest,decision_digest)
     VALUES ('decision:2','workplace/3/test-module@1.0.0/cell-y/pass-1','gate:1','run:1','final','transition:1','candidate-set/a1','accepted',
       'plan:1','pd','policy:1','polld','inst','dd2')`).run();
  assert.throws(() => finding(db, parentId, { sourceRef: 'evidence:run-1#other', subject: { subjectRef: 'x', gateDecisionKey: 'decision:2' } }), /CORRECTION_SUBJECT_FOREIGN/);
});

test('released records are immutable in place; a reopen is an appended resolution', () => {
  const db = new Database(':memory:');
  const { parentId } = setup(db);
  const stored = finding(db, parentId);
  const chainId = stored.chain_id;
  for (const sql of [
    "UPDATE factory_correction_findings SET observed='rewritten'",
    'DELETE FROM factory_correction_findings',
    "UPDATE factory_correction_passes SET kind='revision'",
    'DELETE FROM factory_correction_passes',
    'UPDATE factory_correction_chains SET pass_limit=6',
    'DELETE FROM factory_correction_chains',
    "UPDATE factory_workplace_production_revisions SET material_digest='edited' WHERE revision_ref='revision-r1'",
    "DELETE FROM factory_workplace_production_revisions WHERE revision_ref='revision-r1'",
  ]) {
    assert.throws(() => db.exec(sql), /immutable|FOREIGN KEY/, sql);
  }
  const resolve = (status, resolutionRef, passNumber) => ledger.resolveCorrectionFinding(db, {
    findingRef: stored.finding_ref, status, resolutionRef, passNumber, resolvedBy: { lifecycleRunId: parentId },
  });
  resolve('resolved', 'candidate-set/a1', 1);
  assert.throws(() => db.exec("UPDATE factory_correction_finding_resolutions SET status='open'"), /immutable/);
  assert.equal(ledger.listCorrectionFindings(db, { chainId })[0].status, 'resolved');
  // Reopening never edits the resolution: a new row says so, the history stays.
  resolve('reopened', 're-check:after-revision', 1);
  assert.equal(ledger.listCorrectionFindings(db, { chainId })[0].status, 'open');
  assert.deepEqual(
    db.prepare('SELECT status,resolution_ref FROM factory_correction_finding_resolutions ORDER BY id').all(),
    [{ status: 'resolved', resolution_ref: 'candidate-set/a1' }, { status: 'reopened', resolution_ref: 're-check:after-revision' }],
  );
  // An answered question is released too.
  const human = finding(db, parentId, {
    sourceRef: 'evidence:run-1#human', requiresHuman: true, question: 'Which population?', owner: { stageId: 'stage-two', nodeId: 'write-cases' },
  });
  const questionRef = ledger.askHuman(db, { findingRef: human.finding_ref, lifecycleRunId: parentId, question: human.question, resumePoint: 'stage-two/write-cases' });
  assert.doesNotThrow(() => db.prepare("UPDATE factory_correction_questions SET options='[\"a\"]' WHERE question_ref=?").run(questionRef), 'an unanswered question may still be amended');
  ledger.answerQuestion(db, { questionRef, orderRef: ORDER, answer: 'EU', actorId: 'operator' });
  assert.throws(() => db.prepare("UPDATE factory_correction_questions SET answer='US' WHERE question_ref=?").run(questionRef), /immutable/);
  assert.throws(() => ledger.answerQuestion(db, { questionRef, orderRef: ORDER, answer: 'US', actorId: 'operator' }), /CORRECTION_QUESTION_ALREADY_ANSWERED/);
});

test('a continuation redeploys only the suffix: a prefix override is dropped and released rows are untouched', () => {
  const db = new Database(':memory:');
  const { parentId } = setup(db);
  const stored = finding(db, parentId);
  const before = Object.fromEntries(['factory_lifecycle_runs', 'factory_stage_runs', 'factory_process_runs', 'factory_workplaces',
    'factory_workplace_production_revisions', 'factory_candidate_sets', 'factory_accepted_authority_head']
    .map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
  const outcome = prepareRevisionContinuation(db, {
    orderRef: ORDER, parentLifecycleRunId: parentId, actorId: 'engine-correction-router', reason: 'return to the owner',
    stageOverrides: [
      // Prefix stages are inherited as accepted: an override there would be an accidental redeployment.
      { stageId: 'stage-one', moduleRef: REVISION_MODULE, additiveInputMapping: { revisionRequest: '$.continuation.externalBaseline.revision' } },
      { stageId: 'stage-two', moduleRef: REVISION_MODULE, additiveInputMapping: { revisionRequest: '$.continuation.externalBaseline.revision' } },
      { stageId: 'not-a-stage', moduleRef: REVISION_MODULE },
    ],
  });
  assert.equal(outcome.kind, 'continued');
  const childDefinition = JSON.parse(db.prepare('SELECT child_definition_snapshot FROM factory_continuation_authorizations WHERE authorization_ref=?')
    .get(outcome.authorizationRef).child_definition_snapshot);
  assert.deepEqual(childDefinition.stages.map(stage => stage.id), ['stage-two', 'stage-three']);
  assert.deepEqual(childDefinition.inheritedStages.map(stage => stage.id), ['stage-one']);
  assert.equal(childDefinition.stages[0].moduleRef.name, REVISION_MODULE.name);
  const parentRun = db.prepare('SELECT * FROM factory_lifecycle_runs WHERE id=?').get(parentId);
  assert.equal(parentRun.status, 'completed', 'the parent run is not reopened');
  for (const [table, rows] of Object.entries(before)) {
    if (table === 'factory_lifecycle_runs') {
      assert.deepEqual(db.prepare('SELECT * FROM factory_lifecycle_runs WHERE id=?').get(parentId), rows[0]);
      continue;
    }
    assert.deepEqual(db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(), rows, table);
  }
  // No silent data loss: the finding stays readable for the parent and travels to the child.
  assert.deepEqual(ledger.listCorrectionFindings(db, { lifecycleRunId: parentId }).map(f => f.finding_ref), [stored.finding_ref]);
  const childInput = JSON.parse(db.prepare('SELECT input_snapshot FROM factory_lifecycle_runs WHERE id=?').get(outcome.childLifecycleRunId).input_snapshot);
  assert.deepEqual(childInput.continuation.externalBaseline.revision.findings.map(f => f.findingRef), [stored.finding_ref]);
});
