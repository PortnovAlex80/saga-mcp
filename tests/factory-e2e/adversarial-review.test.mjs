// tests/factory-e2e/adversarial-review.test.mjs
//
// Independent adversarial review (phase 5) of the §6/§7 whole-result gate.
// This file wires ONLY green proofs that a guard HOLDS (refusals):
//
//   - the deterministic unit probes (adversarial-unit-probes.mjs): an empty
//     journey section is refused at submission; whole-result evidence without
//     the critical handoffs is refused; a receipt result for a typo key
//     cannot stand in for the declared key; a software (slash-entry) outcome
//     and an evidence-less outcome are both blocked by settlement by name.
//
//   - the wrong-key-journey lifecycle drive (adversarial-journey-bypass.mjs):
//     a readiness manifest that declares a journey section for a TYPO outcome
//     key runs the real command against the exact frozen tree, the command
//     passes, and settlement still refuses with `outcome-journey-missing` —
//     never `verified`.
//
// The FINDING drives of the same review (root-entry-asserted, V1; and
// map-lost-after-planning, V2 — both currently certify `verified` with no
// executed journey) are deliberately NOT wired here: they are red probes for
// open defects and live as scripts in tests/factory-e2e/adversarial-journey-bypass.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const probes = fileURLToPath(new URL('./adversarial-unit-probes.mjs', import.meta.url));
const drive = fileURLToPath(new URL('./adversarial-journey-bypass.mjs', import.meta.url));

test('adversarial probes: submission, evidence, receipt-key and settlement refusals all hold', () => {
  const result = spawnSync(process.execPath, [probes], {
    encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, DB_PATH: join(tmpdir(), 'unused-' + randomUUID() + '.db'), TRACKER_AUTOSTART: '0' },
  });
  assert.equal(result.status, 0, (result.error?.message ?? '') + '\n' + result.stderr + '\n' + result.stdout);
  assert.match(result.stdout, /adversarial-unit-probes: 10 confirmed, 0 failed/);
});

test('adversarial: a journey receipt that passed for a typo key does not cover the declared outcome (blocked, never verified)',
  { timeout: 300000 }, () => {
    const result = spawnSync(process.execPath, [drive, 'wrong-key-journey'], {
      encoding: 'utf8', timeout: 290000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, DB_PATH: join(tmpdir(), 'unused-' + randomUUID() + '.db'), TRACKER_AUTOSTART: '0' },
    });
    assert.equal(result.status, 0, (result.error?.message ?? '') + '\n' + result.stderr + '\n' + result.stdout);
    assert.match(result.stderr, /REFUSAL CONFIRMED \(wrong-key-journey\)/);
  });
