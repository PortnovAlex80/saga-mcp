// Formalization outcome composition (T01 + T03 shape).
//
// The deceptively complete example: a PRD with two functional requirements,
// two use cases that cover every requirement, acceptance criteria with exact
// trace edges — and one UC whose precondition ("the flight view is already
// present") has NO supplier anywhere in the contract. Every id, owner, trace
// and count is valid; only the operation that ESTABLISHES the precondition is
// missing.
//
// Part 1 characterizes today's structural gates: the contract validator and
// the reconciliation reverse-coverage report NO gap for this contract.
// Part 2 asserts the accepted-outcome-map gate: the defective map (supplier
// omitted) is rejected at the model-use-cases author gate, the paired map
// (supplier restored) passes, and an intact T03 map — two independent
// outcomes, one cross-UC handoff, one legitimate optional branch — passes
// without invented steps or forced links.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';

import {
  buildContractSnapshot,
  findContractGap,
} from '../../dist/modules/formalization/application/formalization-contract-analysis.js';
import {
  OUTCOME_MAP_ACCEPTANCE_GATE_PROVIDER_ID,
  OUTCOME_MAP_USE_CASE_GATE_PROVIDER_ID,
  createOutcomeMapGateProvider,
} from '../../dist/modules/formalization/application/outcome-map-gate.js';
import {
  decodeOutcomeMap,
  outcomeMapSemanticDigest,
  validateOutcomeMap,
} from '../../dist/process-modules/application/outcome-map-contract.js';
import { decodeCheckDiagnostic } from '../../dist/process-modules/domain/workplace/check-diagnostic.js';
import {
  submissionValidationContentDigest,
  submissionValidationMemberKey,
} from '../../dist/process-modules/application/submission-validation-receipt-authority.js';
import { sha256Hex } from '../../dist/shared/canonical-json.js';

// ---------------------------------------------------------------------------
// Synthetic contract: all ids/owners/traces valid, one unsourced precondition.
// ---------------------------------------------------------------------------

const ARTIFACTS = [
  { id: 1, type: 'brief', code: 'REQ-8', status: 'accepted' },
  { id: 2, type: 'PRD', code: 'PRD-8', status: 'accepted' },
  { id: 3, type: 'FR', code: 'FR-1', status: 'accepted' }, // fly to the station
  { id: 4, type: 'FR', code: 'FR-2', status: 'accepted' }, // dock safely
  { id: 5, type: 'UC', code: 'UC-1', status: 'accepted' }, // fly the ship
  { id: 6, type: 'UC', code: 'UC-2', status: 'accepted' }, // dock the ship
  { id: 7, type: 'AC', code: 'AC-1', status: 'accepted' }, // verifies UC-1/FR-1
  { id: 8, type: 'AC', code: 'AC-2', status: 'accepted' }, // verifies UC-2/FR-2
];

const TRACES = [
  { id: 1, source: 2, target: 1, type: 'artifact', link: 'derived_from' }, // PRD -> brief
  { id: 2, source: 3, target: 2, type: 'artifact', link: 'derived_from' }, // FR-1 -> PRD
  { id: 3, source: 4, target: 2, type: 'artifact', link: 'derived_from' }, // FR-2 -> PRD
  { id: 4, source: 5, target: 2, type: 'artifact', link: 'derived_from' }, // UC-1 -> PRD
  { id: 5, source: 5, target: 3, type: 'artifact', link: 'covers' }, // UC-1 covers FR-1
  { id: 6, source: 6, target: 2, type: 'artifact', link: 'derived_from' }, // UC-2 -> PRD
  { id: 7, source: 6, target: 4, type: 'artifact', link: 'covers' }, // UC-2 covers FR-2
  { id: 8, source: 7, target: 5, type: 'artifact', link: 'derived_from' }, // AC-1 -> UC-1
  { id: 9, source: 7, target: 3, type: 'artifact', link: 'derived_from' }, // AC-1 -> FR-1
  { id: 10, source: 8, target: 6, type: 'artifact', link: 'derived_from' }, // AC-2 -> UC-2
  { id: 11, source: 8, target: 4, type: 'artifact', link: 'derived_from' }, // AC-2 -> FR-2
];

const artifactRow = a => ({
  id: a.id, projectId: 1, epicId: 10, type: a.type, code: a.code,
  status: a.status, contentHash: sha256Hex(`content-${a.id}`),
  acceptedHash: sha256Hex(`content-${a.id}`), driftState: 'clean', tags: '', metadata: '',
});

