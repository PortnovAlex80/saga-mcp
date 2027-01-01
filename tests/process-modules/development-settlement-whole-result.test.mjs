import assert from 'node:assert/strict';
import test from 'node:test';

// T09 — whole-result settlement. All per-AC evidence plus the local-readiness
// receipt is NOT enough: when the frozen plan declares whole-result
// verification items (one per accepted outcome), `verified` additionally
// requires accepted outcome evidence bound to the EXACT candidate and a passed
// executed-journey receipt covering every declared outcome. The producer's
// assertion or a sum of per-AC passes is never a substitute.

const developmentSchemas = await import(
  '../../dist/modules/development/domain/development-schemas.js'
);
const developmentPolicy = await import(
  '../../dist/modules/development/domain/development-settlement-policy.js'
);
const {
  buildCanonicalDevelopmentTaskGraph,
} = await import(
  '../../dist/modules/development/domain/development-task-graph.js'
);

function ref(schema, name, hash) {
  return { schema, ref: `${name}:${hash}`, hash };
}

function baseCase({ withOutcomeItem }) {
  const policyBody = { id: 'development-reference', version: '1.0.0' };
  const developmentCase = {
    schemaVersion: developmentSchemas.DEVELOPMENT_CASE_SCHEMA,
    projectId: 1,
    epicId: 10,
    formalizationCertificate: {
      ...ref('factory.formalization-certificate.v1', 'certificate', 'formal-cert'),
      decision: 'formalized',
    },
    solutionContract: ref(
      'factory.solution-contract-certificate.v1', 'solution-contract', 'solution-contract-hash'),
    acceptanceBaselineHash: 'baseline-hash',
    srs: ref('factory.formalization-srs.v1', 'artifact', 'srs-hash'),
    acceptanceCriteria: [{
      artifactId: 101,
      code: 'AC-1',
      acceptedHash: 'ac-1-hash',
      implementationRequired: true,
    }],
    repositories: [{
      projectRepositoryId: 5,
      integrationBranch: 'integration/epic-10',
      expectedBaseCommit: 'base-commit',
    }],
    policy: { ...policyBody, contentHash: developmentPolicy.hashDevelopmentPolicy(policyBody) },
    initiatedBy: 'test',
  };
  const proposal = {
    schemaVersion: developmentSchemas.DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA,
    implementationItems: [{
      key: 'assemble-order',
      kind: 'implementation',
      taskKind: 'development.code',
      executionSkill: 'saga-worker',
      executionMode: 'git_change',
      projectRepositoryId: 5,
      acceptanceCriterionIds: [101],
      dependsOnKeys: [],
      required: true,
      assemblesOutcomeKeys: withOutcomeItem ? ['result-a'] : undefined,
    }],
    verificationItems: withOutcomeItem ? [
      {
        key: 'verify-ac-1',
        kind: 'verification',
        taskKind: 'verification.ac',
        executionSkill: 'saga-verifier',
        executionMode: 'read_only_evidence',
        projectRepositoryId: 5,
        acceptanceCriterionIds: [101],
        dependsOnKeys: ['assemble-order'],
        required: true,
      },
      {
        key: 'verify-outcome-result-a',
        kind: 'verification',
        taskKind: 'verification.outcome',
        executionSkill: 'saga-verifier',
        executionMode: 'read_only_evidence',
        projectRepositoryId: 5,
        acceptanceCriterionIds: [101],
        dependsOnKeys: ['assemble-order'],
        outcomeKey: 'result-a',
        required: true,
        checkPlan: 'Entry: src/app/order.ts; critical handoffs: h-order; expected end: receipt visible',
      },
    ] : [{
      key: 'verify-ac-1',
      kind: 'verification',
      taskKind: 'verification.ac',
      executionSkill: 'saga-verifier',
      executionMode: 'read_only_evidence',
      projectRepositoryId: 5,
      acceptanceCriterionIds: [101],
      dependsOnKeys: ['assemble-order'],
      required: true,
    }],
    integrationTargets: [{
      projectRepositoryId: 5,
      sourceWorkItemKeys: ['assemble-order'],
      targetBranch: 'integration/epic-10',
      expectedBaseCommit: 'base-commit',
    }],
  };
  const taskGraph = buildCanonicalDevelopmentTaskGraph(
    developmentCase,
    proposal,
    ref(DEVELOPMENT_PROPOSAL_SCHEMA(), 'managed-node-submission', 'planner-hash'),
  );
  const implementationBody = {
    schemaVersion: developmentSchemas.DEVELOPMENT_IMPLEMENTATION_WORKSET_SCHEMA,
    taskGraphHash: taskGraph.graphHash,
    results: [{
      key: 'assemble-order',
      status: 'succeeded',
      taskId: 201,
      reviewedSourceCommit: 'reviewed-source-commit',
      result: ref('factory.implementation-result.v1', 'artifact', 'result-hash'),
      reasonCodes: [],
    }],
    complete: true,
    blockingItemKeys: [],
  };
  const implementationWorkset = {
    ...implementationBody,
    worksetHash: developmentPolicy.hashImplementationWorkset(implementationBody),
  };
  const candidateBody = {
    schemaVersion: developmentSchemas.INTEGRATED_CANDIDATE_SCHEMA,
    taskGraphHash: taskGraph.graphHash,
    implementationWorksetHash: implementationWorkset.worksetHash,
    repositories: [{
      projectRepositoryId: 5,
      branch: 'integration/epic-10',
      commitSha: 'integrated-commit',
      treeHash: 'tree-hash',
    }],
    buildProducts: [{ kind: 'application', ref: 'build:app', digest: 'build-digest' }],
    integrationIntentRefs: ['integration-intent:1'],
    frozen: true,
  };
  const integratedCandidate = {
    ...candidateBody,
    candidateHash: developmentPolicy.hashIntegratedCandidate(candidateBody),
  };
  const verificationBody = {
    schemaVersion: developmentSchemas.ACCEPTANCE_VERIFICATION_SCHEMA,
    acceptanceBaselineHash: developmentCase.acceptanceBaselineHash,
    candidateHash: integratedCandidate.candidateHash,
    evidence: [{
      verificationItemKey: 'verify-ac-1',
      taskId: 301,
      acceptanceCriterionId: 101,
      acceptedCriterionHash: 'ac-1-hash',
      candidateHash: integratedCandidate.candidateHash,
      outcome: 'passed',
      evidence: ref('factory.verification-evidence.v1', 'evidence', 'evidence-hash'),
      provider: {
        providerId: 1,
        name: 'deterministic-test-provider',
        version: '1.0.0',
        category: 'deterministic_evidence',
        trusted: true,
      },
    }],
    complete: true,
  };
  const acceptanceVerification = {
    ...verificationBody,
    verificationHash: developmentPolicy.hashAcceptanceVerification(verificationBody),
  };
  const input = {
    schemaVersion: developmentSchemas.DEVELOPMENT_SETTLEMENT_INPUT_SCHEMA,
    developmentCase,
    taskGraph,
    implementationWorkset,
    integratedCandidate,
    observedCandidateHash: integratedCandidate.candidateHash,
    acceptanceVerification,
    productReferences: {
      taskGraph: ref(developmentSchemas.DEVELOPMENT_TASK_GRAPH_SCHEMA, 'task-graph', taskGraph.graphHash),
      implementationWorkset: ref(developmentSchemas.DEVELOPMENT_IMPLEMENTATION_WORKSET_SCHEMA, 'implementation-workset', implementationWorkset.worksetHash),
      integratedCandidate: ref(developmentSchemas.INTEGRATED_CANDIDATE_SCHEMA, 'candidate', integratedCandidate.candidateHash),
      acceptanceVerification: ref(developmentSchemas.ACCEPTANCE_VERIFICATION_SCHEMA, 'verification', acceptanceVerification.verificationHash),
    },
    openHumanGateIds: [],
    localReadinessReceipt: {
      candidateHash: integratedCandidate.candidateHash,
      outcome: 'passed',
      evidenceRefs: ['local-readiness:proof'],
    },
    outcomeEvidence: null,
    journeyReceipt: null,
  };
  return { input, candidateHash: integratedCandidate.candidateHash };
}

