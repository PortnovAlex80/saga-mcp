import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const drive = fileURLToPath(new URL('./development-planning-drive.mjs', import.meta.url));
for (const mode of ['approved', 'scenario', 'architecture', 'plan-link', 'exhaust-scenario',
  'exhaust-architecture', 'uncovered', 'uncovered-uc']) {
  test('isolated planning cell drive: ' + mode, { timeout: 120000 }, () => {
    const result = spawnSync(process.execPath, [drive, mode], {
      encoding: 'utf8', timeout: 110000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, DB_PATH: join(tmpdir(), 'unused-' + randomUUID() + '.db'), TRACKER_AUTOSTART: '0' },
    });
    assert.equal(result.status, 0, (result.error?.message ?? '') + '\n' + result.stderr + '\n' + result.stdout);
  });
}
