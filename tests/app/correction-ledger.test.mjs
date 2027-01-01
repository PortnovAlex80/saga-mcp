import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';

import { SCHEMA_SQL } from '../../dist/schema.js';
import {
  CORRECTION_PASS_LIMIT,
  answerQuestion,
  askHuman,
  earliestCorrection,
  ensureCorrectionChain,
  listCorrectionFindings,
  readCorrectionChain,
  recordCorrectionFinding,
  recordSubstantivePass,
  resolveCorrectionFinding,
} from '../../dist/app/correction-ledger.js';

// Correction ledger: durable findings with exact subjects, deterministic
// ordering of mixed findings, the five-pass chain budget (T13) and safe
// rejection of invalid, foreign and stale decisions (T14). Abstract names.

const STAGES = ['discover-stage', 'owner-stage', 'later-stage'];
const WORKPLACE = 'workplace/10/unit@1.0.0/cell-x/pass-1';

function fixture() {
  const db = new Database(':memory:');
  const definition = JSON.stringify({ stages: STAGES.map(id => ({ id })) });
  db.exec(SCHEMA_SQL);
  // Stage and process run tables belong to the process-module persistence in
  // production; the ledger only reads them.
  db.exec(`
    CREATE TABLE factory_stage_runs (id INTEGER PRIMARY KEY, lifecycle_run_id INTEGER, process_run_id INTEGER, stage_id TEXT);
    CREATE TABLE factory_process_runs (id INTEGER PRIMARY KEY);
    INSERT INTO factory_process_runs VALUES (10);
    INSERT INTO projects (id,name) VALUES (1,'p1'),(2,'p2');
    INSERT INTO epics (id,project_id,name) VALUES (1,1,'e1'),(2,2,'e2');
    INSERT INTO factory_orders (order_ref,project_id,epic_id,state,source_kind) VALUES ('order-1',1,1,'running','idea_url');
    INSERT INTO factory_orders (order_ref,project_id,epic_id,state,source_kind) VALUES ('order-foreign',2,2,'running','idea_url');
    INSERT INTO factory_lifecycle_runs
      (id,lifecycle_name,lifecycle_version,lifecycle_ref_key,display_name,description,definition_snapshot,definition_hash,
       project_id,epic_id,initiated_by,idempotency_key,input_schema,input_snapshot,input_hash,status,entry_stage_id,version,started_at)
      VALUES (1,'unit','1.0.0','unit','unit','u','${definition}','h',1,1,'tester','k-1','unit-case.v1','{}','ih','running','discover-stage',1,'2027-01-01 00:00:00');
    INSERT INTO factory_lifecycle_runs
      (id,lifecycle_name,lifecycle_version,lifecycle_ref_key,display_name,description,definition_snapshot,definition_hash,
       project_id,epic_id,initiated_by,idempotency_key,input_schema,input_snapshot,input_hash,status,entry_stage_id,version,started_at)
      VALUES (2,'unit','1.0.0','unit','unit','u','${definition}','h',2,2,'tester','k-2','unit-case.v1','{}','ih','running','discover-stage',1,'2027-01-01 00:00:00');
    INSERT INTO factory_order_runs (order_ref,ordinal,lifecycle_run_id,kind) VALUES ('order-1',0,1,'root'),('order-foreign',0,2,'root');
    INSERT INTO factory_stage_runs VALUES (100,1,10,'owner-stage');
    INSERT INTO factory_workplaces
      (workplace_ref,process_run_id,module_ref,production_cell_id,work_key,kanban_phase,loop_state,next_role,revision)
      VALUES ('${WORKPLACE}',10,'unit@1.0.0','cell-x','pass-1','in_progress','verifying','author',3);
    INSERT INTO factory_workplace_production_revisions
      (revision_ref,workplace_ref,members,contributing_execution_refs,presenter_ref,material_digest,semantic_digest,sealed_at)
      VALUES ('revision-r1','${WORKPLACE}','[]','[]','exec-1','md-1','sd-1','2027-01-01 00:00:00');
    INSERT INTO factory_candidate_sets (candidate_set_ref,workplace_ref,production_revision_ref,role,candidate_set_digest,seal_receipt_ref,sealed_at)
      VALUES ('candidate-set/a1','${WORKPLACE}','revision-r1','author','d-1','receipt-1','2027-01-01 00:00:00');
    INSERT INTO factory_candidate_sets (candidate_set_ref,workplace_ref,production_revision_ref,role,subject_candidate_set_ref,candidate_set_digest,seal_receipt_ref,sealed_at)
      VALUES ('candidate-set/r1','${WORKPLACE}','revision-r1','reviewer','candidate-set/a1','d-2','receipt-2','2027-01-01 00:00:00');
    INSERT INTO factory_accepted_authority_head (workplace_ref,accepted_author_candidate_set_ref,accepted_author_gate_decision_key,revision,recorded_at)
      VALUES ('${WORKPLACE}','candidate-set/a1','decision:1',3,'2027-01-01 00:00:00');
  `);
  return db;
}