function DEVELOPMENT_PROPOSAL_SCHEMA() {
  return developmentSchemas.DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA;
}

function settle(input) {
  return new developmentPolicy.ReferenceDevelopmentSettlementPolicy().settle(input);
}

const outcomeEvidence = (candidateHash, overrides = {}) => [{
  verificationItemKey: 'verify-outcome-result-a',
  outcomeKey: 'result-a',
  candidateHash,
  outcome: 'passed',
  taskId: 401,
  ...overrides,
}];

const journeyReceipt = (candidateHash, overrides = {}) => ({
  candidateHash,
  outcome: 'passed',
  results: [{ outcomeKey: 'result-a', outcome: 'passed' }],
  ...overrides,
});

test('characterized pass-through: a plan that declares no whole-result check still verifies on per-AC evidence and readiness alone', () => {
  const { input } = baseCase({ withOutcomeItem: false });
  const result = settle(input);
  assert.equal(result.decision, 'verified');
  assert.ok(result.bundle);
});

test('red case: all AC evidence passes and readiness receipts exist, but no whole-result evidence — settlement must NOT verify', () => {
  const { input, candidateHash } = baseCase({ withOutcomeItem: true });
  assert.ok(input.taskGraph.verificationItems.some(item => item.taskKind === 'verification.outcome'));
  const result = settle(input);
  assert.equal(result.decision, 'blocked');
  assert.ok(result.reasonCodes.includes('outcome-check-missing'), JSON.stringify(result.reasonCodes));
  assert.match(result.rationale, /result-a/);
  assert.match(result.rationale, /assemble-order/, 'the assembly owner is named');
  assert.equal(result.bundle, null);
  void candidateHash;
});

