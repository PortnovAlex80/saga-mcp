import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { prepareDevelopmentWorkspaceTemplate } from '../../../dist/modules/development/application/development-workspace-preparation.js';

const sourceContent = readFileSync(new URL(
  '../../../src/process-modules/modules/development/package/resources/task-graph-submit-call-template.json',
  import.meta.url,
), 'utf8');
const developmentCase = {
  schemaVersion: 'factory.development-case.v1',
  acceptanceCriteria: [{ artifactId: 7, code: 'AC-7', implementationRequired: true, criticality: 'blocker' }],
  repositories: [{ projectRepositoryId: 1, integrationBranch: 'main', expectedBaseCommit: 'abc' }],
};
const scenarioMap = {
  schemaVersion: 'factory.scenario-map.v1',
  steps: [{ key: 'open', scenario: 'Open', action: 'Open', expected: 'Visible',
    participants: ['user'], acceptanceCriterionIds: [7] }],
};
const context = (currentContent, recovery = false) => ({
  profile: { id: 'development-task-graph-planner' },
  materializedName: 'task-graph-submit-call.json',
  sourceContent, currentContent,
  task: { metadata: {
    process_node_input: { bindings: { developmentCase, scenarioMap } },
    ...(recovery ? { recovery_feedback: { schemaVersion: 'factory.production-cell-recovery-feedback.v1' } } : {}),
  } },
});

test('initial template is machine-filled with frozen criteria and scenario keys', () => {
  const result = JSON.parse(prepareDevelopmentWorkspaceTemplate(context(sourceContent)));
  assert.deepEqual(result.content.verificationItems[0].acceptanceCriterionIds, [7]);
  assert.deepEqual(result.content.verificationItems[0].scenarioStepKeys, ['open']);
  assert.equal(result.content.integrationTargets[0].projectRepositoryId, 1);
  assert.ok(!JSON.stringify(result).includes('FILL_'));
});

test('a partially rejected repair draft is preserved', () => {
  const draft = JSON.stringify({
    schema: 'factory.development-task-graph-proposal.v1',
    content: { schemaVersion: 'factory.development-task-graph-proposal.v1',
      implementationItems: [{ key: 'partial', acceptanceCriterionIds: [] }],
      verificationItems: [], integrationTargets: [] },
  });
  assert.equal(prepareDevelopmentWorkspaceTemplate(context(draft, true)), null);
});
