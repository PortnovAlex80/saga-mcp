import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ORDER, REVISION_MODULE, WORKPLACE, setup } from './helpers/correction-fixture.mjs';
const ledger = await import('../../dist/app/correction-ledger.js');
const { handOffRevisionContinuation, prepareRevisionContinuation } = await import('../../dist/app/factory-revision-continuation.js');

// T12 — redelivery and process restart at the durable boundaries of a
// correction. "Restart" is literal: the store is a file, the connection is
// closed and reopened, and the same event is delivered again. One successor
// per correction, the same remaining budget, the correct effective inputs, one
// publication, no inherited approval.
//
// This is the unit-level durability proof against a synthetic order (the
// board boundary and the run through the canonical composition belong to the
// end-to-end late-failure scenario; temporal tests never write authority rows).

function store() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'saga-correction-redelivery-'));
  const file = path.join(dir, 'saga.sqlite');
  const open = () => {
    const db = new Database(file);
    db.pragma('foreign_keys = ON');
    return db;
  };
  const first = open();
  const { parentId } = setup(first);
  first.close();
  return { dir, open, parentId, close: () => rmSync(dir, { recursive: true, force: true }) };
}

const raise = (db, parentId, overrides = {}) => ledger.recordCorrectionFinding(db, {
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
});

const overrides = [{
  stageId: 'stage-two',
  moduleRef: REVISION_MODULE,
  additiveInputMapping: { revisionRequest: '$.continuation.externalBaseline.revision' },
}];
const input = { orderRef: ORDER, actorId: 'engine-correction-router', reason: 'return to the owner', stageOverrides: overrides };

test('the finding boundary: the same evidence delivered again after a restart is one finding', t => {
  const s = store();
  t.after(() => s.close());
  let db = s.open();
  const first = raise(db, s.parentId);
  const passesBefore = db.prepare('SELECT pass_number FROM factory_correction_passes ORDER BY pass_number').all();
  db.close();

  db = s.open();
  const again = raise(db, s.parentId);
  assert.equal(again.finding_ref, first.finding_ref);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_correction_findings').get().n, 1);
  assert.deepEqual(db.prepare('SELECT pass_number FROM factory_correction_passes ORDER BY pass_number').all(), passesBefore, 'a duplicate event records no pass');
  db.close();
});

test('the successor boundary: a redelivered and a restarted preparation yield one child, one pass and the same effective inputs', t => {
  const s = store();
  t.after(() => s.close());
  let db = s.open();
  raise(db, s.parentId);
  const first = prepareRevisionContinuation(db, { ...input, parentLifecycleRunId: s.parentId });
  const baseline = db.prepare('SELECT external_baseline_snapshot,child_definition_snapshot FROM factory_continuation_authorizations WHERE authorization_ref=?')
    .get(first.authorizationRef);
  db.close();

  db = s.open();
  const redelivered = prepareRevisionContinuation(db, { ...input, parentLifecycleRunId: s.parentId });
  assert.equal(redelivered.kind, 'continued');
  assert.equal(redelivered.childLifecycleRunId, first.childLifecycleRunId);
  assert.equal(redelivered.childIdempotencyKey, first.childIdempotencyKey);
  assert.equal(redelivered.passNumber, first.passNumber);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_continuation_authorizations').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_order_runs').get().n, 2);
  assert.deepEqual(db.prepare("SELECT pass_number,kind FROM factory_correction_passes ORDER BY pass_number").all(),
    [{ pass_number: 1, kind: 'original' }, { pass_number: 2, kind: 'revision' }], 'the same remaining budget');
  assert.deepEqual(
    db.prepare('SELECT external_baseline_snapshot,child_definition_snapshot FROM factory_continuation_authorizations WHERE authorization_ref=?')
      .get(redelivered.authorizationRef), baseline, 'the effective source and scenario inputs do not drift');

  const child = db.prepare('SELECT current_stage_id,input_snapshot FROM factory_lifecycle_runs WHERE id=?').get(first.childLifecycleRunId);
  assert.equal(child.current_stage_id, 'stage-two');
  const revision = JSON.parse(child.input_snapshot).continuation.externalBaseline.revision;
  assert.equal(revision.parentLifecycleRunId, s.parentId);
  assert.deepEqual(revision.correctionChain, { chainId: `chain:${ORDER}`, passNumber: 2, passLimit: 5 });
  assert.equal(revision.findings.length, 1);
  // The leaf of the order lineage is the child; the root pointer and the
  // parent's closed terminal are untouched.
  assert.equal(db.prepare('SELECT lifecycle_run_id FROM factory_order_runs WHERE order_ref=? ORDER BY ordinal DESC LIMIT 1').get(ORDER).lifecycle_run_id, first.childLifecycleRunId);
  assert.equal(db.prepare('SELECT lifecycle_run_id FROM factory_orders WHERE order_ref=?').get(ORDER).lifecycle_run_id, s.parentId);
  assert.equal(db.prepare('SELECT status,terminal_status FROM factory_lifecycle_runs WHERE id=?').get(s.parentId).status, 'completed');
  db.close();
});

