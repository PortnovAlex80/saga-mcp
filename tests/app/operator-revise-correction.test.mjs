// tests/app/operator-revise-correction.test.mjs
//
// Operator verb `revise` (technical cards §7): a stopped order returns to the
// owner stage of its first unsupported link. The verb answers a pending human
// question, prepares the linked child run through the same service the engine
// uses, and publishes one launch. `--check` proves all of it on a copy: the
// real store is never touched by a check.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'node:url';

import { ORDER, REVISION_MODULE, WORKPLACE, setup } from './helpers/correction-fixture.mjs';
const ledger = await import('../../dist/app/correction-ledger.js');

const temp = mkdtempSync(path.join(os.tmpdir(), 'saga-revise-'));
const script = fileURLToPath(new URL('../../scripts/factory.mjs', import.meta.url));
const stageOverride = {
  stageId: 'stage-two',
  moduleRef: REVISION_MODULE,
  additiveInputMapping: { revisionRequest: '$.continuation.externalBaseline.revision' },
};

function composition(declared) {
  const file = path.join(temp, `composition-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(file, `export default function () {
    return ${declared ? JSON.stringify({ deliveryProfile: 'test', correction: { revisionStageOverrides: [stageOverride] } }) : "{ deliveryProfile: 'test' }"};
  }\n`);
  return file;
}

function seed() {
  const dbPath = path.join(temp, `revise-${Math.random().toString(36).slice(2)}.sqlite`);
  const db = new Database(dbPath);
  const { parentId } = setup(db);
  db.close();
  return { dbPath, parentId };
}

const raise = (dbPath, parentId, overrides = {}) => {
  const db = new Database(dbPath);
  const stored = ledger.recordCorrectionFinding(db, {
    orderRef: ORDER, lifecycleRunId: parentId, processRunId: 3, workplaceRef: WORKPLACE,
    origin: 'verifier', sourceRef: 'evidence:run-1',
    subject: { subjectRef: 'acceptance:AC-3', candidateSetRef: 'candidate-set/a1' },
    outcomeKey: 'result-b', expected: 'the receipt shows the paid order',
    observed: 'no receipt can be reached from the entry point',
    owner: { stageId: 'stage-two', nodeId: 'model-use-cases' },
    requestedChange: 'supply the transition the receipt depends on',
    ...overrides,
  });
  db.close();
  return stored;
};

function revise(dbPath, parentId, options, compositionPath) {
  const args = [script, 'revise', dbPath, '--from-lifecycle', String(parentId), '--check', ...options];
  const env = { ...process.env, SAGA_PRODUCT_LIFECYCLE_COMPOSITION: compositionPath };
  try {
    const stdout = execFileSync(process.execPath, args, { env, encoding: 'utf8' });
    return { status: 0, stdout };
  } catch (error) {
    return { status: error.status, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
}

const storeState = dbPath => {
  const db = new Database(dbPath, { readonly: true });
  const state = {
    runs: db.prepare('SELECT COUNT(*) AS n FROM factory_lifecycle_runs').get().n,
    authorizations: db.prepare('SELECT COUNT(*) AS n FROM factory_continuation_authorizations').get().n,
    launches: db.prepare('SELECT COUNT(*) AS n FROM factory_launch_requests').get().n,
    answered: db.prepare('SELECT COUNT(*) AS n FROM factory_correction_questions WHERE answer IS NOT NULL').get().n,
  };
  db.close();
  return state;
};

test.after(() => rmSync(temp, { recursive: true, force: true }));

test('an authorized repair: the check reports the child run and leaves the real store untouched', () => {
  const { dbPath, parentId } = seed();
  raise(dbPath, parentId);
  const before = storeState(dbPath);
  const result = revise(dbPath, parentId, [], composition(true));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\[factory\] revision child=\d+ resume=stage-two\/model-use-cases pass=2\/5 launch=launch-/);
  assert.match(result.stdout, /"kind":"continued"/);
  assert.deepEqual(storeState(dbPath), before, 'a check never writes the real store');
});

test('a finding that needs the operator pauses with the question; the answer resumes it', () => {
  const { dbPath, parentId } = seed();
  const db = new Database(dbPath);
  const human = ledger.recordCorrectionFinding(db, {
    orderRef: ORDER, lifecycleRunId: parentId, processRunId: 3, workplaceRef: WORKPLACE,
    origin: 'reviewer', sourceRef: 'evidence:run-1#human',
    subject: { subjectRef: 'acceptance:AC-3', candidateSetRef: 'candidate-set/a1' },
    outcomeKey: 'result-b', expected: 'the report names the served population',
    observed: 'two populations are mixed', requiresHuman: true,
    question: 'Which population is the recommendation for?',
    owner: { stageId: 'stage-two', nodeId: 'model-use-cases' },
    requestedChange: 'name the population explicitly',
  });
  const questionRef = ledger.askHuman(db, {
    findingRef: human.finding_ref, lifecycleRunId: parentId, question: human.question, resumePoint: 'stage-two/model-use-cases',
  });
  db.close();

  const paused = revise(dbPath, parentId, [], composition(true));
  assert.equal(paused.status, 1);
  assert.match(paused.stdout, new RegExp(`\\[factory\\] question ${questionRef} at stage-two/model-use-cases: Which population is the recommendation for\\?`));
  assert.match(paused.stdout, /nothing scheduled/);
  assert.deepEqual(storeState(dbPath), { runs: 1, authorizations: 0, launches: 0, answered: 0 });

  const resumed = revise(dbPath, parentId, ['--answer', `${questionRef}=EU customers`], composition(true));
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /answered question:/);
  assert.match(resumed.stdout, /\[factory\] revision child=\d+ resume=stage-two\/model-use-cases/);
  assert.deepEqual(storeState(dbPath), { runs: 1, authorizations: 0, launches: 0, answered: 0 }, 'the answer too was applied to the copy only');

  // An unknown question ref is refused before anything is prepared.
  const unknown = revise(dbPath, parentId, ['--answer', 'question:nope=x'], composition(true));
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown question question:nope/);
});

test('without a declared route the composition refuses: no stage is ever re-entered on guesswork', () => {
  const { dbPath, parentId } = seed();
  raise(dbPath, parentId);
  const result = revise(dbPath, parentId, [], composition(false));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /declares no correction\.revisionStageOverrides/);
  assert.equal(storeState(dbPath).authorizations, 0);
});
