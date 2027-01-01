import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decodeOutcomeMap,
  outcomeMapPayloadContract,
  outcomeMapSemanticDigest,
  outcomeKeysOf,
  validateOutcomeMap,
} from '../../dist/process-modules/application/outcome-map-contract.js';

// Composition contract of the accepted-outcome map. Everything below is
// abstract: no workshop names, no product language. The one question every
// case asks is whether the map names a SUPPLIER for each necessary condition.

const PRD = 72;
const UC_CODES = new Set(['UC-1', 'UC-2', 'UC-3']);
const AC_IDS = new Set([101, 102, 103]);

/** Two independent outcomes joined by one cross-outcome handoff. */
function intactMap() {
  return {
    schemaVersion: 'factory.outcome-map.v1',
    outcomes: [
      {
        key: 'result-a',
        source: { artifactId: PRD, anchor: 'PRD-72:success-1', statement: 'A customer turns an order into a receipt' },
        beneficiary: 'customer',
        start: { trigger: 'order page opened', authorizedInputs: ['signed-in customer'], assumptions: [] },
        progress: [
          {
            key: 'a-place-order', useCaseCode: 'UC-1', actor: 'customer',
            requires: [{ condition: 'customer is signed in', origin: 'authorized' }],
            produces: ['eligible order'],
          },
          {
            key: 'a-pay', useCaseCode: 'UC-2', actor: 'customer',
            requires: [{ condition: 'eligible order exists', origin: 'supplied', supplierStepKey: 'a-place-order' }],
            produces: ['completed transaction'],
          },
        ],
        finish: { observable: 'receipt shows the paid order', falsifiers: ['receipt lists another order'] },
        wholeResultCheck: { entry: 'order page', setup: ['signed-in customer'], criticalHandoffs: ['h-order'], expectedEnd: 'receipt visible' },
        atomicCriterionIds: [101],
      },
      {
        key: 'result-b',
        source: { artifactId: PRD, anchor: 'PRD-72:success-2', statement: 'A manager sees the daily total' },
        beneficiary: 'manager',
        start: { trigger: 'report page opened', authorizedInputs: ['manager account'], assumptions: [] },
        progress: [
          {
            key: 'b-open-report', useCaseCode: 'UC-3', actor: 'manager',
            requires: [{ condition: 'transactions exist', origin: 'supplied', supplierStepKey: 'a-pay' }],
            produces: ['daily total'],
          },
        ],
        finish: { observable: 'report shows the total', falsifiers: [] },
        wholeResultCheck: { entry: 'report page', setup: ['completed transaction'], criticalHandoffs: [], expectedEnd: 'total visible' },
        atomicCriterionIds: [102, 103],
      },
    ],
    handoffs: [
      { id: 'h-order', fromStepKey: 'a-place-order', toStepKey: 'a-pay', transfers: 'eligible order', compatibility: 'same order id' },
    ],
    unresolvedGaps: [],
  };
}

const decoded = value => {
  const result = decodeOutcomeMap(value);
  assert.equal(result.ok, true, result.errors?.join('; '));
  return result.value;
};

test('an intact map decodes and resolves without errors or gaps', () => {
  const map = decoded(intactMap());
  const validation = validateOutcomeMap(map, { acceptedUseCaseCodes: UC_CODES, acceptedCriterionIds: AC_IDS });
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(validation.gaps, []);
  assert.deepEqual(outcomeKeysOf(map), ['result-a', 'result-b']);
  assert.deepEqual(outcomeMapPayloadContract.validate(intactMap()), []);
});

test('removing ONLY the supplier of a necessary condition is a structural error naming the condition', () => {
  const map = intactMap();
  // Every id, owner, handoff and count stays valid. The payment step simply
  // assumes an eligible order that nobody produces.
  map.outcomes[0].progress[1].requires[0] = { condition: 'eligible order exists', origin: 'supplied' };
  const validation = validateOutcomeMap(decoded(map));
  assert.deepEqual(validation.errors, [
    'outcome result-a: step a-pay requires "eligible order exists" but names no supplier step',
  ]);
});

test('a supplier that points at a step which does not exist is rejected', () => {
  const map = intactMap();
  map.outcomes[0].progress[1].requires[0].supplierStepKey = 'a-missing-step';
  const validation = validateOutcomeMap(decoded(map));
  assert.equal(validation.errors.length, 1);
  assert.match(validation.errors[0], /supplier step a-missing-step does not exist/);
});

