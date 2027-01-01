import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decodeOutcomeMap,
  validateOutcomeMap,
} from '../../../dist/process-modules/application/outcome-map-contract.js';
import {
  decodeScenarioMap,
  validateScenarioAssignments,
} from '../../../dist/modules/development/domain/scenario-map.js';
import { decodeDevelopmentTaskGraphProposal } from '../../../dist/modules/development/domain/development-task-graph.js';
import { DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA } from '../../../dist/modules/development/domain/development-schemas.js';

// T08 — whole-result assembly ownership. Implementation may own individual
// parts, but every accepted outcome needs exactly one required assembly owner
// whose changeScopes cover the whole-result entry and who depends on every
// supplier of that outcome's critical handoffs. An early bootstrap item cannot
// implicitly own the integration of later outputs it never sees.

const OUTCOME_MAP = {
  schemaVersion: 'factory.outcome-map.v1',
  outcomes: [{
    key: 'result-a',
    source: { artifactId: 10, anchor: 'PRD-10:success-1', statement: 'order to receipt' },
    beneficiary: 'customer',
    start: { trigger: 'order page opened', authorizedInputs: ['signed in'], assumptions: [] },
    progress: [
      { key: 's1', useCaseCode: 'UC-1', actor: 'customer',
        requires: [{ condition: 'signed in', origin: 'authorized' }], produces: ['eligible order'] },
      { key: 's2', useCaseCode: 'UC-1', actor: 'system',
        requires: [{ condition: 'eligible order', origin: 'supplied', supplierStepKey: 's1' }],
        produces: ['completed transaction'] },
    ],
    finish: { observable: 'receipt visible', falsifiers: [] },
    wholeResultCheck: {
      entry: 'src/app/order.ts', setup: ['signed-in customer'],
      criticalHandoffs: ['h-order'], expectedEnd: 'receipt visible',
    },
    atomicCriterionIds: [1, 2],
  }],
  handoffs: [
    { id: 'h-order', fromStepKey: 's1', toStepKey: 's2', transfers: 'eligible order', compatibility: 'same order id' },
  ],
  unresolvedGaps: [],
};

const SCENARIO_MAP = {
  schemaVersion: 'factory.scenario-map.v1',
  steps: [
    { key: 'open', scenario: 'place order', action: 'submit order', expected: 'order eligible',
      participants: ['customer'], acceptanceCriterionIds: [1], outcomeKey: 'result-a', handoffKeys: ['h-order'] },
    { key: 'pay', scenario: 'complete transaction', action: 'charge', expected: 'receipt',
      participants: ['customer', 'system'], acceptanceCriterionIds: [2], outcomeKey: 'result-a' },
  ],
};

function item(key, extra = {}) {
  return {
    key, kind: 'implementation', taskKind: 'development.code', executionSkill: 'saga-worker',
    executionMode: 'git_change', projectRepositoryId: 1, acceptanceCriterionIds: [1],
    dependsOnKeys: [], changeScopes: ['src/'], required: true, criticality: 'blocker',
    objective: 'Deliver ' + key, scenarioStepKeys: [], ...extra,
  };
}

/** Two independent part-owners; nobody assembles and nobody supplies the
 *  critical handoff. Every STRUCTURAL rule of the old plan gate holds. */
function partsOnlyProposal() {
  return {
    schemaVersion: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA,
    implementationItems: [
      item('part-a', { acceptanceCriterionIds: [1], scenarioStepKeys: ['open'] }),
      item('part-b', { acceptanceCriterionIds: [2], scenarioStepKeys: ['pay'] }),
    ],
    verificationItems: [
      item('verify-1', { kind: 'verification', taskKind: 'verification.ac', executionSkill: 'saga-verifier',
        executionMode: 'read_only_evidence', acceptanceCriterionIds: [1], changeScopes: [],
        objective: 'Verify order', scenarioStepKeys: ['open'], checkPlan: 'Open and submit an order' }),
      item('verify-2', { kind: 'verification', taskKind: 'verification.ac', executionSkill: 'saga-verifier',
        executionMode: 'read_only_evidence', acceptanceCriterionIds: [2], changeScopes: [],
        objective: 'Verify receipt', scenarioStepKeys: ['pay'], checkPlan: 'Complete a transaction' }),
    ],
    integrationTargets: [],
  };
}

function wholeResultProposal() {
  const proposal = partsOnlyProposal();
  proposal.implementationItems[0].suppliesHandoffKeys = ['h-order'];
  proposal.implementationItems[1].assemblesOutcomeKeys = ['result-a'];
  proposal.implementationItems[1].changeScopes = ['src/app/'];
  proposal.implementationItems[1].dependsOnKeys = ['part-a'];
  proposal.verificationItems.push(
    item('verify-outcome-result-a', {
      kind: 'verification', taskKind: 'verification.outcome', executionSkill: 'saga-verifier',
      executionMode: 'read_only_evidence', acceptanceCriterionIds: [1], changeScopes: [],
      outcomeKey: 'result-a', objective: 'Verify the whole result',
      scenarioStepKeys: ['open', 'pay'],
      checkPlan: 'Entry: src/app/order.ts\nSetup: signed-in customer\n'
        + 'Critical handoffs: h-order\nExpected end: receipt visible',
    }),
  );
  return proposal;
}