const finding = (overrides = {}) => ({
  orderRef: 'order-1',
  lifecycleRunId: 1,
  processRunId: 10,
  workplaceRef: WORKPLACE,
  origin: 'reviewer',
  sourceRef: 'candidate-set/r1',
  subject: { subjectRef: 'acceptance:AC-3', candidateSetRef: 'candidate-set/r1' },
  outcomeKey: 'result-b',
  expected: 'the report reads completed transactions',
  observed: 'the report reads an order that nobody pays for',
  firstUnsupportedLink: 'result-b/b-open-report',
  owner: { stageId: 'owner-stage', nodeId: 'define-criteria' },
  requestedChange: 'add a criterion that starts from the authorized entry',
  ...overrides,
});

const db2 = db => db;
const knownNodes = owner => owner.nodeId === 'define-criteria' || owner.nodeId === 'write-cases';

test('a valid finding is durable, bound to its chain and idempotent', () => {
  const db = fixture();
  const first = recordCorrectionFinding(db, finding(), { knownNodes });
  assert.equal(first.chain_id, 'chain:order-1');
  assert.equal(first.pass_number, 1);
  assert.equal(first.process_run_id, 10);
  assert.equal(first.workplace_ref, WORKPLACE);
  assert.equal(recordCorrectionFinding(db, finding(), { knownNodes }).finding_ref, first.finding_ref);
  assert.equal(CORRECTION_PASS_LIMIT, 5);
  assert.throws(() => db.prepare('UPDATE factory_correction_findings SET expected=?').run('x'), /immutable/);
});

test('an invalid target, a foreign project and a stale subject are rejected safely (T14)', () => {
  const db = fixture();
  recordCorrectionFinding(db, finding(), { knownNodes });
  assert.throws(() => recordCorrectionFinding(db, finding({ owner: { stageId: 'no-such-stage', nodeId: 'define-criteria' } }), { knownNodes }), /CORRECTION_OWNER_STAGE_UNKNOWN/);
  assert.throws(() => recordCorrectionFinding(db, finding({ owner: { stageId: 'owner-stage', nodeId: '../../etc/passwd' } }), { knownNodes }), /CORRECTION_OWNER_NODE_UNKNOWN/);
  assert.throws(() => recordCorrectionFinding(db, finding({ orderRef: 'order-foreign' })), /CORRECTION_ORDER_MISMATCH/);
  assert.throws(() => recordCorrectionFinding(db, finding({ processRunId: 999 })), /CORRECTION_PROCESS_RUN_FOREIGN/);
  assert.throws(() => recordCorrectionFinding(db, finding({ subject: { subjectRef: 'x', candidateSetRef: 'candidate-set/missing' } })), /CORRECTION_SUBJECT_NOT_FOUND/);
  assert.throws(() => recordCorrectionFinding(db, finding({ subject: { subjectRef: 'x' } })), /CORRECTION_SUBJECT_REQUIRED/);
  // A newer accepted author set makes the reviewed subject stale evidence.
  db.prepare('UPDATE factory_accepted_authority_head SET accepted_author_candidate_set_ref=?').run('candidate-set/a2');
  assert.throws(() => recordCorrectionFinding(db, finding({ sourceRef: 'candidate-set/r2' })), /CORRECTION_SUBJECT_STALE/);
  assert.equal(listCorrectionFindings(db).length, 1, 'rejected findings leave nothing behind');
});