test('stale whole-result evidence (bound to another candidate) cannot verify', () => {
  const { input } = baseCase({ withOutcomeItem: true });
  input.outcomeEvidence = outcomeEvidence('0'.repeat(64));
  input.journeyReceipt = journeyReceipt(input.integratedCandidate.candidateHash);
  const result = settle(input);
  assert.equal(result.decision, 'blocked');
  assert.ok(result.reasonCodes.includes('outcome-check-missing'));
  assert.match(result.rationale, /stale/);
});

test('failed whole-result evidence is a rework-required finding addressed to the owner', () => {
  const { input, candidateHash } = baseCase({ withOutcomeItem: true });
  input.outcomeEvidence = outcomeEvidence(candidateHash, { outcome: 'failed' });
  input.journeyReceipt = journeyReceipt(candidateHash);
  const result = settle(input);
  assert.equal(result.decision, 'rework-required');
  assert.ok(result.reasonCodes.includes('outcome-check-failed'));
  assert.match(result.rationale, /assemble-order/);
});

test('an unavailable executed journey is explicitly blocked, never passed by assertion', () => {
  const { input, candidateHash } = baseCase({ withOutcomeItem: true });
  input.outcomeEvidence = outcomeEvidence(candidateHash);
  input.journeyReceipt = null;
  const result = settle(input);
  assert.equal(result.decision, 'blocked');
  assert.ok(result.reasonCodes.includes('outcome-journey-missing'));
  assert.match(result.rationale, /not passed by assertion|never passed by assertion/);
});

test('a journey receipt bound to another candidate is stale evidence', () => {
  const { input, candidateHash } = baseCase({ withOutcomeItem: true });
  input.outcomeEvidence = outcomeEvidence(candidateHash);
  input.journeyReceipt = journeyReceipt('0'.repeat(64));
  const result = settle(input);
  assert.equal(result.decision, 'blocked');
  assert.ok(result.reasonCodes.includes('outcome-journey-missing'));
  assert.match(result.rationale, /stale/);
});

test('a failed executed journey is a rework-required finding for the owning desk', () => {
  const { input, candidateHash } = baseCase({ withOutcomeItem: true });
  input.outcomeEvidence = outcomeEvidence(candidateHash);
  input.journeyReceipt = journeyReceipt(candidateHash, {
    outcome: 'failed',
    results: [{ outcomeKey: 'result-a', outcome: 'failed' }],
  });
  const result = settle(input);
  assert.equal(result.decision, 'rework-required');
  assert.ok(result.reasonCodes.includes('outcome-journey-failed'));
  assert.match(result.rationale, /result-a/);
  assert.match(result.rationale, /assemble-order/);
});

test('a journey receipt that does not cover a declared outcome leaves the terminal state closed', () => {
  const { input, candidateHash } = baseCase({ withOutcomeItem: true });
  input.outcomeEvidence = outcomeEvidence(candidateHash);
  input.journeyReceipt = journeyReceipt(candidateHash, { results: [] });
  const result = settle(input);
  assert.equal(result.decision, 'blocked');
  assert.ok(result.reasonCodes.includes('outcome-journey-missing'));
  assert.match(result.rationale, /does not cover outcome result-a/);
});

test('paired green case: whole-result evidence bound to the exact candidate plus a passed journey receipt verifies', () => {
  const { input, candidateHash } = baseCase({ withOutcomeItem: true });
  input.outcomeEvidence = outcomeEvidence(candidateHash);
  input.journeyReceipt = journeyReceipt(candidateHash);
  const result = settle(input);
  assert.equal(result.decision, 'verified');
  assert.deepEqual(result.reasonCodes, []);
  assert.ok(result.bundle, 'verified settlement emits the bundle');
});