const decodedMap = decodeOutcomeMap(OUTCOME_MAP);
assert.equal(decodedMap.ok, true, decodedMap.errors?.join('; '));
const outcomeMap = decodedMap.value;
assert.deepEqual(validateOutcomeMap(outcomeMap, { acceptedUseCaseCodes: new Set(['UC-1']), acceptedCriterionIds: new Set([1, 2]) }), { errors: [], gaps: [] });
const scenarioMap = decodeScenarioMap(SCENARIO_MAP);
assert.equal(scenarioMap.ok, true, scenarioMap.errors?.join('; '));
assert.equal(decodeDevelopmentTaskGraphProposal(partsOnlyProposal()).ok, true);
assert.equal(decodeDevelopmentTaskGraphProposal(wholeResultProposal()).ok, true);

test('characterized pass-through: a plan with parts but no assembly owner, no suppliers and no whole-result check passes today', () => {
  // Every id, owner, criterion and local check is valid; only the composition
  // that establishes the outcome is absent — and nothing rejected it.
  assert.deepEqual(validateScenarioAssignments(scenarioMap.value, partsOnlyProposal()), []);
});

test('the same deceptively complete plan fails when the accepted outcome map is applied', () => {
  const errors = validateScenarioAssignments(scenarioMap.value, partsOnlyProposal(), outcomeMap);
  assert.ok(errors.some(error => error.includes('outcome result-a')
    && error.includes('exactly one required implementation assembly owner')), errors.join('; '));
  assert.ok(errors.some(error => error.includes('h-order')
    && error.includes('exactly one required implementation supplier')), errors.join('; '));
  assert.ok(errors.some(error => error.includes('outcome result-a')
    && error.includes('exactly one required whole-result verification item')), errors.join('; '));
});

test('the assembly owner must cover the whole-result entry with its changeScopes', () => {
  const proposal = wholeResultProposal();
  proposal.implementationItems[1].changeScopes = ['src/billing/'];
  const errors = validateScenarioAssignments(scenarioMap.value, proposal, outcomeMap);
  assert.ok(errors.some(error => error.includes('assembly owner part-b')
    && error.includes("must cover the whole-result entry 'src/app/order.ts'")), errors.join('; '));
});

test('the assembly owner must depend on the supplier of each critical handoff', () => {
  const proposal = wholeResultProposal();
  proposal.implementationItems[1].dependsOnKeys = [];
  const errors = validateScenarioAssignments(scenarioMap.value, proposal, outcomeMap);
  assert.ok(errors.some(error => error.includes('assembly owner part-b')
    && error.includes('must depend on part-a')
    && error.includes('h-order')), errors.join('; '));
});

test('an early bootstrap item cannot implicitly own integration of later outputs it never sees', () => {
  // The supplier is the LATE item (it depends on the early one), while
  // ownership sits on the EARLY item: the early owner can never depend on an
  // output produced after it, so the dependency rule rejects the allocation.
  const proposal = wholeResultProposal();
  delete proposal.implementationItems[0].suppliesHandoffKeys;
  proposal.implementationItems[1].suppliesHandoffKeys = ['h-order'];
  proposal.implementationItems[0].assemblesOutcomeKeys = ['result-a'];
  proposal.implementationItems[0].changeScopes = ['src/app/'];
  delete proposal.implementationItems[1].assemblesOutcomeKeys;
  const errors = validateScenarioAssignments(scenarioMap.value, proposal, outcomeMap);
  assert.ok(errors.some(error => error.includes('assembly owner part-a')
    && error.includes('must depend on part-b')), errors.join('; '));
});

test('a whole-result verifier carrying criteria outside the outcome is rejected', () => {
  const proposal = wholeResultProposal();
  const foreign = item('verify-outcome-foreign', {
    kind: 'verification', taskKind: 'verification.outcome', executionSkill: 'saga-verifier',
    executionMode: 'read_only_evidence', acceptanceCriterionIds: [1], changeScopes: [],
    outcomeKey: 'result-a', objective: 'duplicate', scenarioStepKeys: ['open'],
    checkPlan: 'duplicate whole-result plan',
  });
  foreign.acceptanceCriterionIds = [99];
  proposal.verificationItems.push(foreign);
  const errors = validateScenarioAssignments(scenarioMap.value, proposal, outcomeMap);
  assert.ok(errors.some(error => error.includes('verify-outcome-foreign')
    && error.includes('carries criteria [99] outside its accepted atomic criteria')), errors.join('; '));
  assert.ok(errors.some(error => error.includes('outcome result-a') && error.includes('got 2')),
  'a second whole-result verifier for the same outcome is rejected: ' + errors.join('; '));
});

test('paired green case: the connected plan — supplier, dependent assembly owner, whole-result verifier — passes', () => {
  assert.deepEqual(validateScenarioAssignments(scenarioMap.value, wholeResultProposal(), outcomeMap), []);
  // and the legacy two-argument call keeps working for pinned 1.7.0 orders.
  assert.deepEqual(validateScenarioAssignments(scenarioMap.value, wholeResultProposal()), []);
});

test('a scenario step may not name an unknown outcome or handoff', () => {
  const broken = decodeScenarioMap({
    schemaVersion: 'factory.scenario-map.v1',
    steps: [{ ...SCENARIO_MAP.steps[0], outcomeKey: 'result-x', handoffKeys: ['h-unknown'] }],
  });
  assert.equal(broken.ok, true);
  const errors = validateScenarioAssignments(broken.value, partsOnlyProposal(), outcomeMap);
  assert.ok(errors.some(error => error.includes('step open') && error.includes('unknown accepted outcome result-x')), errors.join('; '));
  assert.ok(errors.some(error => error.includes('step open') && error.includes('unknown handoff h-unknown')), errors.join('; '));
});
