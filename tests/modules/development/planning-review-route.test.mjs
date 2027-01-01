import assert from 'node:assert/strict';
import test from 'node:test';
import { routePlanningVerdict } from '../../../dist/modules/development/domain/planning-review-route.js';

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
