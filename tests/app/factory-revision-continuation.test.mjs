import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';

const { SCHEMA_SQL } = await import('../../dist/schema.js');
const { canonicalJson, sha256Hex } = await import('../../dist/shared/canonical-json.js');
const { SqliteLifecycleRunRepository } = await import(
  '../../dist/process-modules/persistence/sqlite-lifecycle-run-repository.js'
);
const { SqliteLifecycleContinuationRepository } = await import(
  '../../dist/process-modules/persistence/sqlite-lifecycle-continuation-repository.js'
);
const ledger = await import('../../dist/app/correction-ledger.js');
const { prepareRevisionContinuation, correctionEvidencePort } = await import(
  '../../dist/app/factory-revision-continuation.js'
);

// Revision continuation: an order that stopped with `clarification-required`
// returns to the EARLIEST owner stage named by an open finding, as a linked
// child run with the accepted prefix inherited. Generic stages only.

const MODULE = { name: 'test-module', version: '1.0.0' };
const REVISION_MODULE = { name: 'test-module-revision', version: '1.0.0' };
const WORKPLACE = 'workplace/2/test-module@1.0.0/cell-x/pass-1';

function definition() {
  const stage = (id, outcomeRoutes) => ({
    id, displayName: id, moduleRef: MODULE,
    inputMapping: { inherited: '$.stages.stage-one.value' },
    outputMapping: { value: '$.processOutcome.value' },
    outcomeRoutes, entryConditions: [], exitConditions: [],
  });
  return {
    identity: { name: 'three-stage', version: '1.0.0', displayName: 'Three Stage', description: 'Revision fixture.' },
    entryStageId: 'stage-one',
    stages: [
      stage('stage-one', { done: { type: 'stage', stageId: 'stage-two' } }),
      stage('stage-two', { done: { type: 'stage', stageId: 'stage-three' } }),
      stage('stage-three', { done: { type: 'terminal', status: 'done' }, 'clarification-required': { type: 'terminal', status: 'clarification-required' } }),
    ],
  };
}

