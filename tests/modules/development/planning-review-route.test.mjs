import assert from 'node:assert/strict';
import test from 'node:test';
import { routePlanningVerdict } from '../../../dist/modules/development/domain/planning-review-route.js';
import { sha256Hex } from '../../../dist/shared/canonical-json.js';
import { scenarioMapPayloadContract } from '../../../dist/modules/development/application/development-check-providers.js';

test('scenario defects return to analysis and stop after the fifth pass', () => {
  const verdict = { verdict: 'changes_requested', findings: [{ subjectRef: 'scenario-map:UC-2' }] };
  for (let pass = 1; pass < 5; pass++) {
    assert.equal(routePlanningVerdict(verdict, `pass-${pass}`), 'scenario-revision');
  }
  assert.equal(routePlanningVerdict(verdict, 'pass-5'), 'exhausted');
  const architecture = { verdict: 'changes_requested', findings: [{ subjectRef: 'architecture:42' }] };
  assert.equal(routePlanningVerdict(architecture, 'pass-2'), 'architecture-revision-required');
  assert.equal(routePlanningVerdict(architecture, 'pass-5'), 'exhausted');
  assert.equal(routePlanningVerdict(verdict, 'pass-5'), 'exhausted');
  assert.throws(() => routePlanningVerdict(verdict, 'pass-6'));
  assert.throws(() => routePlanningVerdict({ verdict: 'changes_requested', findings: ['Unresolved'] }, 'pass-1'));
  assert.equal(routePlanningVerdict({ verdict: 'approved', findings: [] }, 'pass-1'), 'approved');
});

test('baseline routing class includes use-case and product defects', () => {
  for (const subjectRef of ['use-case:UC-9', 'product:PRD-7:success-1']) {
    assert.equal(routePlanningVerdict({
      verdict: 'changes_requested', findings: [{ subjectRef }],
    }, 'pass-2'), 'baseline-review-required');
    // Even on the final pass a baseline defect is an escalation, never another pass.
    assert.equal(routePlanningVerdict({
      verdict: 'changes_requested', findings: [{ subjectRef }],
    }, 'pass-5'), 'baseline-review-required');
  }
});

// --- Kernel router: composition review over the accepted outcome map --------

const { createDevelopmentKernelHandlers, DEVELOPMENT_NODE_IDS } = await import(
  '../../../dist/modules/development/application/development-installation.js');
const { DEVELOPMENT_KERNEL_HANDLER_IDS } = await import(
  '../../../dist/modules/development/domain/development-kernel-ports.js');
const { developmentProcessModule } = await import(
  '../../../dist/process-modules/modules/development/development-process-module.js');
const { DEVELOPMENT_CASE_SCHEMA, DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA } = await import(
  '../../../dist/modules/development/domain/development-schemas.js');
const { hashDevelopmentPolicy } = await import(
  '../../../dist/modules/development/domain/development-settlement-policy.js');

function outcomeCoverage() {
  return {
    solutionContract: { schema: 's', ref: 'formalization-solution-contract:1', hash: 'h' },
    sources: [],
    outcomeMap: {
      schemaVersion: 'factory.outcome-map.v1',
      outcomes: [
        { key: 'result-a' }, { key: 'result-b' },
      ],
      handoffs: [],
      unresolvedGaps: [],
    },
  };
}

const PLAN_PAYLOAD = {
  schemaVersion: 'factory.development-task-graph-proposal.v1',
  implementationItems: [], verificationItems: [], integrationTargets: [],
};

function routerFixture(verdictPayload, { coverage } = {}) {
  const verdict = {
    subject_candidate_set_ref: 'candidate-set/author-1',
    ...verdictPayload,
  };
  const reviewerSet = {
    candidateSetRef: 'candidate-set/review-1',
    role: 'reviewer',
    subjectCandidateSetRef: 'candidate-set/author-1',
    workplaceRef: { processRunId: 77, moduleRef: 'solution-development@1.8.0', productionCellId: 'c', workKey: 'w' },
    members: [{ productRef: { schemaId: 'factory.review-verdict.v1', ref: 'managed-node-submission:9', digest: sha256Hex(verdict) } }],
  };
  const deps = {
    candidateSets: { read: ref => ref === 'candidate-set/review-1' ? reviewerSet : null },
    plannerSubmissions: {
      readByProductRef: query => query.ref === 'managed-node-submission:2'
        ? { ...query, schema: query.schemaId, artifactRef: query.ref, contentHash: query.digest, payload: PLAN_PAYLOAD }
        : { ...query, schema: query.schemaId, artifactRef: query.ref, contentHash: query.digest, payload: verdict },
    },
    readAcceptedCoverage: () => coverage === undefined ? outcomeCoverage() : coverage,
    readSrsContent: () => ({ status: 'unavailable', reason: 'fixture' }),
  };
  const handlers = createDevelopmentKernelHandlers(deps);
  const ctx = {
    projectId: 1, epicId: 10, processRunId: 77,
    node: developmentProcessModule.flow.nodes.find(node => node.id === 'route-planning-review'),
    input: {
      bindings: { final: true, items: [] },
      schema: 'factory.production-cell-output-manifest.v1', artifactRef: 'x', contentHash: 'x',
    },
    frame: {
      runInput: {
        schemaVersion: DEVELOPMENT_CASE_SCHEMA, projectId: 1, epicId: 10,
        policy: { id: 'p', version: '1', contentHash: hashDevelopmentPolicy({ id: 'p', version: '1' }) },
      },
      productions: {
        'bind-scenario-plan': { bindings: { scenarioMap: { schemaVersion: 'factory.scenario-map.v1', steps: [] } } },
        'analyse-scenarios': {
          schema: 'factory.production-cell-output-manifest.v1', artifactRef: 'a', contentHash: 'ch',
          bindings: { final: true, items: [{
            accepted: true, id: 'scenario-1', workKey: 'pass-1',
            workplaceRef: 'workplace/77/solution-development@1.8.0/development-scenario-analysis/pass-1',
            candidateSetRef: 'candidate-set/scenario-1',
            execution: { intentId: 401, taskId: 501, executionRef: 'execution-601' },
            products: [{ schemaId: 'factory.scenario-map.v1', ref: 'managed-node-submission:1', digest: 'd' }],
          }] },
        },
      },
      receipts: {},
    },
    nodeProducts: {
      submission: {
        schema: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA, payload: {}, artifactRef: 'managed-node-submission:2', contentHash: 'd2',
      },
    },
  };
  const authorItem = {
    workKey: 'pass-1',
    candidateSetRef: 'candidate-set/author-1',
    products: [{ schemaId: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA, ref: 'managed-node-submission:2', digest: 'd2' }],
  };
  return { handler: handlers[DEVELOPMENT_KERNEL_HANDLER_IDS.routePlanningReview], ctx, authorItem };
}