function inMemoryGraphPort() {
  const byId = new Map(ARTIFACTS.map(a => [a.id, artifactRow(a)]));
  const traceById = new Map(TRACES.map(t => [t.id, {
    id: t.id, sourceArtifactId: t.source, targetType: t.type, targetId: t.target, linkType: t.link,
  }]));
  return {
    readArtifactsByIds: ids => ids.map(id => byId.get(id)).filter(Boolean),
    readTracesByIds: ids => ids.map(id => traceById.get(id)).filter(Boolean),
    readOutgoingArtifactTraces: sources => [...traceById.values()]
      .filter(t => sources.includes(t.sourceArtifactId)),
  };
}

test('characterization: the unsourced precondition passes every structural gate today', () => {
  const snapshot = buildContractSnapshot(inMemoryGraphPort(), ARTIFACTS.map(artifactRow));
  // The per-phase validator (model-use-cases) and the reconciliation
  // reverse-coverage both see a complete contract.
  assert.equal(findContractGap(snapshot, { product: true, useCases: true }), null);
  assert.equal(findContractGap(snapshot, {
    product: true, useCases: true, acceptance: true, reconciliation: true,
  }), null);
});

// ---------------------------------------------------------------------------
// Maps. The flight domain mirrors the motivating example: UC-2 (dock) assumes
// "the flight view is already present"; only the author can say who supplies
// it.
// ---------------------------------------------------------------------------

/** Defective: the dock step assumes the flight view; no step supplies it. */
function defectiveMap() {
  return {
    schemaVersion: 'factory.outcome-map.v1',
    parentArtifactId: 2, // the PRD anchors the first map
    outcomes: [{
      key: 'fly-and-dock',
      source: { artifactId: 2, anchor: 'PRD-8:success-1', statement: 'A pilot flies to the station and docks.' },
      beneficiary: 'pilot',
      start: { trigger: 'mission start', authorizedInputs: ['mission authorized'], assumptions: [] },
      progress: [
        {
          key: 'approach', useCaseCode: 'UC-1', actor: 'pilot',
          requires: [{ condition: 'mission authorized', origin: 'authorized' }],
          produces: ['flight view'],
        },
        {
          key: 'dock', useCaseCode: 'UC-2', actor: 'pilot',
          // The unsourced precondition: nothing above supplies the flight view.
          requires: [{ condition: 'flight view', origin: 'supplied' }],
          produces: ['docked ship'],
        },
      ],
      finish: { observable: 'ship docked', falsifiers: ['collision alarm during docking'] },
      wholeResultCheck: {
        entry: 'mission start', setup: ['docked ship, mission authorized'],
        criticalHandoffs: ['h-flight'], expectedEnd: 'docked ship reported',
      },
      atomicCriterionIds: [7, 8],
    }],
    handoffs: [
      { id: 'h-flight', fromStepKey: 'approach', toStepKey: 'dock', transfers: 'flight view', compatibility: 'same nav state' },
    ],
    unresolvedGaps: [],
  };
}

/** Intact T03 map: two independent outcomes, one cross-UC handoff, one
 *  legitimate optional branch. No forced links between the goals. */
