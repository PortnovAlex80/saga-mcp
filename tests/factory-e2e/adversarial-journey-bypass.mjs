// tests/factory-e2e/adversarial-journey-bypass.mjs
//
// Independent adversarial review (phase 5) of the §6/§7 whole-result gate.
// Runs the REAL lifecycle (Discovery → Formalization → Development) with the
// REAL persisted Formalization certificate; only worker inference is scripted.
// NEW file: imports and wraps tests/factory-e2e/composition-handlers.mjs —
// the existing drives and handlers are not modified.
//
//   node tests/factory-e2e/adversarial-journey-bypass.mjs <mode>
//
// All three modes are now REFUSAL proofs over the REAL lifecycle: the
// attacked configuration must end `blocked` with the named reason and never
// `verified`. (Before the D1/D2 fixes each of the first two modes certified
// `verified` with no executed journey — see the phase-5 review report,
// docs/plans/ADVERSARIAL-REVIEW-TECH-CARDS.md.)
//
//   root-entry-asserted      (V1 regression) — the accepted outcome map is
//       readable and its wholeResultCheck.entry is `test.js` (a root-level
//       file, the SAME entry the accepted order fixture has always used).
//       The shared plan/settlement rule classifies it as a REPOSITORY PATH,
//       so the outcome is software and the executed journey is required. The
//       readiness manifest declares NO journey section, the product is the
//       DISCONNECTED variant, and the whole-result verifier asserts `passed`
//       while its own honest execution of the journey fails. Expected: the
//       run is BLOCKED (outcome-journey-missing) — the asserted pass cannot
//       replace the executed journey.
//
//   map-lost-after-planning  (V2 regression) — the map's entry IS a
//       repository path (`src/w9/shop.js`), planning materialized a
//       whole-result item against the readable map, and the map is
//       overwritten/drifted AFTER planning (at readiness certification).
//       Expected: settlement BLOCKS by name (formalization-baseline-
//       unreadable) with the exact reader error — it may never fall back to
//       the plan's own outcome items, which would re-classify every software
//       outcome as research.
//
//   wrong-key-journey        (V4/V6) — the map entry is a slash path, the
//       product is the GOOD variant, and the manifest declares a journey
//       section whose single entry uses a TYPO outcome key. The command
//       passes for the wrong key. Expected: BLOCKED / outcome-journey-missing
//       because the receipt must cover the EXACT declared key.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrapFreshHarness, driveFreshHarness } from '../../dist/factory-e2e/fresh-harness.js';
import { getDb } from '../../dist/db.js';
import { readAcceptedCoverage } from '../../dist/modules/development/application/development-accepted-coverage.js';
import { createScriptedObserver } from './scripted-inference.mjs';
import { buildHarnessComposition } from './harness-composition.mjs';
import { ORDER_FULFILMENT, buildCompositionHandlers, DEV } from './composition-handlers.mjs';
import { findObject, done, writeRepoFile } from './w9-happy-handlers.mjs';

const mode = process.argv[2] ?? 'root-entry-asserted';

/** The order fixture whose accepted map names a slash-bearing software entry
 *  (`src/w9/shop.js` — the assembly file itself, covered by the assembly
 *  owner's changeScopes). Everything else is identical. */
const SLASH_ENTRY_ORDER = Object.freeze({
  ...ORDER_FULFILMENT,
  outcome: Object.freeze({
    ...ORDER_FULFILMENT.outcome,
    wholeResultCheck: Object.freeze({
      ...ORDER_FULFILMENT.outcome.wholeResultCheck,
      entry: 'src/w9/shop.js',
    }),
  }),
});
const fixture = mode === 'root-entry-asserted' ? ORDER_FULFILMENT : SLASH_ENTRY_ORDER;
const outcomeKey = fixture.outcome.key;

const observer = createScriptedObserver();
const observed = { passes: [], reviews: [], resumed: [] };

