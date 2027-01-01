import assert from 'node:assert/strict';
import test from 'node:test';
import { ARCHITECTURE_AMENDMENT_SCHEMA, decodeArchitectureAmendment } from '../../../dist/modules/development/domain/architecture-amendment.js';
import { prepareDevelopmentWorkspaceTemplate } from '../../../dist/modules/development/application/development-workspace-preparation.js';
import { routePlanningVerdict } from '../../../dist/modules/development/domain/planning-review-route.js';

const amendment = { schemaVersion: ARCHITECTURE_AMENDMENT_SCHEMA, baseSrsHash: 'srs',
  previousAmendmentHash: null, addressedFindings: ['architecture:UC-1'],
  decisions: [{ key: 'handoff', detail: 'Define the boundary', affectedRefs: ['UC-1'] }] };

test('amendments require explicit baseline, findings and unique decisions', () => {
  assert.equal(decodeArchitectureAmendment(amendment).ok, true);
  assert.equal(decodeArchitectureAmendment({ ...amendment, baseSrsHash: '' }).ok, false);
  assert.equal(decodeArchitectureAmendment({ ...amendment, decisions: [...amendment.decisions, ...amendment.decisions] }).ok, false);
  assert.equal(routePlanningVerdict({ verdict: 'changes_requested', findings: [{ subjectRef: 'requirements:FR-1' }] }, 'pass-2'), 'baseline-review-required');
  for (const subjectRef of ['requirements:FR-1', 'acceptance:AC-1', 'srs-contract:SRS-1']) {
    assert.equal(routePlanningVerdict({ verdict: 'changes_requested', findings: [{ subjectRef }] }, 'pass-5'), 'baseline-review-required');
  }
});

test('a new architecture desk receives an editable copy of the previous amendment', () => {
  const source = JSON.stringify({ schema: ARCHITECTURE_AMENDMENT_SCHEMA, content: { baseSrsHash: 'FILL_' } });
  const context = { profile: { id: 'development-architecture-author' },
    materializedName: 'architecture-amendment-submit-call.json', sourceContent: source,
    currentContent: source, isFresh: true, task: { metadata: { process_node_input: { bindings: {
      srs: { hash: 'srs' }, architectureAmendments: [{ reference: { hash: 'prior' }, content: amendment }],
      reviewFeedback: [{ subjectRef: 'architecture:UC-2' }],
    } } } } };
  const call = JSON.parse(prepareDevelopmentWorkspaceTemplate(context));
  assert.equal(call.content.previousAmendmentHash, 'prior');
  assert.deepEqual(call.content.decisions, amendment.decisions);
  assert.deepEqual(call.content.addressedFindings, ['architecture:UC-2']);
  assert.equal(prepareDevelopmentWorkspaceTemplate({ ...context, isFresh: false }), null);
});