test('the publication boundary: the engine is handed off once across a redelivery and a restart', t => {
  const s = store();
  t.after(() => s.close());
  const spawned = [];
  const spawnEngine = launchRef => { spawned.push(launchRef); return 4242; };

  let db = s.open();
  raise(db, s.parentId);
  const first = handOffRevisionContinuation(db, { ...input, parentLifecycleRunId: s.parentId }, { spawnEngine });
  assert.equal(first.outcome.kind, 'continued');
  assert.ok(first.launchRef);
  assert.equal(first.enginePid, 4242);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_launch_requests').get().n, 1);
  db.close();

  db = s.open();
  const again = handOffRevisionContinuation(db, { ...input, parentLifecycleRunId: s.parentId }, { spawnEngine });
  assert.equal(again.launchRef, first.launchRef, 'the same launch, not a second one');
  assert.equal(again.enginePid, null, 'no second engine for an already published child');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM factory_launch_requests').get().n, 1);
  assert.deepEqual(spawned, [first.launchRef]);
  db.close();
});

test('no inherited stale approval: the child starts with no gate decision of its own', t => {
  const s = store();
  t.after(() => s.close());
  let db = s.open();
  db.prepare(`INSERT INTO factory_gate_decisions
      (decision_key,workplace_ref,gate_ref,gate_run_ref,gate_phase,transition_ref,subject_candidate_set_ref,verdict,
       check_plan_ref,check_plan_digest,decision_policy_ref,decision_policy_digest,installation_digest,decision_digest)
     VALUES ('decision:1',?,'gate:1','run:1','final','transition:1','candidate-set/a1','accepted',
       'plan:1','pd','policy:1','polld','inst','dd')`).run(WORKPLACE);
  raise(db, s.parentId);
  const outcome = prepareRevisionContinuation(db, { ...input, parentLifecycleRunId: s.parentId });
  const childRun = db.prepare('SELECT id FROM factory_lifecycle_runs WHERE id=?').get(outcome.childLifecycleRunId);
  assert.ok(childRun);
  const decisions = db.prepare(`SELECT d.decision_key FROM factory_gate_decisions d
    JOIN factory_workplaces w ON w.workplace_ref=d.workplace_ref
    JOIN factory_stage_runs sr ON sr.process_run_id=w.process_run_id
    WHERE sr.lifecycle_run_id=?`).all(outcome.childLifecycleRunId);
  assert.deepEqual(decisions, [], 'the child inherits the accepted PREFIX, never an approval of the work it is about to redo');
  // The parent's own decision is untouched and still names the parent's material.
  assert.equal(db.prepare('SELECT workplace_ref FROM factory_gate_decisions WHERE decision_key=?').get('decision:1').workplace_ref, WORKPLACE);
  db.close();
});
