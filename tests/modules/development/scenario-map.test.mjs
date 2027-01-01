import assert from 'node:assert/strict';
import test from 'node:test';

import { SCENARIO_MAP_SCHEMA, decodeScenarioMap, validateScenarioBaseline, validateScenarioAssignments } from '../../../dist/modules/development/domain/scenario-map.js';
import { buildCanonicalDevelopmentTaskGraph, decodeDevelopmentTaskGraphProposal } from '../../../dist/modules/development/domain/development-task-graph.js';
import { DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA } from '../../../dist/modules/development/domain/development-schemas.js';
import { createDevelopmentTaskGraphCheckProvider, createScenarioMapCheckProvider, scenarioMapPayloadContract } from '../../../dist/modules/development/application/development-check-providers.js';

const map = { schemaVersion: SCENARIO_MAP_SCHEMA, steps: [
  { key: 'open', scenario: 'User opens a list', action: 'Open list', expected: 'List appears', participants: ['user'], acceptanceCriterionIds: [1] },
  { key: 'save', scenario: 'User saves', action: 'Save item', expected: 'Item appears', participants: ['user'], acceptanceCriterionIds: [2] },
] };
const item = (key, kind, extra = {}) => ({ key, kind, taskKind: kind, executionSkill: 'skill', executionMode: 'mode', projectRepositoryId: 1, acceptanceCriterionIds: [1, 2], dependsOnKeys: [], changeScopes: [], required: true, criticality: 'blocker', ...extra });
const proposal = () => ({ schemaVersion: DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA,
  implementationItems: [item('impl', 'implementation', { objective: 'Deliver flow', scenarioStepKeys: ['save', 'open'] }), item('helper', 'implementation', { required: false, objective: 'Support flow', scenarioStepKeys: [] })],
  verificationItems: [item('verify', 'verification', { objective: 'Verify the flow', scenarioStepKeys: ['open', 'save'], checkPlan: 'Open the list and save an item' })], integrationTargets: [] });
const developmentCase = { epicId: 1, formalizationCertificate: { hash: 'f' }, solutionContract: { hash: 's' }, acceptanceBaselineHash: 'a', srs: { hash: 'r' }, acceptanceCriteria: [{ artifactId: 1 }, { artifactId: 2 }] };

test('decode requires typed, uniquely keyed steps', () => {
  assert.deepEqual(decodeScenarioMap(map), { ok: true, value: map });
  assert.equal(decodeScenarioMap({ ...map, steps: [map.steps[0], map.steps[0]] }).ok, false);
  assert.equal(decodeScenarioMap({ ...map, steps: [{ ...map.steps[0], action: '', acceptanceCriterionIds: ['1'] }] }).ok, false);
  assert.equal(decodeScenarioMap({ ...map, steps: [{ ...map.steps[0], participants: [] }] }).ok, false);
  assert.equal(decodeScenarioMap({ ...map, steps: [{ ...map.steps[0], acceptanceCriterionIds: [] }] }).ok, false);
});

test('baseline rejects unknown criteria and missing coverage', () => {
  assert.deepEqual(validateScenarioBaseline(map, developmentCase), []);
  const errors = validateScenarioBaseline({ ...map, steps: [{ ...map.steps[0], acceptanceCriterionIds: [1, 99] }] }, developmentCase);
  assert.ok(errors.some(error => error.includes('99')));
  assert.ok(errors.some(error => error.includes('2')));
});

test('assignments require one responsible owner, matching AC and observable verification', () => {
  assert.deepEqual(validateScenarioAssignments(map, proposal()), []);
  const graph = proposal();
  graph.implementationItems[0].acceptanceCriterionIds = [1];
  graph.implementationItems[0].objective = '';
  graph.implementationItems.push(item('other', 'implementation', { scenarioStepKeys: ['open', 'unknown'] }));
  graph.verificationItems[0].checkPlan = '';
  const errors = validateScenarioAssignments(map, graph);
  assert.ok(errors.some(error => error.includes('unknown')));
  assert.ok(errors.some(error => error.includes('exactly one')));
  assert.ok(errors.some(error => error.includes('objective')));
  assert.ok(errors.some(error => error.includes('share an acceptance criterion')));
  assert.ok(errors.some(error => error.includes('checkPlan')));
  graph.verificationItems[0].scenarioStepKeys = [];
  assert.ok(validateScenarioAssignments(map, graph).some(error => error.includes('must include scenario step')));
  graph.implementationItems[0].scenarioStepKeys = [];
  assert.ok(validateScenarioAssignments(map, graph).some(error => error.includes('save')));
});

