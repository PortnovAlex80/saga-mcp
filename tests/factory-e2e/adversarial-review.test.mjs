// tests/factory-e2e/adversarial-review.test.mjs
//
// Independent adversarial review (phase 5) of the §6/§7 whole-result gate,
// plus the regression proofs for its applied fixes (D1 shared entry
// classification, D2 baseline-unreadable-at-settlement). Every wired case is
// a GREEN proof that a guard HOLDS:
//
//   - the deterministic unit probes (adversarial-unit-probes.mjs): the one
//     shared plan/settlement rule classifies root-level entries as software
//     and prose/commands/URLs as not; an empty journey section is refused at
//     submission; whole-result evidence without the critical handoffs is
//     refused; a receipt result for a typo key cannot stand in for the
//     declared key; a software (slash-entry) outcome and an evidence-less
//     outcome are both blocked by settlement by name; a baseline unreadable
//     at settlement blocks with formalization-baseline-unreadable and never
//     falls back to the plan.
//
//   - the three lifecycle drives (adversarial-journey-bypass.mjs), each over
//     the REAL Discovery → Formalization → Development chain:
//       root-entry-asserted    (V1 fix) — a software root-level entry with no
//           manifest journey section and an ASSERTED whole-result pass ends
//           `blocked / outcome-journey-missing`, never `verified`;
//       map-lost-after-planning (V2 fix) — the accepted map drifted after
//           planning ends `blocked / formalization-baseline-unreadable` with
//           the exact reader error, never `verified`;
//       wrong-key-journey      (V4/V6) — a journey receipt that passed for a
//           typo key does not cover the declared outcome:
//           `blocked / outcome-journey-missing`, never `verified`.
//
// Before the D1/D2 fixes the first two drives certified `verified` with no
// executed journey (see docs/plans/ADVERSARIAL-REVIEW-TECH-CARDS.md).

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const probes = fileURLToPath(new URL('./adversarial-unit-probes.mjs', import.meta.url));
const drive = fileURLToPath(new URL('./adversarial-journey-bypass.mjs', import.meta.url));

test('adversarial probes: shared entry rule, submission, evidence, receipt-key and settlement refusals all hold', () => {
  const result = spawnSync(process.execPath, [probes], {
    encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, DB_PATH: join(tmpdir(), 'unused-' + randomUUID() + '.db'), TRACKER_AUTOSTART: '0' },
  });
  assert.equal(result.status, 0, (result.error?.message ?? '') + '\n' + result.stderr + '\n' + result.stdout);
  assert.match(result.stdout, /adversarial-unit-probes: 11 confirmed, 0 failed/);
});

for (const [mode, expectedRefusal] of [
  ['root-entry-asserted', 'outcome-journey-missing'],
  ['map-lost-after-planning', 'formalization-baseline-unreadable'],
  ['wrong-key-journey', 'outcome-journey-missing'],
]) {
  test(`adversarial drive ${mode}: the attacked configuration ends blocked (${expectedRefusal}), never verified`,
    { timeout: 300000 }, () => {
      const result = spawnSync(process.execPath, [drive, mode], {
        encoding: 'utf8', timeout: 290000, maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, DB_PATH: join(tmpdir(), 'unused-' + randomUUID() + '.db'), TRACKER_AUTOSTART: '0' },
      });
      assert.equal(result.status, 0, (result.error?.message ?? '') + '\n' + result.stderr + '\n' + result.stdout);
      assert.match(result.stderr, new RegExp(`REFUSAL CONFIRMED \\(${mode}\\)`));
    });
}
