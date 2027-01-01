// Operator's three-case discipline for the executed whole-result journey
// check provider (factory.development-journey.v1, since 1.1.0):
//
//   (1) executed + passed          → outcome 'passed';
//   (2) executed + PRODUCT failed  → outcome 'failed' with exactly one
//       journey:<key>:failed:<sha256> ref per failed outcome (a COMPLETED
//       verification with a negative verdict — never retried, never repaired
//       by the author);
//   (3) could not execute          → outcome 'error' with a technical code
//       (journey-subject-error / journey-unavailable / journey-execution-error /
//       journey-receipt-conflict / journey-command-unavailable) — nothing was
//       verified, the readiness manifest author owns the repair, and an
//       'error' receipt is never replayed (it may be retried).
//
// Coverage statement:
//   - Covered end-to-end through the REAL provider against a real frozen git
//     tree: malformed journey section → error; executed non-zero exit →
//     failed; executed success → passed; mixed outcomes; receipt replay
//     semantics (definitive receipts replay verbatim, 'error' receipts
//     re-run, conflicting receipts → journey-receipt-conflict error); the
//     journey-section-absent pass path; a nonexistent tool through the real
//     shell path follows the host-measured classification (wiring test).
//   - HOST SPLIT (measured on this machine, see the 'host evidence' test):
//     with `shell: true` Node runs commands through `cmd.exe /d /s /c` on
//     Windows, and an UNRECOGNIZED command exits with process status 1 —
//     cmd sets ERRORLEVEL 9009 but its process exit code is 1 — exactly the
//     code `node missing.js` exits with from node itself. The exit code
//     alone therefore cannot split tool-absent from product-failure on
//     Windows. The provider hence pre-resolves the named program BEFORE
//     execution (`where <token>` on win32 — searches the command's working
//     directory and PATH; `command -v <token>` on POSIX), skipped fail-open
//     for compound commands (shell operators/expansions), shell
//     builtin/keyword first tokens, and when the probe itself cannot run.
//     Result: a certifier typo or a missing tool is case 3
//     (journey-command-unavailable) on every host; `node missing.js` (node
//     ran; the tree lacks the file) stays case 2; the shell's 127/126/9009
//     exits remain the post-execution fallback classification
//     (classifyCommandError).
//   - Covered at the pure seam: the classification of a THROWN execFileSync
//     error (classifyCommandError) for statuses 1, 3, 126, 127, 9009,
//     killed/signal timeouts, and no-status spawn failures (a genuine
//     ENOENT cannot be produced through `shell: true` on this host).
//   - NOT covered: the 600s timeout kill end-to-end (would stall the suite);
//     the timeout path is covered by classifyCommandError (killed/signal →
//     executed-timeout → journey-outcome-timeout).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const {
  createDevelopmentJourneyCheckProvider,
  classifyCommandError,
  planProgramProbe,
  readJourneySection,
  journeyResultsOf,
} = await import(
  '../../../dist/modules/development/application/development-journey-check-provider.js'
);
const {
  DEVELOPMENT_READINESS_MANIFEST_SCHEMA,
  INTEGRATED_SOURCE_CANDIDATE_SCHEMA,
} = await import('../../../dist/modules/development/domain/development-schemas.js');
const {
  DEVELOPMENT_JOURNEY_CHECK_PROVIDER_ID,
  DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST,
} = await import(
  '../../../dist/modules/development/application/candidate-check-contracts.js'
);
const { decodeCheckDiagnostic } = await import(
  '../../../dist/process-modules/domain/workplace/check-diagnostic.js'
);

const PROCESS_RUN_ID = 7;
const REPOSITORY_ID = 5;
const SOURCE_REF = 'integrated-source:1';
const SOURCE_HASH = 'a'.repeat(64);
const SUBJECT = 'candidate-set/7/development@1.8.0/development-readiness-certification/w1/author';

let repoPath;
let commitSha;
let treeHash;
const scratchDirs = [];

