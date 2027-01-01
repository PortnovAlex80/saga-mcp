import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CORRECTION_ROUTING_MATRIX,
  INSTALLED_MODULE_LOADERS,
  MODULE_DEFINITION_EXPORTS,
} from './fixtures/correction-routing-matrix.mjs';

// T15 — every relevant graph node and role of every installed process module
// has a row in the correction routing matrix. The matrix is what lets a later
// phase claim "any step can surface a problem and the owner is known"; a node
// missing from it would be a step where a finding has no demonstrated route.

const EXPECTED_ROLES = cell => (cell.review ? ['author', 'reviewer'] : ['author']);

const entriesFor = (moduleName, nodeId) =>
  CORRECTION_ROUTING_MATRIX.filter(entry => entry.module === moduleName && entry.nodeId === nodeId);

test('every node of every installed module has exactly one matrix row with the right kind and roles', async () => {
  for (const [moduleName, load] of Object.entries(INSTALLED_MODULE_LOADERS)) {
    const module = await load();
    const refExport = Object.entries(module).find(([name]) => name.endsWith('_PROCESS_MODULE_REF'));
    assert.ok(refExport, `${moduleName}: module ref export missing`);
    assert.equal(refExport[1].name, moduleName, `${moduleName}: matrix key must equal the installed module name`);
    const definition = module[MODULE_DEFINITION_EXPORTS[moduleName]];
    assert.ok(definition?.flow?.nodes, `${moduleName}: module definition export missing`);
    for (const node of definition.flow.nodes) {
      const entries = entriesFor(moduleName, node.id);
      assert.equal(entries.length, 1, `${moduleName}/${node.id}: expected one matrix row, found ${entries.length}`);
      const [entry] = entries;
      assert.equal(entry.kind, node.kind, `${moduleName}/${node.id}: kind drifted (${entry.kind} vs ${node.kind})`);
      if (node.kind === 'production-cell') {
        assert.ok(node.cellDefinition, `${moduleName}/${node.id}: production cell without a cell definition`);
        assert.deepEqual(entry.roles, EXPECTED_ROLES(node.cellDefinition),
          `${moduleName}/${node.id}: roles drifted (review configured: ${Boolean(node.cellDefinition.review)})`);
      } else {
        assert.deepEqual(entry.roles, [], `${moduleName}/${node.id}: only production cells carry roles`);
      }
    }
  }
});

test('the matrix names no node that the installed graphs do not contain', async () => {
  const installed = new Set();
  for (const [moduleName, load] of Object.entries(INSTALLED_MODULE_LOADERS)) {
    const module = await load();
    for (const node of module[MODULE_DEFINITION_EXPORTS[moduleName]].flow.nodes) installed.add(`${moduleName}/${node.id}`);
  }
  const stale = CORRECTION_ROUTING_MATRIX
    .filter(entry => !installed.has(`${entry.module}/${entry.nodeId}`))
    .map(entry => `${entry.module}/${entry.nodeId}`);
  assert.deepEqual(stale, [], `stale matrix rows: ${stale.join(', ')}`);
});

test('every production, review, verification and settlement row states what can slip through, who owns it and where it restarts', () => {
  const required = ['desk', 'subject', 'inputs', 'operation', 'gate', 'slips', 'raises', 'owner', 'route', 'budget', 'inheritedMaterial', 'restart', 'phase'];
  const routes = new Set(['local', 'loop', 'continuation', 'stop', 'terminal', 'n/a']);
  for (const entry of CORRECTION_ROUTING_MATRIX) {
    const where = `${entry.module}/${entry.nodeId}`;
    for (const field of required) {
      assert.ok(typeof entry[field] === 'string' && entry[field].trim().length > 0, `${where}: ${field} is required`);
    }
    assert.ok(routes.has(entry.route), `${where}: unknown route '${entry.route}'`);
    assert.ok(Array.isArray(entry.tests), `${where}: tests must be an array`);
    if (entry.kind === 'production-cell' || entry.kind === 'human' || entry.route === 'stop') {
      assert.ok(entry.tests.length > 0 || entry.kind === 'human', `${where}: a step that can surface a finding needs a test id`);
    }
    if (entry.kind === 'production-cell') {
      assert.ok(typeof entry.tracker === 'string' && entry.tracker.length > 0, `${where}: tracker is required for a production cell`);
    }
  }
});

test('the known explicit boundaries are recorded as stops, not as working routes', () => {
  // These are the boundaries phase three must turn into routes or keep with a
  // justified reason. Listing them here makes a silent "fix" visible.
  const boundaries = {
    'solution-formalization/reconcile-what': 'stop',
    'solution-development/stop-for-architecture-review': 'stop',
    'solution-development/verify-acceptance': 'stop',
  };
  for (const [key, route] of Object.entries(boundaries)) {
    const [moduleName, nodeId] = key.split('/');
    const entry = entriesFor(moduleName, nodeId)[0];
    assert.ok(entry, `${key}: missing`);
    assert.equal(entry.route, route, `${key}: route changed to '${entry.route}' — update the boundary list and prove the new route with a test`);
  }
});
