import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import { sha256Hex } from '../../../dist/shared/canonical-json.js';
import { readAcceptedCoverage } from '../../../dist/modules/development/application/development-accepted-coverage.js';
import { decodeScenarioMap, validateAcceptedCoverage } from '../../../dist/modules/development/domain/scenario-map.js';
import { decodeOutcomeMap } from '../../../dist/process-modules/application/outcome-map-contract.js';

// T02 — specific-source coverage. A source success statement that never became
// an accepted outcome is a reportable formalization-baseline finding. A broad
// source from the same document that references every AC must NOT clear it,
// and remapping the step to an unrelated outcome's criteria cannot clear it.

const sha256 = content => createHash('sha256').update(content, 'utf8').digest('hex');

const PRD_CONTENT = [
  '# Product Requirements',
  '',
  '## Success and quality',
  '',
  '- Success: the customer turns an order into a receipt;',
  '- Success: the manager sees the daily total.',
  '',
].join('\n');

const UC_CONTENT = '# UC-1 — Order to receipt\n\nA customer starts from the order page and receives a receipt.\n';

function outcome(key, anchor, criterionId, useCaseCode) {
  return {
    key,
    source: { artifactId: 10, anchor, statement: anchor },
    beneficiary: key === 'result-a' ? 'customer' : 'manager',
    start: { trigger: 'page opened', authorizedInputs: ['account is signed in'], assumptions: [] },
    progress: [{
      key: key + '-step', useCaseCode, actor: 'user',
      requires: [{ condition: 'account is signed in', origin: 'authorized' }],
      produces: ['observable result'],
    }],
    finish: { observable: 'result visible', falsifiers: [] },
    wholeResultCheck: {
      entry: 'app/' + key + '.ts', setup: [], criticalHandoffs: [],
      expectedEnd: 'result visible',
    },
    atomicCriterionIds: [criterionId],
  };
}

function outcomeMapPayload(outcomes) {
  return {
    schemaVersion: 'factory.outcome-map.v1',
    outcomes,
    handoffs: [],
    unresolvedGaps: [],
  };
}

/** In-memory accepted baseline: PRD 10 (two obligations), UC 11, and an
 *  optional OUTCOME_MAP artifact 12. AC 101 and 102 both trace the PRD; AC
 *  101 also traces the UC, so every artifact has a linked criterion. */