before(() => {
  // The exact frozen integrated tree: one commit carrying a passing and a
  // failing whole-result command.
  repoPath = mkdtempSync(join(tmpdir(), 'saga-journey-test-repo-'));
  scratchDirs.push(repoPath);
  const git = (args) => execFileSync('git', ['-c', 'user.email=j@test', '-c', 'user.name=j', ...args], {
    cwd: repoPath, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' },
  }).toString();
  execFileSync('git', ['init', '-q'], { cwd: repoPath, stdio: ['ignore', 'pipe', 'pipe'] });
  writeFileSync(join(repoPath, 'pass.js'), 'process.exit(0);\n');
  writeFileSync(join(repoPath, 'fail.js'),
    "console.error('assembly desk: fulfilment confirmation not received');\nprocess.exit(3);\n");
  git(['add', '.']);
  git(['commit', '-q', '-m', 'frozen candidate']);
  commitSha = git(['rev-parse', 'HEAD']).trim();
  treeHash = git(['rev-parse', 'HEAD^{tree}']).trim();
});

after(() => {
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE factory_check_receipts (
      check_receipt_ref TEXT PRIMARY KEY,
      subject_candidate_set_ref TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      provider_digest TEXT NOT NULL,
      outcome TEXT NOT NULL,
      evidence_refs TEXT NOT NULL
    );
    CREATE TABLE factory_managed_node_submissions (
      id INTEGER PRIMARY KEY, process_run_id INTEGER NOT NULL, task_id INTEGER,
      schema_version TEXT NOT NULL, payload_snapshot TEXT NOT NULL,
      content_hash TEXT NOT NULL, metadata TEXT NOT NULL
    );
    CREATE TABLE factory_process_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT, process_run_id INTEGER NOT NULL,
      schema_id TEXT NOT NULL, artifact_ref TEXT NOT NULL, product_hash TEXT NOT NULL,
      payload_snapshot TEXT NOT NULL
    );
    CREATE TABLE project_repositories (id INTEGER PRIMARY KEY, local_path TEXT);
  `);
  return db;
}

function installSubject(db, manifest) {
  db.prepare(
    `INSERT INTO factory_managed_node_submissions
      (id, process_run_id, schema_version, payload_snapshot, content_hash, metadata)
     VALUES (1, ?, ?, ?, 'manifest-content-hash', '{}')`,
  ).run(PROCESS_RUN_ID, DEVELOPMENT_READINESS_MANIFEST_SCHEMA, JSON.stringify(manifest));
  db.prepare(
    `INSERT INTO factory_process_products (process_run_id, schema_id, artifact_ref, product_hash, payload_snapshot)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    PROCESS_RUN_ID,
    INTEGRATED_SOURCE_CANDIDATE_SCHEMA,
    SOURCE_REF,
    SOURCE_HASH,
    JSON.stringify({ repositories: [{ projectRepositoryId: REPOSITORY_ID, commitSha, treeHash }] }),
  );
  db.prepare('INSERT INTO project_repositories (id, local_path) VALUES (?, ?)')
    .run(REPOSITORY_ID, repoPath);
}

function makeProvider(db, manifest) {
  installSubject(db, manifest);
  return createDevelopmentJourneyCheckProvider({
    db,
    candidateSets: {
      read: (ref) => ref === SUBJECT ? {
        role: 'author',
        workplaceRef: { processRunId: PROCESS_RUN_ID },
        members: [{
          productRef: {
            schemaId: DEVELOPMENT_READINESS_MANIFEST_SCHEMA,
            ref: 'managed-node-submission:1',
            digest: 'manifest-content-hash',
          },
        }],
      } : null,
    },
  });
}

function manifestWithJourney(journey) {
  return {
    sourceCandidate: { schema: INTEGRATED_SOURCE_CANDIDATE_SCHEMA, ref: SOURCE_REF, hash: SOURCE_HASH },
    targets: [{ key: 'primary', readiness: { journey } }],
  };
}