test('restoring the supplier makes the paired case pass', () => {
  const map = intactMap();
  map.outcomes[0].progress[1].requires[0].supplierStepKey = 'a-place-order';
  const validation = validateOutcomeMap(decoded(map));
  assert.deepEqual(validation.errors, []);
});

test('an authorized external prerequisite needs no supplier inside the system', () => {
  const map = intactMap();
  map.outcomes[1].progress[0] = {
    key: 'b-open-report', useCaseCode: '', actor: 'billing provider', external: true,
    requires: [{ condition: 'billing feed is reachable', origin: 'authorized' }],
    produces: ['daily total'],
  };
  const validation = validateOutcomeMap(decoded(map), { acceptedUseCaseCodes: UC_CODES });
  assert.deepEqual(validation.errors, []);
});

test('a step may not name a use case that is not accepted', () => {
  const map = intactMap();
  map.outcomes[0].progress[0].useCaseCode = 'UC-99';
  const validation = validateOutcomeMap(decoded(map), { acceptedUseCaseCodes: UC_CODES });
  assert.deepEqual(validation.errors, ['outcome result-a: step a-place-order names use case UC-99 that is not accepted']);
  // Without the accepted set the reference is not judged.
  assert.deepEqual(validateOutcomeMap(decoded(map)).errors, []);
});

test('an outcome without an atomic criterion is a representable gap owned by acceptance, not a silent pass', () => {
  const map = intactMap();
  map.outcomes[1].atomicCriterionIds = [];
  const validation = validateOutcomeMap(decoded(map), { acceptedCriterionIds: AC_IDS });
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(validation.gaps.map(gap => [gap.outcomeKey, gap.owner]), [['result-b', 'acceptance']]);
});

test('a whole-result check may only name handoffs that exist', () => {
  const map = intactMap();
  map.outcomes[0].wholeResultCheck.criticalHandoffs.push('h-unknown');
  const validation = validateOutcomeMap(decoded(map));
  assert.deepEqual(validation.errors, ['outcome result-a: whole-result check names unknown handoff h-unknown']);
});

test('a gap owned by a human carries the precise question', () => {
  const map = intactMap();
  map.unresolvedGaps.push({ key: 'g-1', outcomeKey: 'result-a', missing: 'legal status of the source', owner: 'human' });
  const rejected = decodeOutcomeMap(map);
  assert.equal(rejected.ok, false);
  assert.match(rejected.errors.join(';'), /human owner requires a question/);

  map.unresolvedGaps[0].question = 'May the original name be used?';
  const validation = validateOutcomeMap(decoded(map));
  assert.deepEqual(validation.errors, []);
  assert.equal(validation.gaps.length, 1);
});

test('the semantic digest ignores ordering of handoffs and gaps but not the supplier', () => {
  const base = decoded(intactMap());
  const reordered = intactMap();
  reordered.handoffs.unshift({ id: 'h-0', fromStepKey: 'a-place-order', toStepKey: 'b-open-report', transfers: 'x', compatibility: 'y' });
  reordered.handoffs.reverse();
  reordered.unresolvedGaps.push({ key: 'g-2', outcomeKey: 'result-b', missing: 'm', owner: 'acceptance' });
  reordered.unresolvedGaps.unshift({ key: 'g-1', outcomeKey: 'result-a', missing: 'm', owner: 'acceptance' });
  reordered.unresolvedGaps.reverse();
  // same content in a different order is NOT the same map (handoffs differ here),
  // but two maps equal up to ordering share a digest:
  const sameA = decoded(intactMap());
  const sameB = decoded(intactMap());
  sameB.handoffs = [...sameB.handoffs].sort((a, b) => b.id.localeCompare(a.id));
  assert.equal(outcomeMapSemanticDigest(sameA), outcomeMapSemanticDigest(sameB));
  assert.notEqual(outcomeMapSemanticDigest(base), outcomeMapSemanticDigest(decoded(reordered)));

  const withoutSupplier = intactMap();
  withoutSupplier.outcomes[0].progress[1].requires[0] = { condition: 'eligible order exists', origin: 'supplied' };
  assert.notEqual(outcomeMapSemanticDigest(base), outcomeMapSemanticDigest(decoded(withoutSupplier)));
});