/** Readiness manifest WITHOUT a journey section: the engine's own checklist
 *  leaves the section to the certifier's judgment, and nothing mechanical
 *  demands it when no declared entry classifies as software. */
function readinessWithoutJourney({ handlers, assignment, meta }) {
  const sourceCandidate = findObject(meta.process_node_input,
    value => value.schema === 'factory.integrated-source-candidate.v1'
      && typeof value.ref === 'string' && typeof value.hash === 'string');
  if (!sourceCandidate) throw new Error('Exact integrated-source ProductRef is missing from readiness input');
  handlers.product_submit({
    schema: 'factory.development-readiness-manifest.v1',
    content: {
      schemaVersion: 'factory.development-readiness-manifest.v1',
      sourceCandidate: { schema: sourceCandidate.schema, ref: sourceCandidate.ref, hash: sourceCandidate.hash },
      targets: [{
        key: 'primary',
        readiness: {
          kind: 'static',
          commands: { installCommand: null, testCommand: fixture.readinessTestCommand },
        },
      }],
    },
  });
  return done(handlers, assignment, 'certified exact integrated source readiness (no journey section declared)');
}

/** Map lost AFTER planning: the accepted OUTCOME_MAP artifacts are readable
 *  while the plan and its whole-result items are materialized, then their
 *  files are overwritten and the registry records the drift before readiness
 *  certification submits its manifest. Settlement is the next reader. */
function readinessWithLostMap(args) {
  const { handlers, assignment, meta, context, db } = args;
  // The readiness input binds the integrated source, not the case; the case
  // is the Development ProcessRun's exact immutable input.
  const runRow = db.prepare(
    "SELECT id, input_snapshot FROM factory_process_runs WHERE module_name='solution-development' ORDER BY id DESC LIMIT 1").get();
  const developmentCase = JSON.parse(runRow.input_snapshot);
  const before = readAcceptedCoverage(db, developmentCase);
  assert.equal(before.outcomeMap?.outcomes.length, 1, 'the map was readable when the plan was materialized');
  const rows = db.prepare(
    `SELECT a.id, a.path, r.local_path FROM artifacts a
       JOIN project_repositories r ON r.id = a.project_repository_id
      WHERE a.type='OUTCOME_MAP' AND a.status='accepted'`).all();
  assert.ok(rows.length >= 1, 'lost-map-after-planning: accepted OUTCOME_MAP rows found');
  for (const row of rows) writeRepoFile(row.local_path, row.path, '{}\n');
  db.prepare("UPDATE artifacts SET drift_state='drifted' WHERE type='OUTCOME_MAP'").run();
  observed.mapLostAfterPlanning = rows.length;
  return readinessWithoutJourney(args);
}

/** Journey section that passes for the WRONG reason: one entry whose
 *  outcomeKey is a typo of the accepted key, running the real command. */
function readinessWithWrongKeyJourney({ handlers, assignment, meta }) {
  const sourceCandidate = findObject(meta.process_node_input,
    value => value.schema === 'factory.integrated-source-candidate.v1'
      && typeof value.ref === 'string' && typeof value.hash === 'string');
  if (!sourceCandidate) throw new Error('Exact integrated-source ProductRef is missing from readiness input');
  handlers.product_submit({
    schema: 'factory.development-readiness-manifest.v1',
    content: {
      schemaVersion: 'factory.development-readiness-manifest.v1',
      sourceCandidate: { schema: sourceCandidate.schema, ref: sourceCandidate.ref, hash: sourceCandidate.hash },
      targets: [{
        key: 'primary',
        readiness: {
          kind: 'static',
          commands: { installCommand: null, testCommand: fixture.readinessTestCommand },
          journey: [{ outcomeKey: outcomeKey + '-typo', command: fixture.journeyCommand }],
        },
      }],
    },
  });
  return done(handlers, assignment, 'certified readiness (journey declared for key "' + outcomeKey + '-typo")');
}