function diagnosticsOf(result) {
  return result.evidenceRefs
    .map(ref => decodeCheckDiagnostic(ref))
    .filter(diagnostic => diagnostic !== null);
}

function codesOf(result) {
  return diagnosticsOf(result).map(diagnostic => diagnostic.code);
}

test('case 3: a malformed journey section is an error, never a verdict against the product', () => {
  const provider = makeProvider(makeDb(), manifestWithJourney(['node pass.js']));
  const result = provider.run({ subjectCandidateSetRef: SUBJECT, parameters: {} });
  assert.equal(result.outcome, 'error');
  const diagnostics = diagnosticsOf(result);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].code, 'journey-unavailable');
  assert.match(diagnostics[0].message, /journey section/);
  assert.equal(journeyResultsOf(result.evidenceRefs).length, 0,
    'an error receipt carries no journey:* result refs');
});

test('case 2: an executed non-zero exit is a completed failed verification with exactly one failed ref', () => {
  const provider = makeProvider(makeDb(), manifestWithJourney([
    { outcomeKey: 'result-a', command: 'node fail.js' },
  ]));
  const result = provider.run({ subjectCandidateSetRef: SUBJECT, parameters: {} });
  assert.equal(result.outcome, 'failed');
  assert.deepEqual(journeyResultsOf(result.evidenceRefs), [
    { outcomeKey: 'result-a', outcome: 'failed' },
  ]);
  assert.match(result.evidenceRefs[0], /^journey:result-a:failed:[a-f0-9]{64}$/);
  assert.ok(codesOf(result).includes('journey-outcome-failed'));
  assert.ok(!codesOf(result).includes('journey-outcome-timeout'));
  const diagnostic = diagnosticsOf(result).find(d => d.code === 'journey-outcome-failed');
  assert.match(diagnostic.message, /result-a/);
  // Actionable: the rework desk gets the command AND the failure output,
  // not just the content-addressed hash.
  assert.match(diagnostic.message, /command: node fail\.js/);
  assert.match(diagnostic.message, /assembly desk: fulfilment confirmation not received/);
});

test('case 1: an executed passing command verifies the product', () => {
  const provider = makeProvider(makeDb(), manifestWithJourney([
    { outcomeKey: 'result-a', command: 'node pass.js' },
  ]));
  const result = provider.run({ subjectCandidateSetRef: SUBJECT, parameters: {} });
  assert.equal(result.outcome, 'passed');
  assert.deepEqual(journeyResultsOf(result.evidenceRefs), [
    { outcomeKey: 'result-a', outcome: 'passed' },
  ]);
  assert.match(result.evidenceRefs[0], /^journey:result-a:passed:[a-f0-9]{64}$/);
  assert.deepEqual(codesOf(result), [], 'a passed receipt carries no failure diagnostics');
});

test('mixed outcomes: the receipt records per-outcome results and fails on any failed outcome', () => {
  const provider = makeProvider(makeDb(), manifestWithJourney([
    { outcomeKey: 'result-a', command: 'node pass.js' },
    { outcomeKey: 'result-b', command: 'node fail.js' },
  ]));
  const result = provider.run({ subjectCandidateSetRef: SUBJECT, parameters: {} });
  assert.equal(result.outcome, 'failed');
  assert.deepEqual(journeyResultsOf(result.evidenceRefs).sort((l, r) => l.outcomeKey.localeCompare(r.outcomeKey)), [
    { outcomeKey: 'result-a', outcome: 'passed' },
    { outcomeKey: 'result-b', outcome: 'failed' },
  ]);
  const failedRefs = result.evidenceRefs.filter(ref => /^journey:[^:]+:failed:/.test(ref));
  assert.equal(failedRefs.length, 1, 'exactly one journey:<key>:failed:<sha> ref');
});