function setup() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA_SQL);
  db.prepare("INSERT INTO projects (id,name,status) VALUES (1,'p','active')").run();
  db.prepare("INSERT INTO epics (id,project_id,name,status) VALUES (1,1,'e','planned')").run();
  const lifecycleRuns = new SqliteLifecycleRunRepository(db);
  const value = definition();
  const input = { source: 'exact' };
  const parent = lifecycleRuns.start({
    lifecycle: value.identity,
    definitionSnapshot: canonicalJson(value),
    definitionHash: sha256Hex(value),
    entryStageId: value.entryStageId,
    input: { schema: 'test.input.v1', payload: input, contentHash: sha256Hex(input) },
    invocationContext: { projectId: 1, epicId: 1, initiatedBy: 'operator', idempotencyKey: 'parent' },
  }).record;
  const processInsert = db.prepare(
    `INSERT INTO factory_process_runs
      (id,project_id,epic_id,module_name,module_version,module_ref_key,
       idempotency_key,executor_kind,input_schema,input_snapshot,input_hash,
       status,local_outcome,authority,completed_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))`,
  );
  const outcomes = ['done', 'done', 'clarification-required'];
  outcomes.forEach((outcome, index) => processInsert.run(
    index + 1, 1, 1, 'test-module', '1.0.0', 'test-module@1.0.0',
    `stage-${index + 1}`, 'generic-flow', 'test.stage.v1', '{}', sha256Hex({}),
    'completed', outcome, 'test',
  ));
  const stageInsert = db.prepare(
    `INSERT INTO factory_stage_runs
      (id,lifecycle_run_id,ordinal,stage_id,attempt,module_name,module_version,
       module_ref_key,binding_snapshot,binding_hash,input_schema,input_snapshot,
       input_hash,status,process_run_id,local_outcome,authority,
       mapped_output_snapshot,result_snapshot,error,completed_at)
     VALUES (?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const stageIds = ['stage-one', 'stage-two', 'stage-three'];
  outcomes.forEach((outcome, index) => stageInsert.run(
    index + 1, parent.id, index, stageIds[index], 'test-module', '1.0.0',
    'test-module@1.0.0', '{}', sha256Hex({ binding: index + 1 }),
    'test.stage.v1', '{}', sha256Hex({}), 'completed', index + 1, outcome, 'test',
    canonicalJson({ value: `stage-${index + 1}` }), canonicalJson({ code: outcome }), null, `2026-01-01T00:00:0${index}Z`,
  ));
  db.prepare(
    `INSERT INTO factory_process_transitions
      (lifecycle_run_id,from_stage_run_id,transition_key,outcome,target_type,
       target_stage_id,to_stage_run_id,handoff_snapshot,handoff_hash,decision_hash)
     VALUES (?,1,'one-to-two','done','stage','stage-two',2,?,?,?)`,
  ).run(parent.id, canonicalJson({}), sha256Hex({ handoff: 1 }), sha256Hex({ decision: 1 }));
  db.prepare(
    `INSERT INTO factory_process_transitions
      (lifecycle_run_id,from_stage_run_id,transition_key,outcome,target_type,
       target_stage_id,to_stage_run_id,handoff_snapshot,handoff_hash,decision_hash)
     VALUES (?,2,'two-to-three','clarification-required','stage','stage-three',3,?,?,?)`,
  ).run(parent.id, canonicalJson({}), sha256Hex({ handoff: 2 }), sha256Hex({ decision: 2 }));
  db.prepare(
    `UPDATE factory_lifecycle_runs
        SET status='completed',current_stage_id=NULL,current_stage_run_id=NULL,
            terminal_status='clarification-required',version=7,error=NULL,completed_at=datetime('now')
      WHERE id=?`,
  ).run(parent.id);
  db.prepare(
    `INSERT INTO factory_orders (order_ref,project_id,epic_id,lifecycle_run_id,source_kind,state)
     VALUES ('order:1',1,1,?,'existing_project','completed')`,
  ).run(parent.id);
  db.prepare(
    `INSERT INTO factory_order_runs (order_ref,ordinal,lifecycle_run_id,kind) VALUES ('order:1',0,?,'root')`,
  ).run(parent.id);
  // A reviewed subject the finding can point at.
  db.prepare(
    `INSERT INTO factory_workplaces
      (workplace_ref,process_run_id,module_ref,production_cell_id,work_key,kanban_phase,loop_state,next_role,revision)
     VALUES (?,3,'test-module@1.0.0','cell-x','pass-1','done','terminal','author',5)`,
  ).run(WORKPLACE);
  db.prepare(
    `INSERT INTO factory_workplace_production_revisions
      (revision_ref,workplace_ref,members,contributing_execution_refs,presenter_ref,material_digest,semantic_digest,sealed_at)
     VALUES ('revision-r1',?,'[]','[]','exec-1','md-1','sd-1','2027-01-01 00:00:00')`,
  ).run(WORKPLACE);
  db.prepare(
    `INSERT INTO factory_candidate_sets (candidate_set_ref,workplace_ref,production_revision_ref,role,candidate_set_digest,seal_receipt_ref,sealed_at)
     VALUES ('candidate-set/a1',?,'revision-r1','author','d-1','receipt-1','2027-01-01 00:00:00')`,
  ).run(WORKPLACE);
  db.prepare(
    `INSERT INTO factory_accepted_authority_head (workplace_ref,accepted_author_candidate_set_ref,accepted_author_gate_decision_key,revision,recorded_at)
     VALUES (?,'candidate-set/a1','decision:1',5,'2027-01-01 00:00:00')`,
  ).run(WORKPLACE);
  return { db, parentId: parent.id, lifecycleRuns };
}

const finding = (db, parentId, overrides = {}) => ledger.recordCorrectionFinding(db, {
  orderRef: 'order:1',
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
});

const overrides = [{
  stageId: 'stage-two',
  moduleRef: REVISION_MODULE,
  additiveInputMapping: { revisionRequest: '$.continuation.externalBaseline.revision' },
}];

const prepare = (db, parentId) => prepareRevisionContinuation(db, {
  orderRef: 'order:1', parentLifecycleRunId: parentId, actorId: 'engine-correction-router',
  reason: 'authorized repair: return to the owner of the first unsupported link', stageOverrides: overrides,
});

test('without correction evidence the old eligibility is unchanged (a completed stop is not continuable)', () => {
  const { db, parentId, lifecycleRuns } = setup();
  const plain = new SqliteLifecycleContinuationRepository(db, lifecycleRuns);
  assert.throws(() => plain.authorize({
    orderRef: 'order:1', parentLifecycleRunId: parentId, resumeStageId: 'stage-two',
    expectedParentError: 'TERMINAL_OUTCOME:clarification-required', actorId: 'operator', reason: 'r',
  }), /CONTINUATION_PARENT_NOT_ELIGIBLE/);
  const withPort = new SqliteLifecycleContinuationRepository(db, lifecycleRuns, correctionEvidencePort(db));
  assert.throws(() => withPort.authorize({
    orderRef: 'order:1', parentLifecycleRunId: parentId, resumeStageId: 'stage-two',
    expectedParentError: 'TERMINAL_OUTCOME:clarification-required', actorId: 'operator', reason: 'r',
  }), /CONTINUATION_PARENT_NOT_ELIGIBLE/, 'no open finding → nothing to return to');
});

test('the earliest owner wins; the prefix is inherited, the owner stage is overridden, later findings travel along', () => {
  const { db, parentId } = setup();
  const later = finding(db, parentId, { sourceRef: 'evidence:plan', owner: { stageId: 'stage-three', nodeId: 'plan' } });
  const earliest = finding(db, parentId);
  const outcome = prepare(db, parentId);
  assert.equal(outcome.kind, 'continued');
  assert.equal(outcome.resumeStageId, 'stage-two');
  assert.equal(outcome.ownerNodeId, 'model-use-cases');
  assert.equal(outcome.passNumber, 2, 'pass 1 is the original; the return is the second substantive pass');
  const authorization = db.prepare('SELECT child_definition_snapshot,external_baseline_snapshot FROM factory_continuation_authorizations WHERE authorization_ref=?')
    .get(outcome.authorizationRef);
  const childDefinition = JSON.parse(authorization.child_definition_snapshot);
  assert.deepEqual(childDefinition.stages.map(stage => stage.id), ['stage-two', 'stage-three']);
  assert.deepEqual(childDefinition.inheritedStages.map(stage => stage.id), ['stage-one']);
  assert.equal(childDefinition.stages[0].moduleRef.name, REVISION_MODULE.name);
  assert.equal(childDefinition.stages[0].inputMapping.revisionRequest, '$.continuation.externalBaseline.revision');
  const baseline = JSON.parse(authorization.external_baseline_snapshot).revision;
  assert.equal(baseline.correctionChain.passNumber, 2);
  assert.equal(baseline.correctionChain.passLimit, 5);
  assert.deepEqual(baseline.findings.map(f => f.findingRef).sort(), [earliest.finding_ref, later.finding_ref].sort());
  assert.ok(baseline.findings.some(f => f.ownerNodeId === 'plan'), 'the later finding is not discarded');
  const child = db.prepare('SELECT current_stage_id,input_snapshot FROM factory_lifecycle_runs WHERE id=?').get(outcome.childLifecycleRunId);
  assert.equal(child.current_stage_id, 'stage-two');
  assert.equal(JSON.parse(child.input_snapshot).continuation.externalBaseline.revision.parentLifecycleRunId, parentId);
  const passes = db.prepare('SELECT pass_number,kind FROM factory_correction_passes WHERE chain_id=? ORDER BY pass_number').all(baseline.correctionChain.chainId);
  assert.deepEqual(passes, [{ pass_number: 1, kind: 'original' }, { pass_number: 2, kind: 'revision' }]);
});

test('redelivery and restart create one successor, consume once and add no pass (T12)', () => {
  const { db, parentId } = setup();
  finding(db, parentId);
  const first = prepare(db, parentId);
  const second = prepare(db, parentId);
  assert.equal(second.kind, 'continued');
  assert.equal(second.authorizationRef, first.authorizationRef);
  assert.equal(second.childLifecycleRunId, first.childLifecycleRunId);
  assert.equal(second.passNumber, first.passNumber);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_continuation_authorizations').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_order_runs').get().n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM factory_correction_passes WHERE kind='revision'").get().n, 1);
});

test('a finding that needs a human decision pauses with the question and resumes after the answer (T07)', () => {
  const { db, parentId } = setup();
  const human = finding(db, parentId, { requiresHuman: true, question: 'Which population is the recommendation for?' });
  const paused = prepare(db, parentId);
  assert.equal(paused.kind, 'paused-for-human');
  assert.equal(paused.questions.length, 1);
  assert.equal(paused.questions[0].findingRef, human.finding_ref);
  assert.equal(paused.questions[0].resumePoint, 'stage-two/model-use-cases');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_continuation_authorizations').get().n, 0, 'nothing is scheduled before the answer');
  assert.equal(prepare(db, parentId).kind, 'paused-for-human', 'asking again is idempotent');
  ledger.answerQuestion(db, { questionRef: paused.questions[0].questionRef, orderRef: 'order:1', answer: 'EU customers', actorId: 'operator' });
  const resumed = prepare(db, parentId);
  assert.equal(resumed.kind, 'continued');
  const baseline = JSON.parse(db.prepare('SELECT external_baseline_snapshot FROM factory_continuation_authorizations WHERE authorization_ref=?')
    .get(resumed.authorizationRef).external_baseline_snapshot).revision;
  assert.deepEqual(baseline.answers, [{ finding_ref: human.finding_ref, answer: 'EU customers' }]);
});

test('an unresolved defect stops at the pass limit with its target and grounds; there is no sixth pass (T13)', () => {
  const { db, parentId } = setup();
  finding(db, parentId);
  const chainId = ledger.ensureCorrectionChain(db, { orderRef: 'order:1', rootLifecycleRunId: parentId });
  for (const passNumber of [2, 3, 4, 5]) ledger.recordSubstantivePass(db, { chainId, passNumber, kind: 'planning', lifecycleRunId: parentId });
  const outcome = prepare(db, parentId);
  assert.equal(outcome.kind, 'exhausted');
  assert.equal(outcome.passLimit, 5);
  assert.deepEqual(outcome.target, { stageId: 'stage-two', nodeId: 'model-use-cases' });
  assert.equal(outcome.openFindings, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_continuation_authorizations').get().n, 0, 'no continuation is created past the limit');
  assert.equal(db.prepare('SELECT MAX(pass_number) AS n FROM factory_correction_passes').get().n, 5);
});

test('a target after the stop, outside the definition or from another project is refused', () => {
  const { db, parentId } = setup();
  assert.throws(() => finding(db, parentId, { owner: { stageId: 'no-such-stage', nodeId: 'x' } }), /CORRECTION_OWNER_STAGE_UNKNOWN/);
  finding(db, parentId, { owner: { stageId: 'stage-three', nodeId: 'plan' } });
  // The only open finding names the stage where the stop happened: resuming
  // there is an ordinary continuation of that stage, not a revision; without
  // a continuable outcome it is still refused.
  const continuations = new SqliteLifecycleContinuationRepository(db, new SqliteLifecycleRunRepository(db), correctionEvidencePort(db));
  assert.throws(() => continuations.authorize({
    orderRef: 'order:1', parentLifecycleRunId: parentId, resumeStageId: 'stage-one',
    expectedParentError: 'TERMINAL_OUTCOME:clarification-required', actorId: 'operator', reason: 'r',
  }), /CONTINUATION_PARENT_NOT_ELIGIBLE/);
  assert.equal(prepare(db, parentId).resumeStageId, 'stage-three');
});