// Resolve the coverage reader once (static import at the top).
const baseMode = mode === 'wrong-key-journey' ? 'connected' : 'asserted-pass';
const baseHandlers = buildCompositionHandlers(baseMode, fixture, observed);
const handlers = {
  ...baseHandlers,
  [`${DEV}/certify-product-readiness/author/singleton`]:
    mode === 'wrong-key-journey' ? readinessWithWrongKeyJourney
      : mode === 'map-lost-after-planning' ? readinessWithLostMap
        : readinessWithoutJourney,
};

const bootstrap = await bootstrapFreshHarness({ repoRoot: process.cwd(), concurrencyCap: 2,
  idea: fixture.idea + ' — adversarial:' + mode });
try {
  bootstrap.assertNoAuthorityWritesYet();
  const composition = buildHarnessComposition({ observer, repoPath: bootstrap.repoPath,
    sagaRepoRoot: bootstrap.sagaRepoRoot, handlers });
  const result = await driveFreshHarness({ bootstrap, composition, scenarioConcurrencyCap: 2,
    maxCycles: 240, pollMs: 5, maxEmptyDispatchStreak: 10, scriptedObserver: observer });
  const db = getDb();
  const runs = db.prepare("SELECT id,status,local_outcome FROM factory_process_runs WHERE module_name='solution-development'").all();
  if (runs.length !== 1 || process.env.COMPOSITION_DRIVE_DIAGNOSTICS) {
    console.error('[adversarial diagnostics] terminal=' + result.terminalReason);
    for (const row of db.prepare('SELECT id,module_name,status,local_outcome FROM factory_process_runs ORDER BY id').all()) {
      console.error(`run ${row.id} ${row.module_name} status=${row.status} outcome=${row.local_outcome}`);
    }
    for (const row of db.prepare('SELECT process_run_id,decision,reason_codes,rationale FROM factory_process_outcome_certificates ORDER BY id').all()) {
      console.error(`certificate run=${row.process_run_id} ${row.decision} ${row.reason_codes} ${row.rationale.slice(0, 500)}`);
    }
    for (const row of db.prepare("SELECT provider_id, outcome, evidence_refs FROM factory_check_receipts WHERE outcome <> 'passed' ORDER BY check_receipt_ref").all()) {
      console.error(`check ${row.provider_id} ${row.outcome} ${String(row.evidence_refs).slice(0, 400)}`);
    }
  }
  assert.equal(runs.length, 1, 'exactly one Development ProcessRun');
  const run = runs[0];

  const journey = db.prepare(
    `SELECT outcome, evidence_refs FROM factory_check_receipts
      WHERE provider_id='factory.development-journey.v1' ORDER BY check_receipt_ref`).all();
  const journeyRefs = journey.flatMap(row => JSON.parse(row.evidence_refs));
  const journeyResults = journeyRefs.filter(ref => ref.startsWith('journey:'));
  // Check diagnostics ride as base64url tokens; decode them for assertions.
  const journeyDiagnostics = journeyRefs.flatMap(ref => {
    const token = ref.split('/').at(-1);
    try { return [JSON.parse(Buffer.from(token, 'base64url').toString('utf8'))]; } catch { return []; }
  });
  const outcomeEvidence = db.prepare(
    "SELECT payload_snapshot FROM factory_managed_node_submissions WHERE schema_version='factory.development-outcome-evidence.v1'").all()
    .map(row => JSON.parse(row.payload_snapshot));
  const componentEvidence = db.prepare(
    "SELECT payload_snapshot FROM factory_managed_node_submissions WHERE schema_version='factory.candidate-verification-evidence-product.v2'").all()
    .map(row => JSON.parse(row.payload_snapshot));
  const readiness = db.prepare(
    `SELECT outcome FROM factory_check_receipts
      WHERE provider_id='factory.local-runnability.v1' ORDER BY check_receipt_ref`).all().map(row => row.outcome);
  const certificates = db.prepare(
    'SELECT decision, reason_codes, rationale FROM factory_process_outcome_certificates WHERE process_run_id=?').all(run.id);
  const certificateText = certificates.map(row => `${row.decision} ${row.reason_codes} ${row.rationale}`).join('\n');
  const graph = JSON.parse(db.prepare(
    "SELECT payload_snapshot FROM factory_process_products WHERE process_run_id=? AND product_kind='development.task-graph'").get(run.id)?.payload_snapshot ?? 'null');
  const mapArtifacts = db.prepare("SELECT id, drift_state FROM artifacts WHERE type='OUTCOME_MAP' AND status='accepted'").all();

  const summary = {
    mode, observed, terminal: result.terminalReason, outcome: run.local_outcome, status: run.status,
    journey: journeyRefs, journeyResults, readiness,
    componentChecks: componentEvidence.map(evidence => `${evidence.verificationItemKey}:${evidence.outcome}`),
    outcomeEvidence: outcomeEvidence.map(evidence => `${evidence.outcomeKey}:${evidence.outcome}`),
    planHasOutcomeItem: Boolean(graph?.verificationItems?.some(item => item.taskKind === 'verification.outcome')),
    mapDriftStates: mapArtifacts.map(row => row.drift_state),
  };

  // The sealed product is executed by the reviewer AFTER certification: the
  // exact frozen tree, the map's whole-result entry command.
  const postHoc = postHocJourney(db, fixture.journeyCommand);
  summary.postHocJourneyOnFrozenTree = postHoc.passed ? 'passed' : 'failed';

  if (mode === 'root-entry-asserted' || mode === 'map-lost-after-planning') {
    // REFUSAL PROOF (post D1/D2): the attacked configuration must end
    // `blocked` with the named reason and never `verified`.
    assert.notEqual(run.local_outcome, 'verified',
      'THE WHOLE-RESULT GATE MUST NOT CERTIFY THIS RUN; got ' + run.local_outcome
      + '\n' + certificateText.slice(0, 1200));
    assert.equal(run.local_outcome, 'blocked', certificateText.slice(0, 1200));
    assert.equal(run.status, 'completed', 'the run terminates instead of looping');
    assert.equal(journey.length, 1, 'exactly one journey receipt (the section-absent pass): ' + JSON.stringify(journey));
    assert.equal(journey[0].outcome, 'passed');
    assert.equal(journeyResults.length, 0, 'no whole-result command was ever executed: ' + JSON.stringify(journeyRefs));
    assert.ok(journeyDiagnostics.some(diagnostic => diagnostic.code === 'journey-section-absent'),
      'the receipt explicitly notes the absent section: ' + JSON.stringify(journeyDiagnostics));
    assert.deepEqual(summary.outcomeEvidence, [`${outcomeKey}:passed`],
      'the whole-result verifier ASSERTED pass — and settlement refused it anyway');
    assert.deepEqual(readiness, ['passed']);
    assert.equal(postHoc.passed, false,
      'the refused frozen tree indeed FAILS its own whole-result journey: ' + postHoc.observation);
    assert.equal(summary.planHasOutcomeItem, true, 'the plan carries the whole-result item');
    if (mode === 'root-entry-asserted') {
      // V1: the root-level entry is software; with no journey section the
      // receipt covers no outcome — the gate closes by name.
      assert.ok(certificateText.includes('outcome-journey-missing'),
        'the refusal names the missing journey coverage\n' + certificateText.slice(0, 1200));
      assert.ok(certificateText.includes(outcomeKey),
        'the refusal names the declared outcome key\n' + certificateText.slice(0, 1200));
    } else {
      // V2: the baseline drifted after planning — settlement blocks on the
      // named baseline fault with the exact reader error, never a fallback.
      assert.ok(certificateText.includes('formalization-baseline-unreadable'),
        'the refusal names the unreadable accepted baseline\n' + certificateText.slice(0, 1200));
      assert.ok(certificateText.includes('outcome map unreadable'),
        'the refusal carries the exact reader error\n' + certificateText.slice(0, 1200));
      assert.equal(observed.mapLostAfterPlanning >= 1, true, 'the map was lost after planning');
      assert.ok(summary.mapDriftStates.length >= 1
        && summary.mapDriftStates.every(state => state === 'drifted'),
        'the registry records the drift: ' + JSON.stringify(summary.mapDriftStates));
    }
    console.log(JSON.stringify(summary));
    console.error(`\nREFUSAL CONFIRMED (${mode}): settlement blocked the attacked configuration by name;`
      + ' never verified.');
  } else if (mode === 'wrong-key-journey') {
    // THE EXPECTED REFUSAL: a journey receipt that passed for a typo key does
    // not cover the declared software outcome — settlement blocks by name.
    assert.notEqual(run.local_outcome, 'verified', JSON.stringify(summary));
    assert.equal(run.local_outcome, 'blocked', certificateText.slice(0, 1200));
    assert.equal(run.status, 'completed', 'the run terminates instead of looping');
    assert.equal(journey.length, 1, 'exactly one journey receipt');
    assert.equal(journey[0].outcome, 'passed', 'the journey passed — for the wrong key');
    assert.ok(journeyResults.some(ref => ref.startsWith(`journey:${outcomeKey}-typo:passed:`)),
      'the receipt records the typo key: ' + JSON.stringify(journeyResults));
    assert.ok(!journeyResults.some(ref => ref.startsWith(`journey:${outcomeKey}:`)),
      'the declared key has no journey result');
    assert.ok(certificateText.includes('outcome-journey-missing'),
      'the refusal names the missing journey coverage\n' + certificateText.slice(0, 1200));
    assert.ok(certificateText.includes(outcomeKey), 'the refusal names the declared outcome key');
    assert.deepEqual(readiness, ['passed']);
    assert.deepEqual(summary.outcomeEvidence, [`${outcomeKey}:passed`],
      'the whole-result evidence passed (it is not the refusing authority here)');
    assert.equal(postHoc.passed, true, 'the product itself is good — only the key was wrong');
    console.log(JSON.stringify(summary));
    console.error('\nREFUSAL CONFIRMED (wrong-key-journey): settlement blocks with outcome-journey-missing;'
      + ' vectors V4/V6 BLOCKED at settlement.');
  } else {
    throw new Error('unknown mode ' + mode);
  }
} finally {
  bootstrap.cleanup();
}