test('a finding that needs a human decision carries the precise question', () => {
  const db = fixture();
  assert.throws(() => recordCorrectionFinding(db, finding({ requiresHuman: true })), /CORRECTION_QUESTION_REQUIRED/);
  const stored = recordCorrectionFinding(db, finding({ requiresHuman: true, question: 'May the original name be used?' }));
  assert.equal(stored.requires_human, 1);
  assert.equal(stored.question, 'May the original name be used?');
});

test('five substantive passes including the original; no sixth; technical retries never count (T13)', () => {
  const db = fixture();
  const chainId = ensureCorrectionChain(db, { orderRef: 'order-1', rootLifecycleRunId: 1 });
  assert.equal(ensureCorrectionChain(db, { orderRef: 'order-1', rootLifecycleRunId: 1 }), chainId);
  // Pass 1 is the original, recorded with the chain.
  assert.equal(recordSubstantivePass(db, { chainId, passNumber: 1, kind: 'original', lifecycleRunId: 1 }), 1);
  assert.deepEqual(
    [2, 3, 4, 5].map(n => recordSubstantivePass(db, { chainId, passNumber: n, kind: 'planning', lifecycleRunId: 1 })),
    [2, 3, 4, 5],
  );
  assert.throws(() => recordSubstantivePass(db, { chainId, passNumber: 6, kind: 'revision', lifecycleRunId: 2 }), /CORRECTION_CHAIN_EXHAUSTED/);
  // Redelivery of a recorded pass is idempotent and adds nothing; a gap is refused.
  assert.equal(recordSubstantivePass(db, { chainId, passNumber: 5, kind: 'planning', lifecycleRunId: 1 }), 5);
  assert.throws(() => recordSubstantivePass(db, { chainId, passNumber: 7, kind: 'planning', lifecycleRunId: 1 }), /CORRECTION_CHAIN_EXHAUSTED/);
  assert.equal(readCorrectionChain(db, 'order-1').passes.length, 5);
  const late = fixture();
  assert.throws(() => recordSubstantivePass(db2(late), { chainId: ensureCorrectionChain(late, { orderRef: 'order-1', rootLifecycleRunId: 1 }), passNumber: 3, kind: 'planning', lifecycleRunId: 1 }), /CORRECTION_PASS_OUT_OF_ORDER/);
});