function intactMap() {
  return {
    schemaVersion: 'factory.outcome-map.v1',
    parentArtifactId: 2,
    outcomes: [
      {
        key: 'fly-and-dock',
        source: { artifactId: 2, anchor: 'PRD-8:success-1', statement: 'A pilot flies to the station and docks.' },
        beneficiary: 'pilot',
        start: { trigger: 'mission start', authorizedInputs: ['mission authorized'], assumptions: [] },
        progress: [
          {
            key: 'approach', useCaseCode: 'UC-1', actor: 'pilot',
            requires: [{ condition: 'mission authorized', origin: 'authorized' }],
            produces: ['flight view'],
          },
          {
            key: 'dock', useCaseCode: 'UC-2', actor: 'pilot',
            requires: [{ condition: 'flight view', origin: 'supplied', supplierStepKey: 'approach' }],
            produces: ['docked ship'],
          },
          {
            key: 'abort', useCaseCode: 'UC-1', actor: 'pilot',
            alternativeOf: 'approach',
            requires: [{ condition: 'flight view', origin: 'supplied', supplierStepKey: 'approach' }],
            produces: ['ship back at start'],
            failure: 'docking corridor blocked',
          },
        ],
        finish: { observable: 'ship docked', falsifiers: ['collision alarm during docking'] },
        wholeResultCheck: {
          entry: 'mission start', setup: ['docked ship, mission authorized'],
          criticalHandoffs: ['h-flight'], expectedEnd: 'docked ship reported',
        },
        atomicCriterionIds: [7],
      },
      {
        key: 'post-flight-report',
        source: { artifactId: 2, anchor: 'PRD-8:success-2', statement: 'The operator sees the flight report.' },
        beneficiary: 'operator',
        start: { trigger: 'report request', authorizedInputs: ['operator account'], assumptions: [] },
        progress: [
          {
            key: 'compile-report', useCaseCode: 'UC-2', actor: 'system',
            requires: [{ condition: 'docked ship', origin: 'supplied', supplierStepKey: 'dock' }],
            produces: ['flight report'],
          },
        ],
        finish: { observable: 'report visible', falsifiers: [] },
        wholeResultCheck: {
          entry: 'report request', setup: ['docked ship'],
          criticalHandoffs: ['h-report'], expectedEnd: 'report visible',
        },
        atomicCriterionIds: [8],
      },
    ],
    handoffs: [
      { id: 'h-flight', fromStepKey: 'approach', toStepKey: 'dock', transfers: 'flight view', compatibility: 'same nav state' },
      { id: 'h-report', fromStepKey: 'dock', toStepKey: 'compile-report', transfers: 'docked ship record', compatibility: 'same mission id' },
    ],
    unresolvedGaps: [],
  };
}

const decoded = payload => {
  const result = decodeOutcomeMap(payload);
  assert.equal(result.ok, true, result.errors?.join('; '));
  return result.value;
};

test('new gate reference: the intact T03 map resolves with no errors and no gaps', () => {
  const validation = validateOutcomeMap(decoded(intactMap()), {
    acceptedUseCaseCodes: new Set(['UC-1', 'UC-2']),
    acceptedCriterionIds: new Set([7, 8]),
  });
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(validation.gaps, []);
  // The optional branch (abort, alternativeOf approach) carries no invented
  // step and no forced link between the two independent outcomes.
  const map = decoded(intactMap());
  assert.equal(map.outcomes.length, 2);
  assert.equal(map.outcomes[1].progress.length, 1);
});

// ---------------------------------------------------------------------------
// Gate fixture: exact author CandidateSet + sealed validation receipt.
// ---------------------------------------------------------------------------

const WORKPLACE = {
  processRunId: 1,
  moduleRef: 'solution-formalization@1.1.0',
  productionCellId: 'formalization-use-cases',
  workKey: 'singleton',
};
const SUBJECT = 'candidate-set/author-use-cases';
const USE_CASE_VALIDATOR = {
  validatorId: 'formalization.use-cases.v1',
  validatorVersion: '1.0.0',
  nodeId: 'model-use-cases',
};
const ACCEPTANCE_VALIDATOR = {
  validatorId: 'formalization.acceptance-contract.v1',
  validatorVersion: '1.0.0',
  nodeId: 'define-acceptance-contract',
};
const FIRST_MAP_ARTIFACT_ID = 9;
const SUCCESSOR_MAP_ARTIFACT_ID = 10;
const TEMP_ROOT = mkdtempSync(path.join(os.tmpdir(), 'outcome-composition-'));

/**
 * Build the exact-authority fixture: an author CandidateSet whose sealed
 * production revision carries the base contract validation receipt; the
 * receipt's validated artifact set covers the synthetic contract plus the
 * OUTCOME_MAP artifact(s).
 */