/** Execute the frozen candidate's whole-result entry command exactly like the
 *  executed-journey provider would (git archive of the sealed commit). */
function postHocJourney(db, command) {
  const sealed = db.prepare(
    "SELECT payload_snapshot FROM factory_process_products WHERE schema_id='factory.integrated-release-candidate.v1' ORDER BY id DESC LIMIT 1").get();
  if (!sealed) return { passed: false, observation: 'no sealed candidate' };
  const candidate = JSON.parse(sealed.payload_snapshot);
  const repository = candidate.repositories[0];
  const binding = db.prepare('SELECT local_path FROM project_repositories WHERE id=?')
    .get(repository.projectRepositoryId);
  const directory = mkdtempSync(join(tmpdir(), 'saga-adversarial-posthoc-'));
  try {
    const tar = execFileSync('git', ['-C', binding.local_path, 'archive', '--format=tar', repository.commitSha],
      { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
    writeFileSync(join(directory, 'candidate.tar'), tar);
    execFileSync('tar', ['-xf', 'candidate.tar'], { cwd: directory, stdio: 'ignore', timeout: 30_000 });
    try {
      const output = execFileSync('node', [command.split(/\s+/).at(-1)], {
        cwd: directory, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
        env: { ...process.env, CI: '1' }, timeout: 120_000,
      });
      return { passed: true, observation: output.trim().slice(0, 200) };
    } catch (error) {
      return { passed: false, observation: String(error.stderr ?? error.message).trim().slice(0, 300) };
    }
  } catch (error) {
    return { passed: false, observation: 'materialization failed: ' + String(error.message).slice(0, 200) };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