test('mixed findings: the earliest necessary correction wins, the rest stay open, a human question is answered first', () => {
  const db = fixture();
  const later = recordCorrectionFinding(db, finding({ sourceRef: 'candidate-set/r1#later', owner: { stageId: 'later-stage', nodeId: 'z-node' } }), { knownNodes: () => true });
  const earlier = recordCorrectionFinding(db, finding({ sourceRef: 'candidate-set/r1#earlier', owner: { stageId: 'owner-stage', nodeId: 'define-criteria' } }), { knownNodes });
  const sameStageOtherNode = recordCorrectionFinding(db, finding({ sourceRef: 'candidate-set/r1#cases', owner: { stageId: 'owner-stage', nodeId: 'write-cases' } }), { knownNodes });
  const open = listCorrectionFindings(db, { status: 'open' });
  assert.equal(open.length, 3);
  assert.equal(earliestCorrection([...open].reverse(), STAGES).finding_ref, earlier.finding_ref, 'ordering does not depend on row order');
  assert.equal(earliestCorrection(open.filter(f => f.finding_ref !== earlier.finding_ref), STAGES).finding_ref, sameStageOtherNode.finding_ref);

  // Resolving the earliest leaves the others open; a superseded finding closes.
  resolveCorrectionFinding(db, { findingRef: earlier.finding_ref, status: 'resolved', resolutionRef: 'candidate-set/a2', passNumber: 2, resolvedBy: { lifecycleRunId: 1 } });
  resolveCorrectionFinding(db, { findingRef: earlier.finding_ref, status: 'resolved', resolutionRef: 'candidate-set/a2', passNumber: 2, resolvedBy: { lifecycleRunId: 1 } });
  const after = listCorrectionFindings(db, { status: 'open' });
  assert.deepEqual(after.map(f => f.finding_ref), [sameStageOtherNode.finding_ref, later.finding_ref]);
  assert.equal(earliestCorrection(after, STAGES).finding_ref, sameStageOtherNode.finding_ref);

  const human = recordCorrectionFinding(db, finding({
    sourceRef: 'candidate-set/r1#human', owner: { stageId: 'later-stage', nodeId: 'z-node' },
    requiresHuman: true, question: 'Which population is the recommendation for?',
  }), { knownNodes: () => true });
  const questionRef = askHuman(db, { findingRef: human.finding_ref, lifecycleRunId: 1, question: human.question, options: ['EU', 'US'], resumePoint: 'owner-stage/define-criteria' });
  assert.equal(earliestCorrection(listCorrectionFindings(db, { status: 'open' }), STAGES).finding_ref, human.finding_ref);
  assert.deepEqual(answerQuestion(db, { questionRef, orderRef: 'order-1', answer: 'EU', actorId: 'operator' }), { findingRef: human.finding_ref, resumePoint: 'owner-stage/define-criteria' });
  assert.deepEqual(answerQuestion(db, { questionRef, orderRef: 'order-1', answer: 'EU', actorId: 'operator' }), { findingRef: human.finding_ref, resumePoint: 'owner-stage/define-criteria' });
  assert.throws(() => answerQuestion(db, { questionRef, orderRef: 'order-1', answer: 'US', actorId: 'operator' }), /CORRECTION_QUESTION_ALREADY_ANSWERED/);
});

test('the chain view reports passes and open and closed findings per pass', () => {
  const db = fixture();
  const first = recordCorrectionFinding(db, finding(), { knownNodes });
  const chain = readCorrectionChain(db, 'order-1');
  assert.equal(chain.openFindings.length, 1);
  assert.equal(chain.passes.length, 1, 'the original pass is recorded with the chain');
  assert.equal(chain.passes.length, 1, 'the original pass exists with the chain');
  const samePass = recordCorrectionFinding(db, finding({ sourceRef: 'candidate-set/r1#same-pass' }), { knownNodes });
  assert.equal(samePass.pass_number, 1, 'a finding before the next substantive pass belongs to the current pass');
  resolveCorrectionFinding(db, { findingRef: samePass.finding_ref, status: 'resolved', resolutionRef: 'x', passNumber: 1, resolvedBy: { lifecycleRunId: 1 } });
  recordSubstantivePass(db, { chainId: chain.chainId, passNumber: 2, kind: 'planning', lifecycleRunId: 1 });
  const second = recordCorrectionFinding(db, finding({ sourceRef: 'candidate-set/r1#2' }), { knownNodes });
  assert.equal(second.pass_number, 2);
  resolveCorrectionFinding(db, { findingRef: first.finding_ref, status: 'superseded', resolutionRef: second.finding_ref, passNumber: 2, resolvedBy: { lifecycleRunId: 1 } });
  const view = readCorrectionChain(db, 'order-1');
  assert.deepEqual(view.openFindings.map(f => f.finding_ref), [second.finding_ref]);
  assert.deepEqual(
    view.closedFindings.map(f => [f.finding_ref, f.status]).sort(),
    [[first.finding_ref, 'superseded'], [samePass.finding_ref, 'resolved']].sort(),
  );
  assert.equal(readCorrectionChain(db, 'unknown'), null);
});