function fixture({ outcomeMap: mapMode, formalizationVersion, contractShape = 'certificate' }) {
  // 'none'    — the contract predates OUTCOME_MAP artifacts (legacy baseline).
  // 'partial' — only success-1 became an accepted outcome; success-2 was lost.
  // 'full'    — the paired green case: every obligation has its outcome.
  const outcomes = mapMode === 'none' ? []
    : mapMode === 'partial'
      ? [outcome('result-a', 'PRD-10:success-1', 101, 'UC-1')]
      : [
        outcome('result-a', 'PRD-10:success-1', 101, 'UC-1'),
        outcome('result-b', 'PRD-10:success-2', 102, 'UC-1'),
      ];
  const withOutcomeMap = mapMode !== 'none';
  const mapPayload = outcomeMapPayload(outcomes);
  const mapContent = JSON.stringify(mapPayload, null, 2);
  const repository = mkdtempSync(join(tmpdir(), 'saga-coverage-'));
  const files = new Map([
    [10, ['docs/formalization/PRD.md', PRD_CONTENT]],
    [11, ['docs/formalization/UC-1.md', UC_CONTENT]],
    ...(withOutcomeMap ? [[12, ['docs/formalization/OUTCOME_MAP.json', mapContent]]] : []),
  ]);
  for (const [, [path, content]] of files) {
    mkdirSync(join(repository, path, '..'), { recursive: true });
    writeFileSync(join(repository, path), content);
  }
  const hashes = new Map([...files].map(([id, [, content]]) => [id, sha256(content)]));
  // The REAL persisted certificate shape (Formalization settlement): the
  // bundle names the map artifact id among the bundle's ids and hashes; the
  // map's exact reference sits at the payload top level next to `srs`. The
  // fabricated shapes below exist only to prove the reader refuses them.
  const mapReference = { schema: 'artifact', ref: 'artifact:12', hash: hashes.get(12) };
  const bundle = {
    prdArtifactId: 10,
    ucArtifactIds: [11],
    ...(withOutcomeMap && contractShape !== 'reference-only' ? { outcomeMapArtifactId: 12 } : {}),
    ...(withOutcomeMap && contractShape === 'bundle-only' ? { outcomeMap: mapReference } : {}),
  };
  const contract = {
    bundle,
    ...(withOutcomeMap && contractShape !== 'bundle-only' ? { outcomeMap: mapReference } : {}),
    artifactHashes: Object.fromEntries([...hashes]),
    traceIds: [1, 2, 3],
    traceDigest: null,
  };
  const traces = [
    { id: 1, sourceArtifactId: 101, targetType: 'artifact', targetId: 10, linkType: 'derived_from' },
    { id: 2, sourceArtifactId: 102, targetType: 'artifact', targetId: 10, linkType: 'derived_from' },
    { id: 3, sourceArtifactId: 101, targetType: 'artifact', targetId: 11, linkType: 'derived_from' },
  ];
  contract.traceDigest = sha256Hex(traces);
  const contractHash = sha256Hex(JSON.parse(JSON.stringify(contract)));
  // The contract row is joined with its Formalization ProcessRun: a module
  // that always writes the map (>= 1.1.0) makes its absence a baseline fault,
  // while a contract written before the map existed legitimately carries none.
  const version = formalizationVersion ?? (mapMode === 'none' ? '1.0.0' : '1.1.0');
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE factory_formalization_solution_contracts (id INTEGER PRIMARY KEY, process_run_id INTEGER, payload TEXT, content_hash TEXT);
    CREATE TABLE factory_process_runs (id INTEGER PRIMARY KEY, module_name TEXT, module_version TEXT);
    CREATE TABLE artifacts (id INTEGER PRIMARY KEY, code TEXT, status TEXT, drift_state TEXT,
      content_hash TEXT, path TEXT, project_repository_id INTEGER, type TEXT);
    CREATE TABLE artifact_traces (id INTEGER PRIMARY KEY, source_id INTEGER, target_id INTEGER,
      target_type TEXT, link_type TEXT);
    CREATE TABLE project_repositories (id INTEGER PRIMARY KEY, local_path TEXT);
  `);
  db.prepare('INSERT INTO factory_process_runs VALUES (7, ?, ?)').run('solution-formalization', version);
  db.prepare('INSERT INTO factory_formalization_solution_contracts VALUES (1, 7, ?, ?)')
    .run(JSON.stringify(contract), contractHash);
  for (const [id, [path]] of files) {
    const type = id === 10 ? 'PRD' : id === 11 ? 'UC' : 'OUTCOME_MAP';
    const code = id === 10 ? 'PRD' : id === 11 ? 'UC-1' : 'OUTCOME_MAP';
    db.prepare('INSERT INTO artifacts (id, code, status, drift_state, content_hash, path, project_repository_id, type) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, code, 'accepted', 'clean', hashes.get(id), path, 1, type);
  }
  for (const trace of traces) {
    db.prepare('INSERT INTO artifact_traces VALUES (?, ?, ?, ?, ?)')
      .run(trace.id, trace.sourceArtifactId, trace.targetId, trace.targetType, trace.linkType);
  }
  db.prepare('INSERT INTO project_repositories VALUES (1, ?)').run(repository);
  const developmentCase = {
    solutionContract: { schema: 'factory.solution-contract-certificate.v1', ref: 'formalization-solution-contract:1', hash: contractHash },
    acceptanceCriteria: [
      { artifactId: 101, code: 'AC-1', acceptedHash: 'h101', implementationRequired: true, criticality: 'blocker' },
      { artifactId: 102, code: 'AC-2', acceptedHash: 'h102', implementationRequired: true, criticality: 'blocker' },
    ],
  };
  return { db, developmentCase };
}

const step = (key, criterionIds, extra = {}) => ({
  key, scenario: 'journey', action: 'act', expected: 'observable',
  participants: ['user', 'system'], acceptanceCriterionIds: criterionIds, ...extra,
});

test('characterized pass-through: without an accepted outcome map a broad source clears any obligation it merely intersects', () => {
  const { db, developmentCase } = fixture({ outcomeMap: 'none' });
  const coverage = readAcceptedCoverage(db, developmentCase);
  assert.equal(coverage.outcomeMap, null);
  // Both PRD obligations share the same trace-reachable criterion pool.
  const broad = coverage.sources.find(source => source.key === 'PRD-10:success-2');
  assert.deepEqual([...broad.acceptanceCriterionIds].sort(), [101, 102]);
  // Today's rule: the broad intersection clears the second obligation even
  // though nothing in the plan establishes ITS result.
  const map = decodeScenarioMap({
    schemaVersion: 'factory.scenario-map.v1',
    steps: [
      step('order', [101], { sourceRefs: ['UC-1', 'PRD-10:success-1'] }),
      step('report', [102], { sourceRefs: ['PRD-10:success-2'] }),
    ],
  });
  assert.equal(map.ok, true, map.errors?.join('; '));
  assert.deepEqual(validateAcceptedCoverage(map.value, coverage), []);
});

test('with an accepted outcome map, a source no outcome references is a reportable formalization-baseline finding', () => {
  const { db, developmentCase } = fixture({ outcomeMap: 'partial' });
  const coverage = readAcceptedCoverage(db, developmentCase);
  // The map deliberately covers only success-1; success-2 never became an outcome.
  assert.deepEqual(coverage.sources.find(s => s.key === 'PRD-10:success-2').outcomeKeys, []);
  assert.deepEqual(coverage.sources.find(s => s.key === 'PRD-10:success-1').outcomeKeys, ['result-a']);
  const map = decodeScenarioMap({
    schemaVersion: 'factory.scenario-map.v1',
    steps: [
      step('order', [101], { sourceRefs: ['UC-1', 'PRD-10:success-1'], outcomeKey: 'result-a' }),
      step('report', [102], { sourceRefs: ['PRD-10:success-2'] }),
    ],
  });
  const errors = validateAcceptedCoverage(map.value, coverage);
  assert.ok(errors.some(error => error.includes('formalization-baseline:PRD-10:success-2')
    && error.includes('no accepted outcome references this accepted goal')
    && error.includes('formalization-baseline review required')),
  errors.join('; '));
});

test('broad intersection and remapping to an unrelated outcome cannot clear the missing source', () => {
  const { db, developmentCase } = fixture({ outcomeMap: 'full' });
  const coverage = readAcceptedCoverage(db, developmentCase);
  // The step names result-a — the outcome owned by success-1 — against
  // success-2, and exercises result-a's criterion. Specific-source binding
  // rejects the remap; the broad criterion pool never enters the decision.
  const map = decodeScenarioMap({
    schemaVersion: 'factory.scenario-map.v1',
    steps: [
      step('order', [101], { sourceRefs: ['UC-1', 'PRD-10:success-1'], outcomeKey: 'result-a' }),
      step('report', [102], { sourceRefs: ['PRD-10:success-2'], outcomeKey: 'result-a' }),
    ],
  });
  const errors = validateAcceptedCoverage(map.value, coverage);
  assert.ok(errors.some(error => error.includes('scenario-map:PRD-10:success-2')
    && error.includes('must name one of the accepted outcomes')
    && error.includes('result-b')),
  'a broad/unrelated outcome reference must not clear the source: ' + errors.join('; '));
});

test('paired green case: restoring the missing outcome admits the plan', () => {
  // Same fixture, but the outcome map now covers BOTH obligations.
  const { db, developmentCase } = fixture({ outcomeMap: 'full' });
  // Rebuild the map artifact content with both outcomes (already the case) and
  // reference each source through its own outcome.
  const coverage = readAcceptedCoverage(db, developmentCase);
  const map = decodeScenarioMap({
    schemaVersion: 'factory.scenario-map.v1',
    steps: [
      step('order', [101], { sourceRefs: ['UC-1', 'PRD-10:success-1'], outcomeKey: 'result-a' }),
      step('report', [102], { sourceRefs: ['PRD-10:success-2'], outcomeKey: 'result-b' }),
    ],
  });
  assert.deepEqual(validateAcceptedCoverage(map.value, coverage), []);
});

test('an outcome step that names its source outcome but exercises none of its criteria is rejected', () => {
  const { db, developmentCase } = fixture({ outcomeMap: 'full' });
  const coverage = readAcceptedCoverage(db, developmentCase);
  const map = decodeScenarioMap({
    schemaVersion: 'factory.scenario-map.v1',
    steps: [
      step('order', [102], { sourceRefs: ['UC-1'], outcomeKey: 'result-a' }),
      step('report', [102], { sourceRefs: ['PRD-10:success-2'], outcomeKey: 'result-b' }),
    ],
  });
  const errors = validateAcceptedCoverage(map.value, coverage);
  assert.ok(errors.some(error => error.includes('UC-1') && error.includes('exercises none of its accepted atomic criteria')),
  errors.join('; '));
});

test('the fixture outcome map itself is structurally sound (the gap is in Development coverage, not the map)', () => {
  const { db, developmentCase } = fixture({ outcomeMap: 'full' });
  const coverage = readAcceptedCoverage(db, developmentCase);
  const decoded = decodeOutcomeMap(coverage.outcomeMap);
  assert.equal(decoded.ok, true);
  assert.deepEqual(coverage.outcomeMap.outcomes.map(o => o.key), ['result-a', 'result-b']);
});

test('the reader binds the map through the certificate\'s top-level reference, exactly as Formalization persists it', () => {
  // The persisted certificate names the artifact in the bundle and carries its
  // exact reference at the top level; the reader follows THAT reference.
  const { db, developmentCase } = fixture({ outcomeMap: 'full' });
  const contract = JSON.parse(db.prepare('SELECT payload FROM factory_formalization_solution_contracts WHERE id=1').get().payload);
  assert.equal(contract.bundle.outcomeMapArtifactId, 12);
  assert.equal(contract.outcomeMap.ref, 'artifact:12');
  const coverage = readAcceptedCoverage(db, developmentCase);
  assert.equal(coverage.outcomeMap.outcomes.length, 2);
});

test('a map written under a different shape than Formalization persists is a named mismatch, never a silent legacy fallback', () => {
  for (const contractShape of ['bundle-only', 'reference-only']) {
    const { db, developmentCase } = fixture({ outcomeMap: 'full', contractShape });
    assert.throws(() => readAcceptedCoverage(db, developmentCase),
      /formalization-baseline: accepted outcome map reference mismatch/, contractShape);
  }
});

test('a contract written by a Formalization that always writes the map, but carrying none, is refused by name', () => {
  // Whole-result verification cannot be silently disabled for a new workflow:
  // the absence of mandatory material is a baseline fault with an owner.
  const { db, developmentCase } = fixture({ outcomeMap: 'none', formalizationVersion: '1.1.0' });
  assert.throws(() => readAcceptedCoverage(db, developmentCase),
    /formalization-baseline: accepted outcome map required .*solution-formalization@1\.1\.0/);
});

test('a contract written before the map existed legitimately carries none (legacy tolerance is explicit)', () => {
  const { db, developmentCase } = fixture({ outcomeMap: 'none', formalizationVersion: '1.0.0' });
  assert.equal(readAcceptedCoverage(db, developmentCase).outcomeMap, null);
});
