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
// abstract: no workshop names, no product language. The questions every case
// asks: does each necessary condition have a supplier that really produces it,
// is every "authorized" precondition a listed starting fact, and can every
// step actually be entered from there.

const PRD = 72;
const UC_CODES = new Set(['UC-1', 'UC-2', 'UC-3', 'UC-4']);
const AC_IDS = new Set([101, 102, 103]);

/** Two independent outcomes joined by one cross-outcome supply. */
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
            requires: [{ condition: 'signed-in customer', origin: 'authorized' }],
            produces: ['eligible order'],
          },
          {
            key: 'a-pay', useCaseCode: 'UC-2', actor: 'customer',
            requires: [{ condition: 'eligible order', origin: 'supplied', supplierStepKey: 'a-place-order' }],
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
            requires: [
              { condition: 'manager account', origin: 'authorized' },
              { condition: 'completed transaction', origin: 'supplied', supplierStepKey: 'a-pay' },
            ],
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
const errorsOf = (map, context) => validateOutcomeMap(decoded(map), context).errors;

test('an intact map resolves and every step is enterable, with no errors or gaps', () => {
  const map = decoded(intactMap());
  const validation = validateOutcomeMap(map, { acceptedUseCaseCodes: UC_CODES, acceptedCriterionIds: AC_IDS });
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(validation.gaps, []);
  assert.deepEqual(outcomeKeysOf(map), ['result-a', 'result-b']);
  assert.deepEqual(outcomeMapPayloadContract.validate(intactMap()), []);
});

// T01 — one necessary state has no supplier.

test('removing ONLY the supplier of a necessary condition is one structural error naming the condition', () => {
  const map = intactMap();
  // Every id, owner, handoff and count stays valid. The payment step simply
  // assumes an eligible order that nobody produces.
  map.outcomes[0].progress[1].requires[0] = { condition: 'eligible order', origin: 'supplied' };
  assert.deepEqual(errorsOf(map), [
    'outcome result-a: step a-pay requires "eligible order" but names no supplier step',
  ]);
});

test('a supplier that points at a step which does not exist is rejected without a cascade', () => {
  const map = intactMap();
  map.outcomes[0].progress[1].requires[0].supplierStepKey = 'a-missing-step';
  const errors = errorsOf(map);
  assert.equal(errors.length, 1, 'one defect, one diagnostic');
  assert.match(errors[0], /supplier step a-missing-step does not exist/);
});

test('restoring the supplier makes the paired case pass', () => {
  const map = intactMap();
  map.outcomes[0].progress[1].requires[0].supplierStepKey = 'a-place-order';
  assert.deepEqual(errorsOf(map), []);
});

// A supplier that EXISTS is not yet a supplier: it must produce the condition.

test('an existing supplier that does not produce the awaited condition is rejected by name', () => {
  const map = intactMap();
  map.outcomes[0].progress[1].requires[0].condition = 'discounted order';
  assert.deepEqual(errorsOf(map), [
    'outcome result-a: step a-pay requires "discounted order" from step a-place-order, but a-place-order does not produce it',
  ]);
  // And the consumer behind it cannot start either once the wording is the only link.
  map.outcomes[1].progress[0].requires[1].condition = 'refund record';
  const errors = errorsOf(map);
  assert.equal(errors.length, 2, 'each false link is named once');
  assert.match(errors[1], /step b-open-report requires "refund record" from step a-pay, but a-pay does not produce it/);
});

test('an "authorized" precondition must be a starting fact the outcome actually lists', () => {
  const map = intactMap();
  map.outcomes[0].progress[0].requires[0].condition = 'customer accepted the terms';
  assert.deepEqual(errorsOf(map), [
    'outcome result-a: step a-place-order requires "customer accepted the terms" as an authorized fact, but the start of result-a does not list it',
  ]);
  // Listing it as an authorized input — or as a declared assumption — is the provenance.
  map.outcomes[0].start.authorizedInputs.push('customer accepted the terms');
  assert.deepEqual(errorsOf(map), []);
  map.outcomes[0].start.authorizedInputs.pop();
  map.outcomes[0].start.assumptions.push('customer accepted the terms');
  assert.deepEqual(errorsOf(map), []);
});

// Reachability from the authorized start (operator review, hole #1).

function cycleMap() {
  const map = intactMap();
  // Three steps that each wait for the previous one: every supplier exists and
  // produces exactly what is awaited, yet nothing can begin.
  map.outcomes[0].progress = [
    { key: 'c-a', useCaseCode: 'UC-1', actor: 'x', requires: [{ condition: 'c', origin: 'supplied', supplierStepKey: 'c-c' }], produces: ['a'] },
    { key: 'c-b', useCaseCode: 'UC-2', actor: 'x', requires: [{ condition: 'a', origin: 'supplied', supplierStepKey: 'c-a' }], produces: ['b'] },
    { key: 'c-c', useCaseCode: 'UC-4', actor: 'x', requires: [{ condition: 'b', origin: 'supplied', supplierStepKey: 'c-b' }], produces: ['c'] },
  ];
  map.handoffs = [];
  map.outcomes[0].wholeResultCheck.criticalHandoffs = [];
  map.outcomes = [map.outcomes[0]];
  return map;
}

test('a formally connected cycle without an entry can never start, although every supplier exists', () => {
  const errors = errorsOf(cycleMap());
  assert.deepEqual(errors, [
    'outcome result-a: step c-a can never start: it waits for "c" from step c-c, which never runs (a cycle without an entry)',
    'outcome result-a: step c-b can never start: it waits for "a" from step c-a, which never runs (a cycle without an entry)',
    'outcome result-a: step c-c can never start: it waits for "b" from step c-b, which never runs (a cycle without an entry)',
  ]);
});

test('a step that supplies itself can never start', () => {
  const map = cycleMap();
  map.outcomes[0].progress = [
    { key: 's-a', useCaseCode: 'UC-1', actor: 'x', requires: [{ condition: 'a', origin: 'supplied', supplierStepKey: 's-a' }], produces: ['a'] },
  ];
  assert.deepEqual(errorsOf(map), [
    'outcome result-a: step s-a can never start: it waits for "a" from step s-a, which never runs (a cycle without an entry)',
  ]);
});

test('a repeatable cycle WITH a first entry is legitimate and runs', () => {
  const map = cycleMap();
  map.outcomes[0].progress = [
    { key: 'r-enter', useCaseCode: 'UC-1', actor: 'x', requires: [{ condition: 'signed-in customer', origin: 'authorized' }], produces: ['session'] },
    { key: 'r-draft', useCaseCode: 'UC-2', actor: 'x', requires: [{ condition: 'session', origin: 'supplied', supplierStepKey: 'r-enter' }], produces: ['draft'] },
    { key: 'r-submit', useCaseCode: 'UC-4', actor: 'x', requires: [{ condition: 'draft', origin: 'supplied', supplierStepKey: 'r-draft' }], produces: ['session'] },
    // The second round re-enters on what the first round produced.
    { key: 'r-draft-again', useCaseCode: 'UC-2', actor: 'x', requires: [{ condition: 'session', origin: 'supplied', supplierStepKey: 'r-submit' }], produces: ['draft'] },
  ];
  assert.deepEqual(errorsOf(map), []);
});

test('a cycle entered through one authorized step runs; removing that entry strands the whole cycle', () => {
  const map = cycleMap();
  map.outcomes[0].progress.push(
    { key: 'r-entry', useCaseCode: 'UC-1', actor: 'x', requires: [{ condition: 'signed-in customer', origin: 'authorized' }], produces: ['c'] },
  );
  // c-a now has two possible sources modelled as the entry plus the cycle: the
  // entry supplies c, so c-a, c-b and c-c all run.
  map.outcomes[0].progress[0].requires[0].supplierStepKey = 'r-entry';
  assert.deepEqual(errorsOf(map), []);
  map.outcomes[0].progress.pop();
  map.outcomes[0].progress[0].requires[0].supplierStepKey = 'c-c';
  assert.equal(errorsOf(map).length, 3);
});

// T03 — two independent goals and a legitimate optional branch.

test('two independent goals and a legitimate optional branch pass without invented links', () => {
  const map = intactMap();
  // An alternative way to pay: reachable, optional, linked to nothing else.
  map.outcomes[0].progress.push({
    key: 'a-pay-on-account', useCaseCode: 'UC-4', actor: 'customer', alternativeOf: 'a-pay',
    requires: [{ condition: 'eligible order', origin: 'supplied', supplierStepKey: 'a-place-order' }],
    produces: ['completed transaction'],
  });
  assert.deepEqual(errorsOf(map, { acceptedUseCaseCodes: UC_CODES }), []);
  // Removing the required branch fails the outcome that depended on it — only
  // that one; the optional branch does not silently stand in for it.
  map.outcomes[0].progress.splice(1, 1);
  delete map.outcomes[0].progress[1].alternativeOf;
  map.handoffs = [];
  map.outcomes[0].wholeResultCheck.criticalHandoffs = [];
  assert.deepEqual(errorsOf(map), ['outcome result-b: step b-open-report requires "completed transaction" but supplier step a-pay does not exist']);
});

test('a stranded branch fails exactly the outcomes that depend on it, and nothing else', () => {
  const map = intactMap();
  // The payment now waits for a lock that itself waits for the payment.
  map.outcomes[0].progress.push({
    key: 'a-lock', useCaseCode: 'UC-4', actor: 'customer',
    requires: [{ condition: 'completed transaction', origin: 'supplied', supplierStepKey: 'a-pay' }], produces: ['lock'],
  });
  map.outcomes[0].progress[1].requires[0] = { condition: 'lock', origin: 'supplied', supplierStepKey: 'a-lock' };
  const errors = errorsOf(map);
  assert.deepEqual(errors.map(error => error.split(':')[0]), ['outcome result-a', 'outcome result-a', 'outcome result-b']);
  assert.match(errors[0], /step a-pay can never start: it waits for "lock" from step a-lock/);
  assert.match(errors[1], /step a-lock can never start: it waits for "completed transaction" from step a-pay/);
  assert.match(errors[2], /step b-open-report can never start: it waits for "completed transaction" from step a-pay/);
  // The order step is enterable on its own and is not reported.
  assert.ok(errors.every(error => !error.includes('a-place-order can never start')));
});

test('an authorized external prerequisite needs no supplier inside the system', () => {
  const map = intactMap();
  map.outcomes[1].progress[0] = {
    key: 'b-open-report', useCaseCode: '', actor: 'billing provider', external: true,
    requires: [{ condition: 'billing feed is reachable', origin: 'authorized' }],
    produces: ['daily total'],
  };
  map.outcomes[1].start.authorizedInputs.push('billing feed is reachable');
  assert.deepEqual(errorsOf(map, { acceptedUseCaseCodes: UC_CODES }), []);
});

test('a step may not name a use case that is not accepted', () => {
  const map = intactMap();
  map.outcomes[0].progress[0].useCaseCode = 'UC-99';
  assert.deepEqual(errorsOf(map, { acceptedUseCaseCodes: UC_CODES }), ['outcome result-a: step a-place-order names use case UC-99 that is not accepted']);
  // Without the accepted set the reference is not judged.
  assert.deepEqual(errorsOf(map), []);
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
  assert.deepEqual(errorsOf(map), ['outcome result-a: whole-result check names unknown handoff h-unknown']);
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
  withoutSupplier.outcomes[0].progress[1].requires[0] = { condition: 'eligible order', origin: 'supplied' };
  assert.notEqual(outcomeMapSemanticDigest(base), outcomeMapSemanticDigest(decoded(withoutSupplier)));
});