function gateFixture({
  validator = USE_CASE_VALIDATOR,
  mapPayload,
  maps = 'first', // 'first' | 'successor' | 'none' | 'both'
} = {}) {
  const mapArtifactIds = [];
  if (maps === 'first' || maps === 'both') mapArtifactIds.push(FIRST_MAP_ARTIFACT_ID);
  if (maps === 'successor' || maps === 'both') mapArtifactIds.push(SUCCESSOR_MAP_ARTIFACT_ID);
  const mapContentById = new Map([
    [FIRST_MAP_ARTIFACT_ID, JSON.stringify(intactMap())],
    [SUCCESSOR_MAP_ARTIFACT_ID, JSON.stringify(mapPayload ?? intactMap())],
  ]);
  if (mapPayload !== undefined && maps === 'first') {
    mapContentById.set(FIRST_MAP_ARTIFACT_ID, JSON.stringify(mapPayload));
  }

  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE artifacts (
      id INTEGER PRIMARY KEY, project_id INTEGER, epic_id INTEGER, type TEXT,
      code TEXT, status TEXT, content_hash TEXT, accepted_hash TEXT,
      drift_state TEXT, tags TEXT, metadata TEXT
    );
    CREATE TABLE factory_workplace_production_revisions (
      revision_ref TEXT PRIMARY KEY, members TEXT
    );
    CREATE TABLE factory_submission_validation_receipts (
      id INTEGER PRIMARY KEY, validator_id TEXT, validator_version TEXT,
      process_run_id INTEGER, module_ref TEXT, node_id TEXT,
      input_snapshot_hash TEXT, artifact_ids TEXT, trace_ids TEXT,
      artifact_hashes TEXT, trace_digest TEXT, contract_ref TEXT,
      validated_set_digest TEXT
    );
  `);
  const insertArtifact = db.prepare(
    `INSERT INTO artifacts (id,project_id,epic_id,type,code,status,content_hash,accepted_hash,drift_state,tags,metadata)
     VALUES (?,1,10,?,?, 'accepted', ?, ?, 'clean', '', '')`,
  );
  for (const a of ARTIFACTS) insertArtifact.run(a.id, a.type, a.code, `hash-${a.id}`, `hash-${a.id}`);
  for (const [ordinal, id] of mapArtifactIds.entries()) {
    insertArtifact.run(
      id, 'OUTCOME_MAP', `OUTCOME-MAP-${ordinal + 1}`, `hash-${id}`, null,
    );
  }
  const artifactIds = [...ARTIFACTS.map(a => a.id), ...mapArtifactIds];
  const receipt = {
    validatorId: validator.validatorId,
    validatorVersion: validator.validatorVersion,
    processRunId: WORKPLACE.processRunId,
    moduleRef: WORKPLACE.moduleRef,
    nodeId: validator.nodeId,
    inputSnapshotHash: 'snapshot',
    artifactIds,
    traceIds: TRACES.map(t => t.id),
    artifactHashes: Object.fromEntries(artifactIds.map(id => [String(id), `hash-${id}`])),
    traceDigest: 'trace-digest',
    contractRef: null,
    validatedSetDigest: 'set-digest',
  };
  db.prepare(
    `INSERT INTO factory_submission_validation_receipts
       (id,validator_id,validator_version,process_run_id,module_ref,node_id,
        input_snapshot_hash,artifact_ids,trace_ids,artifact_hashes,trace_digest,contract_ref,validated_set_digest)
     VALUES (1,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    receipt.validatorId, receipt.validatorVersion, receipt.processRunId,
    receipt.moduleRef, receipt.nodeId, receipt.inputSnapshotHash,
    JSON.stringify(receipt.artifactIds), JSON.stringify(receipt.traceIds),
    JSON.stringify(receipt.artifactHashes), receipt.traceDigest, null,
    receipt.validatedSetDigest,
  );
  db.prepare(
    'INSERT INTO factory_workplace_production_revisions (revision_ref, members) VALUES (?,?)',
  ).run('revision-1', JSON.stringify([{
    memberKey: submissionValidationMemberKey(validator),
    productRef: 'submission-validation-receipt:1',
    contentDigest: submissionValidationContentDigest(receipt),
  }]));

  const candidateSets = {
    read(ref) {
      if (ref !== SUBJECT) return null;
      return {
        candidateSetRef: ref,
        role: 'author',
        workplaceRef: WORKPLACE,
        productionRevisionRef: 'revision-1',
        subjectCandidateSetRef: null,
        members: [],
      };
    },
  };
  const readArtifactContent = artifactId => {
    const content = mapContentById.get(artifactId);
    return content ?? `content of artifact ${artifactId}`;
  };
  return { db, candidateSets, readArtifactContent, validator };
}

function runGate(fixture, stage) {
  const provider = createOutcomeMapGateProvider({
    db: fixture.db,
    candidateSets: fixture.candidateSets,
    readArtifactContent: fixture.readArtifactContent,
    stage,
    baseValidator: fixture.validator,
  });
  return {
    provider,
    result: provider.run({
      subjectCandidateSetRef: SUBJECT,
      parameters: {
        processRunId: WORKPLACE.processRunId,
        moduleRef: WORKPLACE.moduleRef,
        assessmentCandidateSetRefs: [],
      },
    }),
  };
}

