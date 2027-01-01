import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

function readJson(relativePath) {
  return JSON.parse(readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

test('artifact_create template uses the real MCP argument names and embeds provenance in metadata', () => {
  const template = readJson('src/process-modules/modules/formalization/package/resources/artifact-create-call-template.json');
  assert.equal(template.tool, 'artifact_create');
  assert.deepEqual(
    Object.keys(template.arguments).sort(),
    ['code', 'epic_id', 'metadata', 'parent_artifact_id', 'path', 'project_id', 'project_repository_id', 'status', 'title', 'type'],
  );
  assert.equal(template.arguments.metadata.process_module_ref, 'solution-formalization@1.1.0');
  assert.ok('execution_id' in template.arguments.metadata);
  assert.ok('input_snapshot_hash' in template.arguments.metadata);
});

test('trace_add template matches the real MCP contract exactly', () => {
  const template = readJson('src/process-modules/modules/formalization/package/resources/trace-add-call-template.json');
  assert.equal(template.tool, 'trace_add');
  assert.deepEqual(
    Object.keys(template.arguments).sort(),
    ['link_type', 'source_id', 'target_id', 'target_type'],
  );
  assert.equal(template.arguments.target_type, 'artifact');
  assert.equal(template.call_provenance.process_module_ref, 'solution-formalization@1.1.0');
});

test('outcome_map template registers an OUTCOME_MAP artifact with a machine-fillable body spec', () => {
  const template = readJson('src/process-modules/modules/formalization/package/resources/outcome-map-call-template.json');
  assert.equal(template.tool, 'artifact_create');
  assert.equal(template.arguments.type, 'OUTCOME_MAP');
  assert.deepEqual(
    Object.keys(template.arguments).sort(),
    ['code', 'epic_id', 'metadata', 'parent_artifact_id', 'path', 'project_id', 'project_repository_id', 'status', 'title', 'type'],
  );
  assert.equal(template.arguments.metadata.process_module_ref, 'solution-formalization@1.1.0');
  assert.equal(template.arguments.status, 'draft');
  // File-first discipline: the map body spec is machine-fillable and the
  // post-call verify forbids editing the file after create.
  assert.equal(template._MAP_BODY_SPEC.schemaVersion, 'factory.outcome-map.v1');
  assert.match(template._PRE_CALL_INSTRUCTION, /BEFORE calling artifact_create/);
  assert.match(template._PRE_CALL_INSTRUCTION, /never edited after create/i);
  assert.match(template._POST_CALL_VERIFY, /NEVER edit the file after artifact_create/);
  // Owner routing: an unresolved gap names its desk or a human with a question.
  assert.equal(
    template._MAP_BODY_SPEC.unresolvedGaps[0].owner,
    'use-case|acceptance|product|architecture|human',
  );
  assert.match(template._MAP_BODY_SPEC.outcomes[0].atomicCriterionIds, /acceptance_stage/);
});

test('review verdict template carries the optional outcome_decisions composition field', () => {
  const template = readJson('src/process-modules/modules/formalization/package/resources/review-verdict-call-template.json');
  assert.equal(template.tool, 'product_submit');
  assert.equal(template.arguments.schema, 'factory.review-verdict.v1');
  assert.deepEqual(
    Object.keys(template.arguments.content).sort(),
    ['findings', 'outcome_decisions', 'subject_candidate_set_ref', 'verdict'],
  );
  const decision = template.arguments.content.outcome_decisions[0];
  assert.deepEqual(
    Object.keys(decision).sort(),
    ['decision', 'first_unsupported_link', 'grounds', 'outcome_key', 'owner'],
  );
  assert.match(template._OUTCOME_DECISIONS_VALUES, /One decision per outcome key/);
  assert.match(
    template._OUTCOME_DECISIONS_VALUES,
    /owner \(routing prefix\)/,
  );
  assert.match(template._PRE_CALL_INSTRUCTION, /use-case:\|acceptance:\|requirements:\|product:\|architecture:/);
  assert.match(template._PRE_CALL_INSTRUCTION, /composition review/);
});

test('worker_done template matches fenced single-use completion contract', () => {
  const template = readJson('src/process-modules/modules/formalization/package/resources/worker-done-call-template.json');
  assert.equal(template.tool, 'worker_done');
  assert.deepEqual(
    Object.keys(template.arguments).sort(),
    ['execution_id', 'result', 'task_id', 'worker_id'],
  );
  assert.equal(template.completion_assertions.no_unresolved_FILL_placeholders, true);
});