test('a definitive (passed) receipt is replayed verbatim instead of re-executing', () => {
  const db = makeDb();
  // The manifest names a command that does not exist in the frozen tree: if
  // the provider re-executed, the result could not be this receipt.
  const provider = makeProvider(db, manifestWithJourney([
    { outcomeKey: 'result-a', command: 'node absent.js' },
  ]));
  const replayRefs = [`journey:result-a:passed:${'b'.repeat(64)}`];
  db.prepare(
    `INSERT INTO factory_check_receipts
      (check_receipt_ref, subject_candidate_set_ref, provider_id, provider_digest, outcome, evidence_refs)
     VALUES ('check-receipt/1', ?, ?, ?, 'passed', ?)`,
  ).run(SUBJECT, DEVELOPMENT_JOURNEY_CHECK_PROVIDER_ID, DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST,
    JSON.stringify(replayRefs));
  const result = provider.run({ subjectCandidateSetRef: SUBJECT, parameters: {} });
  assert.equal(result.outcome, 'passed');
  assert.deepEqual(result.evidenceRefs, replayRefs);
});

test('an error receipt is NOT replayed — the indeterminate check is re-run', () => {
  const db = makeDb();
  const provider = makeProvider(db, manifestWithJourney([
    { outcomeKey: 'result-a', command: 'node pass.js' },
  ]));
  db.prepare(
    `INSERT INTO factory_check_receipts
      (check_receipt_ref, subject_candidate_set_ref, provider_id, provider_digest, outcome, evidence_refs)
     VALUES ('check-receipt/1', ?, ?, ?, 'error', ?)`,
  ).run(SUBJECT, DEVELOPMENT_JOURNEY_CHECK_PROVIDER_ID, DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST,
    JSON.stringify([]));
  const result = provider.run({ subjectCandidateSetRef: SUBJECT, parameters: {} });
  assert.equal(result.outcome, 'passed', 'the provider executed fresh instead of replaying the error');
});