const decodedDiag = result => (result.evidenceRefs ?? []).map(ref => decodeCheckDiagnostic(ref));

test('new gate: the map that omits the supplier of the flight view is rejected', () => {
  const { provider, result } = runGate(
    gateFixture({ mapPayload: defectiveMap() }), 'use-case');
  assert.equal(provider.providerId, OUTCOME_MAP_USE_CASE_GATE_PROVIDER_ID);
  assert.equal(result.outcome, 'failed');
  const diag = decodedDiag(result);
  assert.equal(diag[0].code, 'outcome-map-invalid');
  assert.match(
    diag[0].message,
    /step dock requires "flight view" but names no supplier step/,
  );
});

test('new gate: restoring the supplier admits the paired case', () => {
  const { result } = runGate(gateFixture({ mapPayload: intactMap() }), 'use-case');
  assert.equal(result.outcome, 'passed');
  const diag = decodedDiag(result);
  assert.equal(diag[0].code, `outcome-map:${FIRST_MAP_ARTIFACT_ID}`);
  assert.equal(
    diag[0].message,
    outcomeMapSemanticDigest(decoded(intactMap())),
  );
});

test('new gate: a map artifact that was never written fails the author gate', () => {
  const { result } = runGate(gateFixture({ maps: 'none' }), 'use-case');
  assert.equal(result.outcome, 'failed');
  assert.equal(decodedDiag(result)[0].code, 'outcome-map-missing');
});

test('new gate: a step may not name a use case outside the submitted contract', () => {
  const map = intactMap();
  map.outcomes[0].progress[0].useCaseCode = 'UC-99';
  const { result } = runGate(gateFixture({ mapPayload: map }), 'use-case');
  assert.equal(result.outcome, 'failed');
  assert.match(decodedDiag(result)[0].message, /UC-99 that is not accepted/);
});

test('new gate: an outcome source must anchor to an artifact of the exact validated set', () => {
  const map = intactMap();
  map.outcomes[0].source.artifactId = 999;
  const { result } = runGate(gateFixture({ mapPayload: map }), 'use-case');
  assert.equal(result.outcome, 'failed');
  assert.equal(decodedDiag(result)[0].code, 'outcome-map-source-unknown');
});

test('new gate: acceptance stage resolves the successor map through the parent chain', () => {
  const successor = { ...intactMap(), parentArtifactId: FIRST_MAP_ARTIFACT_ID };
  const { result } = runGate(
    gateFixture({ validator: ACCEPTANCE_VALIDATOR, mapPayload: successor, maps: 'both' }),
    'acceptance',
  );
  assert.equal(result.outcome, 'passed');
  assert.equal(decodedDiag(result)[0].code, `outcome-map:${SUCCESSOR_MAP_ARTIFACT_ID}`);
});

test('new gate: acceptance stage without the use-case-stage predecessor is rejected', () => {
  const successor = { ...intactMap(), parentArtifactId: FIRST_MAP_ARTIFACT_ID };
  const { result } = runGate(
    gateFixture({ validator: ACCEPTANCE_VALIDATOR, mapPayload: successor, maps: 'successor' }),
    'acceptance',
  );
  assert.equal(result.outcome, 'failed');
  assert.equal(decodedDiag(result)[0].code, 'outcome-map-successor-missing');
});

test('new gate: acceptance stage atomic criteria must reference accepted AC ids', () => {
  const successor = {
    ...intactMap(),
    parentArtifactId: FIRST_MAP_ARTIFACT_ID,
    outcomes: intactMap().outcomes.map(outcome => ({
      ...outcome,
      atomicCriterionIds: [777],
    })),
  };
  const { result } = runGate(
    gateFixture({ validator: ACCEPTANCE_VALIDATOR, mapPayload: successor, maps: 'both' }),
    'acceptance',
  );
  assert.equal(result.outcome, 'failed');
  assert.match(decodedDiag(result)[0].message, /atomic criterion 777 is not accepted/);
});

test('fixture cleanup', () => {
  rmSync(TEMP_ROOT, { recursive: true, force: true });
  assert.ok(true);
});
