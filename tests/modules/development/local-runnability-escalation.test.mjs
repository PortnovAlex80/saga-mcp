import assert from 'node:assert/strict';
import test from 'node:test';

// §7.1b — a FAILED local-runnability receipt is an executed failure, not a
// missing receipt: settlement must name it `local-runnability-failed` with the
// assembly owners of the affected outcomes (the same three-part message the
// failed-journey branch seals), never the generic provider-side
// `local-readiness-missing` code. The engine-level runnability provider
// returns `error` for technical failures, so this branch only ever sees a
// receipt that really ran and failed.

const developmentSchemas = await import('../../../dist/modules/development/domain/development-schemas.js');
const developmentPolicy = await import('../../../dist/modules/development/domain/development-settlement-policy.js');
const { buildCanonicalDevelopmentTaskGraph } = await import('../../../dist/modules/development/domain/development-task-graph.js');

function ref(schema, name, hash) {
  return { schema, ref: `${name}:${hash}`, hash };
}

/** A settlement input valid through every check before the candidate gate;
 *  the candidate is MISSING and the readiness receipt reports the failure. */
function buildInput({ readinessFailure, declaredOutcomes }) {
  const policyBody = { id: 'development-reference', version: '1.0.0' };
  const developmentCase = {
    schemaVersion: developmentSchemas.DEVELOPMENT_CASE_SCHEMA,
    projectId: 1,
    epicId: 10,
    formalizationCertificate: { ...ref('factory.formalization-certificate.v1', 'certificate', 'formal-cert'), decision: 'formalized' },
    solutionContract: ref('factory.solution-contract-certificate.v1', 'solution-contract', 'solution-contract-hash'),
    acceptanceBaselineHash: 'baseline-hash',
    srs: ref('factory.formalization-srs.v1', 'artifact', 'srs-hash'),
    acceptanceCriteria: [{ artifactId: 101, code: 'AC-1', acceptedHash: 'ac-1-hash', implementationRequired: true }],
    repositories: [{ projectRepositoryId: 5, integrationBranch: 'integration/epic-10', expectedBaseCommit: 'base-commit' }],
    policy: { ...policyBody, contentHash: developmentPolicy.hashDevelopmentPolicy(policyBody) },
    initiatedBy: 'test',
  };
  const proposal = {
    schemaVersion: developmentSchemas.DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA,
    implementationItems: [{
      key: 'implement-ac-1',
      kind: 'implementation',
      taskKind: 'development.code',
      executionSkill: 'saga-developer',
      executionMode: 'git_change',
      projectRepositoryId: 5,
      acceptanceCriterionIds: [101],
      dependsOnKeys: [],
      required: true,
      assemblesOutcomeKeys: ['order-fulfilled'],
    }],
    verificationItems: [{
      key: 'verify-ac-1',
      kind: 'verification',
      taskKind: 'verification.ac',
      executionSkill: 'saga-verifier',
      executionMode: 'read_only_evidence',
      projectRepositoryId: 5,
      acceptanceCriterionIds: [101],
      dependsOnKeys: ['implement-ac-1'],
      required: true,
    }],
    integrationTargets: [{
      projectRepositoryId: 5,
      sourceWorkItemKeys: ['implement-ac-1'],
      targetBranch: 'integration/epic-10',
      expectedBaseCommit: 'base-commit',
    }],
  };
  const taskGraph = buildCanonicalDevelopmentTaskGraph(
    developmentCase,
    proposal,
    ref(developmentSchemas.DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA, 'managed-node-submission', 'planner-hash'),
  );
  const implementationBody = {
    schemaVersion: developmentSchemas.DEVELOPMENT_IMPLEMENTATION_WORKSET_SCHEMA,
    taskGraphHash: taskGraph.graphHash,
    results: [{
      key: 'implement-ac-1',
      status: 'succeeded',
      taskId: 201,
      reviewedSourceCommit: 'reviewed-source-commit',
      result: ref('factory.implementation-result.v1', 'artifact', 'result-hash'),
      reasonCodes: [],
    }],
    complete: true,
    blockingItemKeys: [],
  };
  const implementationWorkset = { ...implementationBody, worksetHash: developmentPolicy.hashImplementationWorkset(implementationBody) };
  return {
    schemaVersion: developmentSchemas.DEVELOPMENT_SETTLEMENT_INPUT_SCHEMA,
    developmentCase,
    taskGraph,
    implementationWorkset,
    integratedCandidate: null,
    observedCandidateHash: null,
    acceptanceVerification: null,
    productReferences: {
      taskGraph: ref(developmentSchemas.DEVELOPMENT_TASK_GRAPH_SCHEMA, 'task-graph', taskGraph.graphHash),
      implementationWorkset: ref(developmentSchemas.DEVELOPMENT_IMPLEMENTATION_WORKSET_SCHEMA, 'implementation-workset', implementationWorkset.worksetHash),
      integratedCandidate: null,
      acceptanceVerification: null,
    },
    openHumanGateIds: [],
    localReadinessReceipt: null,
    declaredOutcomes,
    readinessFailure,
    failedEvidenceLinks: null,
    journeyReceipt: null,
  };
}

test('a failed local-runnability receipt is a rework finding naming the assembly owners', () => {
  const result = new developmentPolicy.ReferenceDevelopmentSettlementPolicy()
    .settle(buildInput({
      readinessFailure: { journeyFailed: false, runnabilityFailed: true, evidenceRefs: ['local-readiness:proof-failed'] },
      declaredOutcomes: [{ outcomeKey: 'order-fulfilled', softwareEntry: true }],
    }));
  assert.equal(result.decision, 'rework-required');
  assert.deepEqual(result.reasonCodes, ['local-runnability-failed']);
  assert.match(result.rationale, /owner: implement-ac-1/, `rationale names the assembly owner: ${result.rationale}`);
  assert.match(result.rationale, /order-fulfilled/);
  assert.doesNotMatch(result.rationale, /local-readiness-missing/);
});

test('without declared outcomes the runnability finding names the planner as the fallback owner', () => {
  const result = new developmentPolicy.ReferenceDevelopmentSettlementPolicy()
    .settle(buildInput({
      readinessFailure: { journeyFailed: false, runnabilityFailed: true, evidenceRefs: ['local-readiness:proof-failed'] },
      declaredOutcomes: null,
    }));
  assert.equal(result.decision, 'rework-required');
  assert.deepEqual(result.reasonCodes, ['local-runnability-failed']);
  assert.match(result.rationale, /owner: plan-task-graph/, `rationale: ${result.rationale}`);
});