function withAuthor(ctx) {
  // requireAcceptedSingletonCellItem reads the accepted author cell item from
  // the upstream production-cell output manifest on ctx.input.
  const authorItem = {
    accepted: true,
    id: 'item-1',
    reviewCandidateSetRef: 'candidate-set/review-1',
    workKey: 'pass-1',
    workplaceRef: 'workplace/77/solution-development@1.8.0/development-plan-task-graph/pass-1',
    candidateSetRef: 'candidate-set/author-1',
    execution: { intentId: 501, taskId: 601, executionRef: 'execution-701' },
    products: [{ schemaId: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA, ref: 'managed-node-submission:2', digest: sha256Hex(PLAN_PAYLOAD) }],
  };
  return { ...ctx, input: {
    schema: 'factory.production-cell-output-manifest.v1',
    artifactRef: 'manifest', contentHash: 'mh',
    bindings: { final: true, items: [authorItem] },
  } };
}
const runRouter = (verdictPayload, options) => {
  const { handler, ctx } = routerFixture(verdictPayload, options);
  return handler(withAuthor(ctx));
};

const decision = (outcome_key, rest = {}) => ({
  outcome_key, decision: 'reconstructable', grounds: 'traced end to end', ...rest,
});

test('an approved verdict with a decision per accepted outcome authorizes materialization', () => {
  const result = runRouter({
    verdict: 'approved', findings: [],
    outcome_decisions: [decision('result-a'), decision('result-b', { grounds: 'one branch only' })],
  });
  assert.equal(result.event, 'approved');
});

test('an approved verdict naming an unsupported outcome is routed to the owner of the first unsupported link', () => {
  const result = runRouter({
    verdict: 'approved', findings: [],
    outcome_decisions: [
      decision('result-a'),
      decision('result-b', { decision: 'missing-link', owner: 'scenario-map',
        grounds: 'nothing produces the transactions it reads', first_unsupported_link: 'result-b/b1' }),
    ],
  });
  assert.equal(result.event, 'scenario-revision');
  assert.equal(result.production.bindings.reviewTarget, 'scenario-map');
  const finding = result.production.bindings.reviewFeedback.find(f => typeof f !== 'string');
  // The prose link carries no routing class, so the synthesized finding is
  // prefixed with the owner class (`<owner>: <link>`) and stays routable.
  assert.equal(finding.subjectRef, 'scenario-map: result-b/b1');
  assert.match(finding.message, /result-b: nothing produces the transactions it reads/);
});

test('a missing-link decision owned by plan is an ordinary change request to the planner', () => {
  // owner 'plan' is not a routed defect class: the verdict stays an ordinary
  // changes_requested, which the router refuses to materialize or remap.
  assert.throws(() => runRouter({
    verdict: 'approved', findings: [],
    outcome_decisions: [
      decision('result-a'),
      decision('result-b', { decision: 'missing-link', owner: 'plan', grounds: 'no assembly owner' }),
    ],
  }), /does not authorize materialization or scenario revision/);
});

test('a missing decision for an accepted outcome stops the routing loudly', () => {
  assert.throws(() => runRouter({
    verdict: 'approved', findings: [],
    outcome_decisions: [decision('result-a')],
  }), /missing outcome decisions for: result-b/);
});

test('without an accepted outcome map no decisions are demanded (legacy baseline)', () => {
  const result = runRouter({ verdict: 'approved', findings: [] }, { coverage: null });
  assert.equal(result.event, 'approved');
});

test('the development verdict payload contract pins the outcome-decision extension', () => {
  assert.deepEqual(scenarioMapPayloadContract.validate({
    schemaVersion: 'factory.scenario-map.v1',
    steps: [{ key: 'k', scenario: 's', action: 'a', expected: 'e', participants: ['u'],
      acceptanceCriterionIds: [1], outcomeKey: 'result-a', handoffKeys: ['h-1'] }],
  }), []);
  assert.equal(scenarioMapPayloadContract.version, '1.1.0');
});
