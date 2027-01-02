// tests/factory-e2e/revision-return.test.mjs
//
// T06/T07 — the cross-workshop return over the REAL lifecycle (see
// revision-return-drive.mjs): a defect the Development planning reviewer is
// the first desk to see is sealed as a durable finding against the earlier
// owner, handed off by the same function the engine uses, revised at the
// owner desk with a warm start from the exact accepted material, and the
// suffix repeats to a verified whole result. Only worker inference is scripted.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const drive = fileURLToPath(new URL('./revision-return-drive.mjs', import.meta.url));

function run(fixture) {
  const result = spawnSync(process.execPath, [drive, fixture], {
    encoding: 'utf8', timeout: 240000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, DB_PATH: join(tmpdir(), 'unused-' + randomUUID() + '.db'), TRACKER_AUTOSTART: '0' },
  });
  assert.equal(result.status, 0, (result.error?.message ?? '') + '\n' + result.stderr + '\n' + result.stdout);
}

test('revision return: a late finding returns the order to its owner desk, keeps the previous material and re-runs the suffix to a verified result',
  { timeout: 260000 }, () => {
    run('order');
  });
