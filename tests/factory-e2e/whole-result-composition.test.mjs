// tests/factory-e2e/whole-result-composition.test.mjs
//
// Whole-result composition proofs over the REAL lifecycle: the Development
// workshop consumes the REAL persisted Formalization certificate (outcome
// map included), real code is committed and integrated, and the engine's own
// executed journey decides the whole result. Only worker inference is
// scripted. See whole-result-composition-drive.mjs for the per-mode claims.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const drive = fileURLToPath(new URL('./whole-result-composition-drive.mjs', import.meta.url));

function run(mode, fixture = 'order') {
  const result = spawnSync(process.execPath, [drive, mode, fixture], {
    encoding: 'utf8', timeout: 150000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, DB_PATH: join(tmpdir(), 'unused-' + randomUUID() + '.db'), TRACKER_AUTOSTART: '0' },
  });
  assert.equal(result.status, 0, (result.error?.message ?? '') + '\n' + result.stderr + '\n' + result.stdout);
}

test('whole result: a correctly integrated result passes every whole-result authority (connected)', { timeout: 170000 }, () => {
  run('connected');
});

test('whole result: a reviewer-caught missing handoff is repaired in a revised pass that inherits the previous materials', { timeout: 170000 }, () => {
  run('review-catches-missing-handoff');
});

for (const mode of ['no-assembly-owner', 'no-handoff-supplier', 'owner-ignores-supplier']) {
  test('whole result: a plan without an integration responsibility is refused by name (' + mode + ')', { timeout: 170000 }, () => {
    run(mode);
  });
}

test('whole result: an outcome map lost between the workshops stops Development by name (lost-map)', { timeout: 170000 }, () => {
  run('lost-map');
});

// Enabled when the Development module routes a failed executed journey to an
// explicit terminal outcome (rework-required for the assembly owner) instead
// of re-dispatching the readiness author until its budget is requeued.
for (const mode of ['disconnected', 'asserted-pass']) {
  test('whole result: a disconnected result cannot pass on component checks (' + mode + ')',
    { timeout: 170000, skip: 'awaits the failed-journey route: readiness cell currently loops on a producer defect' }, () => {
      run(mode);
    });
}

// T10 — the same principles for a NON-software deliverable: a market
// research report whose every figure the executed whole-result check
// recomputes from the dataset. Same workshops, same outcome map, same
// critical handoff (clean dataset → segment analysis); no new workshop and
// no software-specific concept is required of the chain.
for (const mode of ['connected', 'review-catches-missing-handoff', 'no-assembly-owner', 'lost-map']) {
  test('whole result (market research, no software): ' + mode, { timeout: 170000 }, () => {
    run(mode, 'research');
  });
}
for (const mode of ['disconnected', 'asserted-pass']) {
  test('whole result (market research, no software): a disconnected report cannot pass on component checks (' + mode + ')',
    { timeout: 170000, skip: 'awaits the failed-journey route: readiness cell currently loops on a producer defect' }, () => {
      run(mode, 'research');
    });
}