test('conflicting definitive receipts are an error (journey-receipt-conflict), not a verdict', () => {
  const db = makeDb();
  const provider = makeProvider(db, manifestWithJourney([
    { outcomeKey: 'result-a', command: 'node pass.js' },
  ]));
  const insert = db.prepare(
    `INSERT INTO factory_check_receipts
      (check_receipt_ref, subject_candidate_set_ref, provider_id, provider_digest, outcome, evidence_refs)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  insert.run('check-receipt/1', SUBJECT, DEVELOPMENT_JOURNEY_CHECK_PROVIDER_ID,
    DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST, 'passed', JSON.stringify([`journey:result-a:passed:${'b'.repeat(64)}`]));
  insert.run('check-receipt/2', SUBJECT, DEVELOPMENT_JOURNEY_CHECK_PROVIDER_ID,
    DEVELOPMENT_JOURNEY_CHECK_PROVIDER_DIGEST, 'failed', JSON.stringify([`journey:result-a:failed:${'c'.repeat(64)}`]));
  const result = provider.run({ subjectCandidateSetRef: SUBJECT, parameters: {} });
  assert.equal(result.outcome, 'error');
  assert.deepEqual(codesOf(result), ['journey-receipt-conflict']);
});

test('an absent journey section passes with an explicit note (settlement still blocks on coverage)', () => {
  const provider = makeProvider(makeDb(), {
    sourceCandidate: { schema: INTEGRATED_SOURCE_CANDIDATE_SCHEMA, ref: SOURCE_REF, hash: SOURCE_HASH },
    targets: [{ key: 'primary', readiness: {} }],
  });
  const result = provider.run({ subjectCandidateSetRef: SUBJECT, parameters: {} });
  assert.equal(result.outcome, 'passed');
  assert.deepEqual(codesOf(result), ['journey-section-absent']);
  assert.equal(journeyResultsOf(result.evidenceRefs).length, 0);
});

test('classifyCommandError: numeric status → executed product failure (case 2, journey-outcome-failed)', () => {
  const error = Object.assign(new Error('Command failed: node fail.js'), { status: 3 });
  assert.deepEqual(classifyCommandError(error), { kind: 'executed-failed' });
  // node itself ran and could not find the script INSIDE the tree — a
  // product failure (the tool ran; the tree lacks the file), unlike the
  // tool itself being absent.
  const nodeExit = Object.assign(new Error('Command failed: node missing.js'), { status: 1 });
  assert.deepEqual(classifyCommandError(nodeExit), { kind: 'executed-failed' });
});

test('classifyCommandError: shell not-found / not-executable statuses → not-executed (case 3)', () => {
  // 127 / 126 — POSIX sh: command not found / not executable.
  for (const status of [126, 127]) {
    const error = Object.assign(new Error('shell: command not found'), { status });
    assert.deepEqual(classifyCommandError(error), { kind: 'not-executed' }, `status ${status}`);
  }
  // 9009 — cmd.exe ERRORLEVEL for an unrecognized command, as propagated by
  // wrappers that surface it as the process exit code.
  const cmdMiss = Object.assign(new Error('Command failed'), { status: 9009 });
  assert.deepEqual(classifyCommandError(cmdMiss), { kind: 'not-executed' });
});

test('host evidence: a nonexistent command through shell:true is pinned to this host\'s observed status', () => {
  let thrown;
  try {
    execFileSync('definitely-not-a-command-journey-probe-9x7', {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: true,
      windowsHide: true,
      timeout: 30_000,
    });
    assert.fail('expected the nonexistent command to fail');
  } catch (error) {
    thrown = error;
  }
  assert.equal(typeof thrown.status, 'number', 'the shell exit must carry a numeric status');
  if (process.platform === 'win32') {
    // Measured on this host (and pinned so a future Windows/Node change that
    // makes 9009 visible flips this test loudly): cmd.exe sets ERRORLEVEL
    // 9009 for an unrecognized command but its PROCESS exit code is 1.
    assert.equal(thrown.status, 1,
      'observed cmd.exe process exit code changed — re-evaluate SHELL_COMMAND_NOT_FOUND_STATUSES');
    assert.deepEqual(classifyCommandError(thrown), { kind: 'executed-failed' },
      'the raw shell error alone cannot tell tool-absent from product-failure on this host'
      + ' — the routing split comes from the pre-execution probe (see the wiring tests)');
  } else {
    // POSIX sh: 127 not found / 126 not executable.
    assert.ok([126, 127].includes(thrown.status), 'observed status=' + thrown.status);
    assert.deepEqual(classifyCommandError(thrown), { kind: 'not-executed' });
  }
});

test('wiring: a nonexistent tool through the real provider path is case 3 (journey-command-unavailable)', () => {
  // The certifier's-typo scenario, executed for real and deterministically
  // on every host: the pre-execution probe resolves the first token through
  // the same shell (`where` on win32, `command -v` on POSIX) and refuses to
  // run anything.
  const missingTool = 'definitely-not-a-command-journey-probe-9x7';
  const provider = makeProvider(makeDb(), manifestWithJourney([
    { outcomeKey: 'result-a', command: missingTool },
  ]));
  const result = provider.run({ subjectCandidateSetRef: SUBJECT, parameters: {} });
  assert.equal(result.outcome, 'error');
  assert.deepEqual(codesOf(result), ['journey-command-unavailable']);
  const diagnostic = diagnosticsOf(result)[0];
  assert.match(diagnostic.message, new RegExp(missingTool), 'names the unresolved program');
  assert.match(diagnostic.message, /result-a/, 'names the outcome key');
  assert.match(diagnostic.message, /nothing of the product was executed/);
  assert.equal(journeyResultsOf(result.evidenceRefs).length, 0,
    'an unavailable receipt carries no journey:* result refs');
});

test('wiring: a compound command is NOT pre-blocked — skip-probe path, classified by exit code', () => {
  // `cd somewhere && nonexistent` carries a shell operator: the probe is
  // skipped (fail-open) and the command executes as today. `cd somewhere`
  // fails first, so the shell exits non-zero without ever reaching the
  // missing tool — an executed failure (case 2), never a pre-blocked
  // "unavailable".
  const provider = makeProvider(makeDb(), manifestWithJourney([
    { outcomeKey: 'result-a', command: 'cd somewhere && definitely-not-a-command-journey-probe-9x7' },
  ]));
  const result = provider.run({ subjectCandidateSetRef: SUBJECT, parameters: {} });
  assert.equal(result.outcome, 'failed');
  assert.deepEqual(journeyResultsOf(result.evidenceRefs), [
    { outcomeKey: 'result-a', outcome: 'failed' },
  ]);
  assert.ok(codesOf(result).includes('journey-outcome-failed'));
  assert.ok(!codesOf(result).includes('journey-command-unavailable'));
});

test('classifyCommandError: killed on timeout (killed+signal, null status) → executed failure (journey-outcome-timeout)', () => {
  const killed = Object.assign(new Error('Command was killed with SIGTERM'), {
    status: null, killed: true, signal: 'SIGTERM',
  });
  assert.deepEqual(classifyCommandError(killed), { kind: 'executed-timeout' });
  const signalled = Object.assign(new Error('terminated'), { signal: 'SIGKILL' });
  assert.deepEqual(classifyCommandError(signalled), { kind: 'executed-timeout' });
});

test('classifyCommandError: spawn failure without status (ENOENT) → not-executed (case 3, journey-command-unavailable)', () => {
  const enoent = Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT', errno: -4058 });
  assert.deepEqual(classifyCommandError(enoent), { kind: 'not-executed' });
  assert.deepEqual(classifyCommandError(new Error('fork failed')), { kind: 'not-executed' });
});

test('planProgramProbe: plain tokens are probed; operators, expansions and builtins skip (fail-open)', () => {
  assert.deepEqual(planProgramProbe('node test.js'), { kind: 'probe', program: 'node' });
  assert.deepEqual(planProgramProbe('  pytest -q  '), { kind: 'probe', program: 'pytest' });
  assert.deepEqual(planProgramProbe('C:\\tools\\tool.exe /run'),
    { kind: 'probe', program: 'C:\\tools\\tool.exe' });
  for (const command of [
    // Shell operators / expansions: never pre-blocked, classified by exit code.
    'cd somewhere && nonexistent',
    'a | b',
    'a || b',
    'a; b',
    'a > out.txt',
    'a < in.txt',
    'echo $HOME',
    'run `inner`',
    'set X 1%2%',
    // Shell builtins / keywords in the first token.
    'cd build',
    'SET X=1',
    'call other.bat',
    'echo done',
    'exit 1',
    'if x y',
    'for f in list',
    'export A=1',
    'env VAR=1 tool',
    'source ./x.sh',
    '. ./x.sh',
    '',
  ]) {
    assert.deepEqual(planProgramProbe(command), { kind: 'skip' }, JSON.stringify(command));
  }
});

test('readJourneySection: valid, absent and malformed sections', () => {
  const valid = readJourneySection(manifestWithJourney([
    { outcomeKey: 'result-a', command: 'node pass.js' },
  ]));
  assert.deepEqual(valid, { ok: true, entries: [{ outcomeKey: 'result-a', command: 'node pass.js' }] });
  const absent = readJourneySection({ targets: [{ key: 'primary', readiness: {} }] });
  assert.deepEqual(absent, { ok: true, entries: [] });
  for (const malformed of [42, [], [{ outcomeKey: 'result-a' }], [{ outcomeKey: '', command: 'x' }],
    [{ outcomeKey: 'a', command: '' }], [{ outcomeKey: 'a', command: 'x' }, { outcomeKey: 'a', command: 'y' }]]) {
    const parsed = readJourneySection(manifestWithJourney(malformed));
    assert.equal(parsed.ok, false, `expected malformed: ${JSON.stringify(malformed)}`);
    assert.equal(typeof parsed.reason, 'string');
  }
});