test('verification covers every step of its AC and rejects steps belonging only to other ACs', () => {
  const expanded = { ...map, steps: [...map.steps, { ...map.steps[0], key: 'reopen' }] };
  const graph = proposal();
  graph.implementationItems[0].scenarioStepKeys.push('reopen');
  graph.verificationItems = [item('verify-one', 'verification', {
    acceptanceCriterionIds: [1], objective: 'Verify list', scenarioStepKeys: ['open'], checkPlan: 'Open and reopen the list',
  })];
  let errors = validateScenarioAssignments(expanded, graph);
  assert.ok(errors.some(error => error.includes('reopen')));
  graph.verificationItems[0].scenarioStepKeys.push('reopen');
  assert.deepEqual(validateScenarioAssignments(expanded, graph), []);
  graph.verificationItems[0].scenarioStepKeys.push('save');
  errors = validateScenarioAssignments(expanded, graph);
  assert.ok(errors.some(error => error.includes('save') && error.includes('outside')));
});

test('new fields survive decoding and canonical graph construction; historical items remain readable', () => {
  const decoded = decodeDevelopmentTaskGraphProposal(proposal());
  assert.equal(decoded.ok, true);
  const snapshot = buildCanonicalDevelopmentTaskGraph(developmentCase, decoded.value, { schema: 'x', ref: 'x', hash: 'x' });
  assert.deepEqual(snapshot.implementationItems.find(value => value.key === 'impl').scenarioStepKeys, ['open', 'save']);
  assert.equal(snapshot.implementationItems.find(value => value.key === 'impl').objective, 'Deliver flow');
  assert.equal(snapshot.verificationItems[0].checkPlan, 'Open the list and save an item');
  const legacy = proposal();
  delete legacy.implementationItems[0].objective;
  delete legacy.implementationItems[0].scenarioStepKeys;
  delete legacy.verificationItems[0].checkPlan;
  assert.equal(decodeDevelopmentTaskGraphProposal(legacy).ok, true);
  assert.ok(validateScenarioAssignments(map, legacy).length > 0);
});

test('scenario gate validates the accepted baseline and rejects missing planner input', () => {
  const runCase = { ...developmentCase, schemaVersion: 'factory.development-case.v1' };
  let submitted = map;
  let schema = SCENARIO_MAP_SCHEMA;
  let version = '1.5.0';
  let bindings = { developmentCase: runCase, scenarioMap: map };
  const db = { prepare(sql) { return { get() {
    if (sql.includes('JOIN tasks')) return { metadata: JSON.stringify({ process_node_input: { bindings } }) };
    if (sql.includes('factory_managed_node_submissions')) return { id: 1, schema_version: schema, payload_snapshot: JSON.stringify(submitted), content_hash: 'digest' };
    if (sql.includes('factory_process_runs')) return { input_schema: runCase.schemaVersion, input_snapshot: JSON.stringify(runCase), module_name: 'solution-development', module_version: version };
    throw new Error('unexpected query');
  } }; } };
  const candidateSets = { read() { return { role: 'author', workplaceRef: { processRunId: 1 }, members: [{ productRef: { schemaId: schema, ref: 'managed-node-submission:1', digest: 'digest' } }] }; } };
  const args = { subjectCandidateSetRef: 'candidate-set:1', parameters: { processRunId: 1 } };
  const analyst = createScenarioMapCheckProvider({ db, candidateSets });
  assert.equal(analyst.run(args), 'passed');
  submitted = { ...map, steps: [map.steps[0]] };
  assert.equal(analyst.run(args).outcome, 'failed');
  assert.deepEqual(scenarioMapPayloadContract.validate(map), []);
  schema = DEVELOPMENT_TASK_GRAPH_PROPOSAL_SCHEMA;
  submitted = proposal();
  const planner = createDevelopmentTaskGraphCheckProvider({ db, candidateSets,
    taskGraphPolicy: { validate: () => ({ valid: true, errors: [], reasonCodes: [] }) },
    readSrsContent: () => ({ status: 'unavailable', reason: 'fixture' }),
  });
  bindings = { developmentCase: runCase };
  assert.equal(planner.run(args).outcome, 'failed');
  version = '1.4.0';
  assert.notEqual(planner.run(args).outcome, 'failed');
});
