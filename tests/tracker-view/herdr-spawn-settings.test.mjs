// The «Воркер спавна» admin block as the ONE worker configuration source.
//
// Pins (operator decision 2027-01-02):
//   1. The block persists provider ('herdr' | 'claude'), template and worker
//      parallelism in the herdr sidecar (herdr-settings.mjs).
//   2. Startup pinning: persisted choice wins when the tracker env carries no
//      explicit SAGA_WORKER_PROVIDER / SAGA_HERDR_WORKER_TEMPLATE; an explicit
//      env var still wins (documented in the UI).
//   3. Under herdr the template-derived model is what /api/models reports.
//      Operator correction (2027-01-02, follow-up): the main-page model
//      selector stays THE daily control as a WRITABLE proxy over this store —
//      its options are the models derived from the installed worker templates,
//      a choice resolves back to a template (saga-*-worker launcher first,
//      else the generic *-worker carrying the model) and is written through
//      the SAME sidecar; parallelism is NOT touched; applies to NEW engine
//      launches.
//   4. Under claude the old model-catalogue path is byte-for-byte preserved.
//   5. At factory start under herdr the block parallelism (not the model
//      catalogue limit) is written into lifecycle_execution_controls
//      concurrency + model_concurrency_limit.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import {
  initShared,
  withDb,
  withDbWrite,
  respondJson,
  readJsonRequest,
} from '../../tracker-view/shared.mjs';
import { createAdminEndpointsApi } from '../../tracker-view/admin-endpoints.mjs';
import { createModelManagementApi } from '../../tracker-view/model-management.mjs';
import { createBoardRenderApi } from '../../tracker-view/board-render.mjs';
import {
  DEFAULT_WORKER_TEMPLATE,
  deriveHerdrModelOptions,
  deriveHerdrTemplateModel,
  pinWorkerSpawnEnv,
  readHerdrState,
  resolveHerdrTemplateForModel,
  resolveWorkerSpawnChoice,
  writeHerdrState,
} from '../../tracker-view/herdr-settings.mjs';

const require = createRequire(import.meta.url);
const Database = require('../../node_modules/better-sqlite3');

// --- request/response stubs (dev-root.test.mjs style) -----------------------
function jsonRequest(body) {
  const req = new PassThrough();
  req.headers = { 'content-type': 'application/json' };
  req.end(JSON.stringify(body));
  return req;
}
function jsonResponse() {
  return {
    statusCode: null,
    body: null,
    writeHead(code) { this.statusCode = code; },
    end(payload) { this.body = payload ? JSON.parse(payload) : null; },
  };
}
function waitFor(predicate, timeoutMs = 4000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out'));
      setTimeout(poll, 10);
    };
    poll();
  });
}

// Minimal better-sqlite3 stand-in for paths that only probe the DB.
class FakeDatabase {
  prepare() { return { get: () => null, run: () => ({ changes: 0 }) }; }
  close() {}
}

// --- env hygiene -------------------------------------------------------------
const ENV_KEYS = [
  'SAGA_WORKER_PROVIDER', 'SAGA_HERDR_WORKER_TEMPLATE', 'HERDR_TEMPLATES_DIR',
  'SAGA_FACTORY_CHECKPOINT_STORE', 'SAGA_DEV_ROOT', 'USERPROFILE', 'DB_PATH',
];
const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
function setEnv(k, v) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
test.after(() => { for (const [k, v] of Object.entries(savedEnv)) setEnv(k, v); });

// --- fixtures ----------------------------------------------------------------
const base = mkdtempSync(path.join(os.tmpdir(), 'herdr-spawn-'));
const templatesDir = path.join(base, 'templates');
const storeRoot = path.join(base, 'checkpoints');
const devRootDir = path.join(base, 'dev-root');
const statePath = path.join(base, 'herdr-template.json'); // dirname(storeRoot)/herdr-template.json
mkdirSync(templatesDir, { recursive: true });
mkdirSync(storeRoot, { recursive: true });
mkdirSync(devRootDir, { recursive: true });

// Cloud GLM worker: `--model glm-5.3-flashx` must be parsed out of `command:`.
writeFileSync(path.join(templatesDir, 'glm-speed-worker.md'), [
  '---',
  'description: Pi on the Z.AI GLM Coding Plan - SPEED WORKER (fixture)',
  'command: "node" "pi-cli.js" --provider zai --model glm-5.3-flashx --thinking max',
  '---',
  '', 'body', '',
].join('\n'), 'utf8');
// Operator selector example (2027-01-02): TWO templates carry glm-5.3 — the
// saga-*-worker launcher must win over the generic glm worker, and the option
// label lists both.
writeFileSync(path.join(templatesDir, 'saga-author-worker.md'), [
  '---',
  'description: Saga author worker on GLM-5.3 (fixture)',
  'command: "node" "pi-cli.js" --provider zai --model glm-5.3 --thinking max',
  '---',
  '', 'body', '',
].join('\n'), 'utf8');
writeFileSync(path.join(templatesDir, 'glm-regular-worker.md'), [
  '---',
  'description: Pi on GLM-5.3 - REGULAR WORKER (fixture)',
  'command: "node" "pi-cli.js" --provider zai --model glm-5.3 --thinking max',
  '---',
  '', 'body', '',
].join('\n'), 'utf8');
// Same split for glm-5.4.
writeFileSync(path.join(templatesDir, 'saga-reviewer-worker.md'), [
  '---',
  'description: Saga reviewer worker on GLM-5.4 (fixture)',
  'command: "node" "pi-cli.js" --provider zai --model glm-5.4 --thinking max',
  '---',
  '', 'body', '',
].join('\n'), 'utf8');
writeFileSync(path.join(templatesDir, 'glm-hard-worker.md'), [
  '---',
  'description: Pi on GLM-5.4 - HARD WORKER (fixture)',
  'command: "node" "pi-cli.js" --provider zai --model glm-5.4 --thinking max',
  '---',
  '', 'body', '',
].join('\n'), 'utf8');
// Local Saga worker: `--model nano` (parsed like the real template).
writeFileSync(path.join(templatesDir, 'saga-worker-nano.md'), [
  '---',
  'description: Mistral Vibe on the local Mistral 5 Nano — Saga factory worker (fixture)',
  'command: "vibe.exe" --model nano --approval-policy auto-approve',
  '---',
  '', 'body', '',
].join('\n'), 'utf8');
// Worker WITHOUT a --model flag → description fallback.
writeFileSync(path.join(templatesDir, 'muse-worker.md'), [
  '---',
  'description: Muse local worker without a model flag',
  'command: "muse.exe" --port 9292',
  '---',
  '', 'body', '',
].join('\n'), 'utf8');
// NOT a worker (must never enter the catalogue).
writeFileSync(path.join(templatesDir, 'zcode-pi.md'), [
  '---', 'description: interactive agent', 'command: "pi.exe"', '---', '',
].join('\n'), 'utf8');

function resetSpawnEnv({ provider, template } = {}) {
  setEnv('SAGA_WORKER_PROVIDER', provider);
  setEnv('SAGA_HERDR_WORKER_TEMPLATE', template);
  setEnv('HERDR_TEMPLATES_DIR', templatesDir);
  setEnv('SAGA_FACTORY_CHECKPOINT_STORE', storeRoot);
}
function rmState() { rmSync(statePath, { force: true }); }

// Real temp saga.db with the tables the factory-start transaction touches.
const dbPath = path.join(base, 'saga.db');
{
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT, description TEXT, status TEXT, updated_at TEXT);
    CREATE TABLE repositories (id INTEGER PRIMARY KEY, name TEXT, default_branch TEXT);
    CREATE TABLE project_repositories (id INTEGER PRIMARY KEY, project_id INTEGER, repository_id INTEGER, role TEXT, local_path TEXT, integration_branch TEXT, status TEXT);
    CREATE TABLE epics (id INTEGER PRIMARY KEY, project_id INTEGER, name TEXT, description TEXT, branch TEXT, status TEXT, priority TEXT);
    CREATE TABLE lifecycle_execution_controls (epic_id INTEGER PRIMARY KEY, engine_state TEXT, engine_pid INTEGER, concurrency INTEGER, started_at TEXT, stopped_at TEXT, concurrency_changed_at TEXT, model_provider TEXT, model_name TEXT, model_effort TEXT, model_concurrency_limit INTEGER, updated_at TEXT);
    CREATE TABLE factory_orders (id INTEGER PRIMARY KEY, order_ref TEXT, project_id INTEGER, epic_id INTEGER, source_kind TEXT, source_url TEXT, source_final_url TEXT, source_media_type TEXT, source_digest TEXT, source_body TEXT, state TEXT, last_error TEXT, updated_at TEXT);
    CREATE TABLE activity_log (id INTEGER PRIMARY KEY, entity_type TEXT, entity_id INTEGER, action TEXT, summary TEXT, created_at TEXT);
  `);
  db.close();
}
function controlRow(epicId) {
  return withDb(db => db.prepare(
    'SELECT * FROM lifecycle_execution_controls WHERE epic_id=?',
  ).get(epicId));
}

// Factory-start API whose git bootstrap ALWAYS fails (devRoot contains a FILE
// named exactly like the checkout dir): the control row is already durable at
// that point, and the lifecycle engine is never spawned — a clean seam to pin
// what factory start wrote into lifecycle_execution_controls.
const IDEA_DIGEST = 'sha256:aaaabbbbccccddddeeeeffff';
function startApi() {
  return createAdminEndpointsApi({
    runtimeConfig: { orchestrationMode: 'factory-lifecycle' },
    dbPath,
    page: (title, body) => body,
    sagaApplication: {},
    captureIdeaSource: async () => ({
      requestedUrl: 'https://example.com/product-idea',
      finalUrl: 'https://example.com/product-idea',
      mediaType: 'text/markdown',
      body: 'product idea body',
      digest: IDEA_DIGEST,
      capturedAt: new Date().toISOString(),
    }),
    workerModel: 'glm-4.7',
  });
}
// name = idea-<digest.slice(-12)>; pre-create a FILE at the checkout path.
writeFileSync(path.join(devRootDir, 'idea-' + IDEA_DIGEST.slice(-12)), 'not a directory', 'utf8');

// Wipe the durable rows between factory-start runs (ids are rowid-based and
// restart from 1 on an empty table).
function resetControlTables() {
  withDbWrite(db => {
    for (const table of [
      'lifecycle_execution_controls', 'factory_orders', 'activity_log',
      'project_repositories', 'epics', 'repositories', 'projects',
    ]) {
      db.prepare(`DELETE FROM ${table}`).run();
    }
  });
}

const modelApiDeps = () => ({
  runtimeConfig: {
    lmStudioUrl: 'http://127.0.0.1:1234/v1',
    zaiBaseUrl: 'https://api.z.ai/api/anthropic',
  },
  withDb,
  withDbWrite,
  respondJson,
  readJsonRequest,
  workerModel: 'glm-4.7',
});

// --- 1. Effective choice defaults -------------------------------------------
test('spawn choice defaults: claude + saga-worker-nano + factory concurrency', () => {
  rmState();
  resetSpawnEnv();
  const choice = resolveWorkerSpawnChoice();
  assert.equal(choice.provider, 'claude');
  assert.equal(choice.providerSource, 'default');
  assert.equal(choice.template, DEFAULT_WORKER_TEMPLATE);
  assert.equal(choice.templateSource, 'default');
  assert.equal(choice.parallelism, 2); // DEFAULT_FACTORY_CONCURRENCY
});

// --- 2. POST /api/herdr/template/set persists + mirrors into env -------------
test('template/set persists provider+template+parallelism and mirrors them into process env', async () => {
  resetSpawnEnv();
  rmState();
  writeHerdrState({ auto_approve: true }); // must survive the template write
  const api = createAdminEndpointsApi({
    runtimeConfig: { orchestrationMode: 'factory-lifecycle' },
    dbPath, page: t => t, sagaApplication: {}, workerModel: 'glm-4.7',
  });
  const res = jsonResponse();
  api.handleHerdrTemplateSet(jsonRequest({
    provider: 'herdr', template: 'glm-speed-worker', worker_parallelism: 4,
  }), res);
  await waitFor(() => res.body !== null);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.provider, 'herdr');
  assert.equal(res.body.template, 'glm-speed-worker');
  assert.equal(res.body.worker_parallelism, 4);
  assert.match(res.body.note, /Действует на новые запуски движка/);

  const state = readHerdrState();
  assert.equal(state.provider, 'herdr');
  assert.equal(state.template, 'glm-speed-worker');
  assert.equal(state.worker_parallelism, 4);
  assert.equal(state.auto_approve, true, 'approval key must survive the merge write');

  assert.equal(process.env.SAGA_WORKER_PROVIDER, 'herdr');
  assert.equal(process.env.SAGA_HERDR_WORKER_TEMPLATE, 'glm-speed-worker');
});

test('template/set validates provider, parallelism and the template name', async () => {
  resetSpawnEnv();
  const api = createAdminEndpointsApi({
    runtimeConfig: { orchestrationMode: 'factory-lifecycle' },
    dbPath, page: t => t, sagaApplication: {}, workerModel: 'glm-4.7',
  });
  for (const [payload, code, fragment] of [
    [{ provider: 'herdr', template: 'glm-speed-worker', worker_parallelism: 0 }, 400, 'worker_parallelism'],
    [{ provider: 'herdr', template: 'glm-speed-worker', worker_parallelism: 11 }, 400, 'worker_parallelism'],
    [{ provider: 'docker', template: 'glm-speed-worker', worker_parallelism: 2 }, 400, 'provider'],
    [{ provider: 'herdr', worker_parallelism: 2 }, 400, 'template'],
    [{ provider: 'herdr', template: 'no-such-worker', worker_parallelism: 2 }, 404, 'не найден'],
  ]) {
    const res = jsonResponse();
    api.handleHerdrTemplateSet(jsonRequest(payload), res);
    await waitFor(() => res.body !== null);
    assert.equal(res.statusCode, code, JSON.stringify(payload));
    assert.match(res.body.error, new RegExp(fragment));
  }
});

test('template/set accepts the claude provider without a template', async () => {
  resetSpawnEnv({ provider: 'herdr', template: 'glm-speed-worker' });
  const api = createAdminEndpointsApi({
    runtimeConfig: { orchestrationMode: 'factory-lifecycle' },
    dbPath, page: t => t, sagaApplication: {}, workerModel: 'glm-4.7',
  });
  const res = jsonResponse();
  api.handleHerdrTemplateSet(jsonRequest({ provider: 'claude', worker_parallelism: 3 }), res);
  await waitFor(() => res.body !== null);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.provider, 'claude');
  assert.equal(res.body.worker_parallelism, 3);
  assert.equal(process.env.SAGA_WORKER_PROVIDER, 'claude');
  // The herdr template stays pinned so switching back to herdr restores it.
  assert.equal(process.env.SAGA_HERDR_WORKER_TEMPLATE, 'glm-speed-worker');
  const state = readHerdrState();
  assert.equal(state.provider, 'claude');
});

// --- 3. Startup env pinning (precedence) --------------------------------------
// The pin reads the sidecar THROUGH the passed env — plain objects must carry
// SAGA_FACTORY_CHECKPOINT_STORE so tests never touch the operator's real file.
test('startup pinning: a tracker WITHOUT the env vars runs the persisted choice', () => {
  rmState();
  writeHerdrState({ provider: 'herdr', template: 'glm-speed-worker', worker_parallelism: 4 });
  const env = { SAGA_FACTORY_CHECKPOINT_STORE: storeRoot }; // no explicit spawn env
  const pinned = pinWorkerSpawnEnv(env);
  assert.equal(pinned.provider, 'herdr');
  assert.equal(pinned.explicitEnv.provider, false);
  assert.equal(env.SAGA_WORKER_PROVIDER, 'herdr');
  assert.equal(env.SAGA_HERDR_WORKER_TEMPLATE, 'glm-speed-worker');
});

test('startup pinning: an explicit env var wins over the persisted choice', () => {
  rmState();
  writeHerdrState({ provider: 'herdr', template: 'glm-speed-worker' });
  const env = {
    SAGA_FACTORY_CHECKPOINT_STORE: storeRoot,
    SAGA_WORKER_PROVIDER: 'claude',
    SAGA_HERDR_WORKER_TEMPLATE: 'saga-worker-nano',
  };
  const pinned = pinWorkerSpawnEnv(env);
  assert.equal(pinned.provider, 'claude');
  assert.equal(pinned.explicitEnv.provider, true);
  assert.equal(pinned.explicitEnv.template, true);
  assert.equal(env.SAGA_WORKER_PROVIDER, 'claude');
  assert.equal(env.SAGA_HERDR_WORKER_TEMPLATE, 'saga-worker-nano');
});

test('startup pinning: persisted claude pins claude explicitly (no silent herdr)', () => {
  rmState();
  writeHerdrState({ provider: 'claude' });
  const env = { SAGA_FACTORY_CHECKPOINT_STORE: storeRoot };
  const pinned = pinWorkerSpawnEnv(env);
  assert.equal(pinned.provider, 'claude');
  assert.equal(env.SAGA_WORKER_PROVIDER, 'claude');
  assert.equal(env.SAGA_HERDR_WORKER_TEMPLATE, undefined, 'no persisted template → nothing pinned');
});

// --- 4. Template-derived model ------------------------------------------------
test('derived model: --model parsed from the command line, description fallback, name fallback', () => {
  resetSpawnEnv();
  assert.equal(deriveHerdrTemplateModel('glm-speed-worker').model, 'glm-5.3-flashx');
  assert.equal(deriveHerdrTemplateModel('saga-worker-nano').model, 'nano');
  const noFlag = deriveHerdrTemplateModel('muse-worker');
  assert.equal(noFlag.model, null);
  assert.equal(noFlag.display, 'Muse local worker without a model flag');
  const missing = deriveHerdrTemplateModel('ghost-worker');
  assert.equal(missing.model, null);
  assert.equal(missing.display, 'ghost-worker');
});

// --- 4b. Model catalogue derived from the installed worker templates ----------
test('deriveHerdrModelOptions: one option per distinct model, templates listed', () => {
  resetSpawnEnv();
  const options = deriveHerdrModelOptions();
  const models = options.map(o => o.model).sort();
  assert.deepEqual(models, ['glm-5.3', 'glm-5.3-flashx', 'glm-5.4', 'nano']);
  const byModel = Object.fromEntries(options.map(o => [o.model, o.templates]));
  assert.deepEqual(byModel['glm-5.3'], ['glm-regular-worker', 'saga-author-worker']);
  assert.deepEqual(byModel['glm-5.4'], ['glm-hard-worker', 'saga-reviewer-worker']);
  assert.deepEqual(byModel['glm-5.3-flashx'], ['glm-speed-worker']);
  assert.deepEqual(byModel['nano'], ['saga-worker-nano']);
});

test('deriveHerdrModelOptions: unavailable templates dir yields no options', () => {
  setEnv('HERDR_TEMPLATES_DIR', path.join(base, 'no-such-templates'));
  try {
    assert.deepEqual(deriveHerdrModelOptions(), []);
    assert.equal(resolveHerdrTemplateForModel('glm-5.3'), null);
  } finally {
    setEnv('HERDR_TEMPLATES_DIR', templatesDir);
  }
});

// --- 4c. Model → template resolution (the selector proxy rule) ----------------
// Rule: prefer a `saga-*-worker` launcher template carrying the model when
// installed, else the first (alphabetically) generic `*-worker` template
// carrying it.
test('model→template resolution: saga launcher preferred, generic fallback, unknown → null', () => {
  resetSpawnEnv();
  assert.equal(resolveHerdrTemplateForModel('glm-5.3'), 'saga-author-worker',
    'saga-*-worker launcher wins over the generic glm worker');
  assert.equal(resolveHerdrTemplateForModel(' glm-5.3 '), 'saga-author-worker', 'id is trimmed');
  assert.equal(resolveHerdrTemplateForModel('glm-5.4'), 'saga-reviewer-worker');
  assert.equal(resolveHerdrTemplateForModel('glm-5.3-flashx'), 'glm-speed-worker',
    'no saga launcher for this model → generic *-worker fallback');
  assert.equal(resolveHerdrTemplateForModel('nano'), 'saga-worker-nano');
  assert.equal(resolveHerdrTemplateForModel('glm-4.7'), null, 'unknown id → null');
  assert.equal(resolveHerdrTemplateForModel(''), null);
});

// --- 5. GET /api/herdr/templates ----------------------------------------------
test('templates endpoint reports provider, parallelism, derived model and env overrides', async () => {
  rmState();
  resetSpawnEnv({ provider: 'herdr', template: 'glm-speed-worker' });
  writeHerdrState({ worker_parallelism: 4 });
  pinWorkerSpawnEnv(process.env); // tracker startup: records the explicit env overrides
  const api = createAdminEndpointsApi({
    runtimeConfig: { orchestrationMode: 'factory-lifecycle' },
    dbPath, page: t => t, sagaApplication: {}, workerModel: 'glm-4.7',
  });
  const res = jsonResponse();
  api.handleHerdrTemplatesList({}, res);
  await waitFor(() => res.body !== null);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.available, true);
  assert.equal(res.body.provider, 'herdr');
  assert.equal(res.body.worker_parallelism, 4);
  assert.equal(res.body.derived_model, 'glm-5.3-flashx');
  assert.deepEqual(res.body.env_overrides, { provider: true, template: true });
  const names = res.body.templates.map(t => t.name);
  assert.ok(names.includes('glm-speed-worker'));
  assert.ok(names.includes('saga-worker-nano'));
  assert.ok(!names.includes('zcode-pi'), 'non-worker templates stay out of the catalogue');
  const glm = res.body.templates.find(t => t.name === 'glm-speed-worker');
  assert.equal(glm.model, 'glm-5.3-flashx');
  assert.equal(glm.isCurrent, true);
});

// --- 6. /api/models + /api/model/set under HERDR ------------------------------
// Operator correction (2027-01-02, follow-up): the selector is a writable
// proxy over the spawn store. GET /api/models keeps reporting the derived
// current model + template + parallelism and additionally serves the derived
// options; POST /api/model/set resolves the chosen model to a worker template
// (saga launcher first) and writes it through the SAME sidecar — parallelism
// untouched, no DB control-row write, no claude settings.json switch.
test('under herdr /api/models reports the derived model, the options, and is writeable', () => {
  resetSpawnEnv({ provider: 'herdr', template: 'glm-speed-worker' });
  writeHerdrState({ worker_parallelism: 4 });
  initShared({ dbPath: 'unused.db', Database: FakeDatabase, workerLogRoots: [] });
  const api = createModelManagementApi(modelApiDeps());
  const res = jsonResponse();
  api.handleModelsList({}, res);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.current, 'glm-5.3-flashx');
  assert.equal(res.body.current_source, 'herdr-template');
  assert.equal(res.body.worker_template, 'glm-speed-worker');
  assert.equal(res.body.worker_parallelism, 4);
  assert.equal(res.body.model_writeable, true);
  const herdr = Object.fromEntries((res.body.herdr_models || []).map(o => [o.model, o]));
  assert.equal(herdr['glm-5.3-flashx'].current, true);
  assert.deepEqual(herdr['glm-5.3'].templates, ['glm-regular-worker', 'saga-author-worker']);
  assert.equal(herdr['glm-5.3'].current, false);
  assert.ok(Array.isArray(res.body.models) && res.body.models.length > 0,
    'the catalogue is still served (it powers the claude mode)');
});

test('under herdr /api/model/set resolves the model to a saga template through the store', async () => {
  resetSpawnEnv({ provider: 'herdr', template: 'saga-worker-nano' });
  rmState();
  writeHerdrState({ provider: 'herdr', template: 'saga-worker-nano', worker_parallelism: 4, auto_approve: true });
  let reads = 0; let writes = 0;
  const countDb = fn => { reads += 1; return fn(() => ({ prepare: () => ({ get: () => null }) })); };
  const countWrite = fn => { writes += 1; return fn(() => ({ prepare: () => ({ run: () => ({ changes: 0 }) }) })); };
  const api = createModelManagementApi({ ...modelApiDeps(), withDb: countDb, withDbWrite: countWrite });
  const res = jsonResponse();
  api.handleModelSet(jsonRequest({ model: 'glm-5.3', epic_id: 7 }), res);
  await waitFor(() => res.body !== null);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.model, 'glm-5.3');
  assert.equal(res.body.template, 'saga-author-worker', 'saga-*-worker launcher preferred');
  assert.equal(res.body.provider, 'herdr');
  assert.equal(res.body.worker_parallelism, 4, 'parallelism NOT touched by the selector');
  assert.match(res.body.note, /новые запуски движка/);
  assert.equal(writes, 0, 'no DB control-row write under herdr');
  assert.equal(reads, 0, 'no DB read under herdr');

  const state = readHerdrState();
  assert.equal(state.template, 'saga-author-worker', 'written through the same sidecar store');
  assert.equal(state.provider, 'herdr', 'provider preserved by the merge write');
  assert.equal(state.worker_parallelism, 4, 'sidecar parallelism preserved');
  assert.equal(state.auto_approve, true, 'auto_approve preserved by the merge write');
  assert.equal(process.env.SAGA_HERDR_WORKER_TEMPLATE, 'saga-author-worker',
    'env mirror for this tracker\'s new engine spawns');
  assert.equal(process.env.SAGA_WORKER_PROVIDER, 'herdr');
});

test('under herdr /api/model/set generic fallback: flashx → glm-speed-worker', async () => {
  resetSpawnEnv({ provider: 'herdr', template: 'saga-worker-nano' });
  rmState();
  writeHerdrState({ provider: 'herdr', template: 'saga-worker-nano', worker_parallelism: 2 });
  const api = createModelManagementApi(modelApiDeps());
  const res = jsonResponse();
  api.handleModelSet(jsonRequest({ model: 'glm-5.3-flashx' }), res);
  await waitFor(() => res.body !== null);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.template, 'glm-speed-worker', 'generic *-worker fallback');
  assert.equal(res.body.worker_parallelism, 2, 'parallelism untouched');
  assert.equal(readHerdrState().template, 'glm-speed-worker');
});

test('under herdr /api/model/set unknown model → 400 listing the available ids', async () => {
  resetSpawnEnv({ provider: 'herdr', template: 'glm-speed-worker' });
  rmState();
  const api = createModelManagementApi(modelApiDeps());
  const res = jsonResponse();
  api.handleModelSet(jsonRequest({ model: 'glm-4.7', epic_id: 1 }), res);
  await waitFor(() => res.body !== null);
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.code, 'MODEL_UNKNOWN_HERDR');
  assert.deepEqual([...res.body.available_models].sort(),
    ['glm-5.3', 'glm-5.3-flashx', 'glm-5.4', 'nano']);
  assert.match(res.body.error, /неизвестная модель: glm-4\.7/);
  assert.match(res.body.error, /glm-5\.3-flashx/, 'available ids listed in the error');
  assert.equal(readHerdrState().template, undefined, 'nothing written');
  assert.equal(process.env.SAGA_HERDR_WORKER_TEMPLATE, 'glm-speed-worker',
    'env untouched by the refused write');
});

test('under herdr /api/model/set without a model → 400', async () => {
  resetSpawnEnv({ provider: 'herdr', template: 'glm-speed-worker' });
  const api = createModelManagementApi(modelApiDeps());
  const res = jsonResponse();
  api.handleModelSet(jsonRequest({ epic_id: 1 }), res);
  await waitFor(() => res.body !== null);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /model required/);
});

test('under herdr the derived model falls back to the description in /api/models', () => {
  resetSpawnEnv({ provider: 'herdr', template: 'muse-worker' });
  initShared({ dbPath: 'unused.db', Database: FakeDatabase, workerLogRoots: [] });
  const api = createModelManagementApi(modelApiDeps());
  const res = jsonResponse();
  api.handleModelsList({}, res);
  assert.equal(res.body.current, 'Muse local worker without a model flag');
  assert.equal(res.body.worker_template, 'muse-worker');
});

// --- 7. CLAUDE mode unchanged --------------------------------------------------
test('under claude /api/models stays the catalogue with a live DB current', () => {
  const fakeHome = path.join(base, 'home-claude');
  mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });
  writeFileSync(path.join(fakeHome, '.claude', 'settings.json'), JSON.stringify({
    model: 'opus',
    env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'tok' },
  }), 'utf8');
  const priorHome = process.env.USERPROFILE;
  process.env.USERPROFILE = fakeHome;
  try {
    resetSpawnEnv({ provider: 'claude', template: 'glm-speed-worker' });
    rmState();
    initShared({ dbPath, Database, workerLogRoots: [] });
    const api = createModelManagementApi(modelApiDeps());
    const res = jsonResponse();
    api.handleModelsList({}, res);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.worker_provider, 'claude');
    assert.equal(res.body.model_writeable, true);
    assert.equal(res.body.current, 'glm-4.7', 'workerModel fallback with no control rows');
    assert.ok(res.body.models.some(m => m.id === 'glm-5.2'));

    // POST /api/model/set — full old path: settings.json switch + control row.
    const setRes = jsonResponse();
    api.handleModelSet(jsonRequest({ model: 'glm-5.2', epic_id: 1 }), setRes);
    return waitFor(() => setRes.body !== null).then(() => {
      assert.equal(setRes.statusCode, 200);
      assert.equal(setRes.body.ok, true);
      assert.equal(setRes.body.model, 'glm-5.2');
      const settings = JSON.parse(readFileSync(path.join(fakeHome, '.claude', 'settings.json'), 'utf8'));
      assert.equal(settings.env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'glm-5.2');
      assert.ok(existsSync(path.join(fakeHome, '.claude', 'settings.cloud.json')),
        'cloud template captured inside the redirected home only');
      const row = controlRow(1);
      assert.equal(row.model_name, 'glm-5.2');
      assert.equal(row.model_provider, 'zai');
      assert.equal(row.model_concurrency_limit, 10, 'glm-5.2 catalogue limit (old behaviour)');

      const after = jsonResponse();
      api.handleModelsList({}, after);
      assert.equal(after.body.current, 'glm-5.2', 'current follows the DB row');
    });
  } finally {
    setEnv('USERPROFILE', priorHome);
  }
});

// --- 8. Factory start: the block is the concurrency source --------------------
test('factory start under herdr writes the block parallelism into the control row', async () => {
  resetSpawnEnv({ provider: 'herdr', template: 'glm-speed-worker' });
  rmState();
  writeHerdrState({ provider: 'herdr', template: 'glm-speed-worker', worker_parallelism: 4 });
  resetControlTables();
  initShared({ dbPath, Database, workerLogRoots: [], devRoot: devRootDir });
  const api = startApi();
  const res = jsonResponse();
  api.handleFactoryStart(jsonRequest({ idea_url: 'https://example.com/product-idea' }), res);
  await waitFor(() => res.body !== null);
  // The checkout path is a FILE → git bootstrap fails AFTER the control row is
  // durable and BEFORE any engine spawn: the exact seam this test pins.
  assert.equal(res.statusCode, 500);
  assert.match(res.body.error, /^git bootstrap:/);
  const row = controlRow(1);
  assert.equal(row.concurrency, 4, 'block parallelism → concurrency');
  assert.equal(row.model_concurrency_limit, 4, 'block parallelism → limit (catalogue limit ignored)');
  assert.equal(row.model_name, 'glm-5.3-flashx', 'template-derived model');
  assert.equal(row.model_provider, 'herdr');
  assert.equal(row.model_effort, null);
  assert.equal(row.engine_state, 'stopped');
});

test('factory start under herdr follows a parallelism change', async () => {
  resetSpawnEnv({ provider: 'herdr', template: 'glm-speed-worker' });
  writeHerdrState({ provider: 'herdr', template: 'glm-speed-worker', worker_parallelism: 2 });
  resetControlTables();
  initShared({ dbPath, Database, workerLogRoots: [], devRoot: devRootDir });
  const api = startApi();
  const res = jsonResponse();
  api.handleFactoryStart(jsonRequest({ idea_url: 'https://example.com/product-idea' }), res);
  await waitFor(() => res.body !== null);
  assert.equal(res.statusCode, 500); // same blocked-checkout seam
  const row = controlRow(1);
  assert.equal(row.concurrency, 2);
  assert.equal(row.model_concurrency_limit, 2);
  assert.equal(row.model_name, 'glm-5.3-flashx');
});

test('factory start under claude keeps the model-catalogue behaviour', async () => {
  resetSpawnEnv({ provider: 'claude', template: 'glm-speed-worker' });
  rmState();
  resetControlTables();
  initShared({ dbPath, Database, workerLogRoots: [], devRoot: devRootDir });
  const api = startApi();
  const res = jsonResponse();
  api.handleFactoryStart(jsonRequest({ idea_url: 'https://example.com/product-idea' }), res);
  await waitFor(() => res.body !== null);
  assert.equal(res.statusCode, 500);
  const row = controlRow(1);
  // No control rows yet → workerModel fallback glm-4.7: limit 2, effort high,
  // concurrency = min(requested 2, catalogue limit 2) — the OLD path.
  assert.equal(row.model_name, 'glm-4.7');
  assert.equal(row.model_provider, 'zai');
  assert.equal(row.model_effort, 'high');
  assert.equal(row.model_concurrency_limit, 2);
  assert.equal(row.concurrency, 2);
});

// --- 9. Board model selector ---------------------------------------------------
function boardApiWith(spawnView) {
  return createBoardRenderApi({
    RELOAD_SEC: 30,
    loadBoard: () => ({ empty: true, epicById: {}, tasks: [] }),
    theme: {
      COLS: [], PROJECT_COLORS: [], PRIO: {}, TYPE_COLORS: {}, TYPE_LABEL: {},
      STATUS_LABEL: {}, STATUS_COLOR: {}, LINK_COLORS: {}, LINK_GLYPH: {},
    },
    modelApi: {
      workerSpawnView: spawnView,
      ZAI_MODELS: [{ id: 'glm-4.7', limit: 2, note: '' }],
      LMSTUDIO_MODELS: [],
      LMSTUDIO_ONLINE: false,
    },
    runtimeConfig: {},
  });
}

test('board model selector under herdr: enabled proxy with the template-derived options', () => {
  initShared({ dbPath: 'unused.db', Database: FakeDatabase, workerLogRoots: [] });
  const api = boardApiWith(() => ({
    provider: 'herdr', writeable: true, template: 'saga-author-worker', parallelism: 4,
    model: 'glm-5.3', currentModel: 'glm-5.3',
    options: [
      { model: 'glm-5.3', templates: ['glm-regular-worker', 'saga-author-worker'], current: true },
      { model: 'glm-5.3-flashx', templates: ['glm-speed-worker'], current: false },
      { model: 'glm-5.4', templates: ['glm-hard-worker', 'saga-reviewer-worker'], current: false },
      { model: 'nano', templates: ['saga-worker-nano'], current: false },
    ],
  }));
  const html = api.renderBoard('1', [{ id: 1, name: 'p', color: '#000' }]);
  // ENABLED (the daily control), tagged as the herdr proxy, with the hint.
  assert.doesNotMatch(html, /<select id="agent-model-select" disabled/);
  assert.match(html, /<select id="agent-model-select" data-spawn-provider="herdr"/);
  assert.match(html, /Выбор модели выбирает шаблон воркера\. Действует на новые запуски движка\./);
  // Current option: `<model> · шаблон <name>`; other options list every
  // template providing the model.
  assert.match(html, /<option value="glm-5\.3" selected>glm-5\.3 · шаблон saga-author-worker<\/option>/);
  assert.match(html, /<option value="glm-5\.3-flashx">glm-5\.3-flashx · glm-speed-worker<\/option>/);
  assert.match(html, /<option value="glm-5\.4">glm-5\.4 · glm-hard-worker \/ saga-reviewer-worker<\/option>/);
  assert.match(html, /<option value="nano">nano · saga-worker-nano<\/option>/);
  // The claude catalogue stays out of the herdr selector.
  assert.doesNotMatch(html, /Z\.ai \(облако, подписка\)/);
});

test('board model selector under herdr with a model-less current template: state option first', () => {
  initShared({ dbPath: 'unused.db', Database: FakeDatabase, workerLogRoots: [] });
  const api = boardApiWith(() => ({
    provider: 'herdr', writeable: true, template: 'muse-worker', parallelism: 2,
    model: 'Muse local worker without a model flag', currentModel: null,
    options: [{ model: 'nano', templates: ['saga-worker-nano'], current: false }],
  }));
  const html = api.renderBoard('1', [{ id: 1, name: 'p', color: '#000' }]);
  assert.doesNotMatch(html, /<select id="agent-model-select" disabled/);
  assert.match(html,
    /<option value="" selected>Muse local worker without a model flag · шаблон muse-worker<\/option>/,
    'the true current state is shown when no model can be derived');
  assert.match(html, /<option value="nano">nano · saga-worker-nano<\/option>/);
});

test('board model selector under claude: the catalogue stays unchanged', () => {
  initShared({ dbPath: 'unused.db', Database: FakeDatabase, workerLogRoots: [] });
  const api = boardApiWith(() => ({
    provider: 'claude', writeable: true, template: 'glm-speed-worker', parallelism: 4,
    model: null, currentModel: null, options: [],
  }));
  const html = api.renderBoard('1', [{ id: 1, name: 'p', color: '#000' }]);
  assert.doesNotMatch(html, /<select id="agent-model-select" disabled/);
  assert.doesNotMatch(html, /data-spawn-provider="herdr"/);
  assert.match(html, /Z\.ai \(облако, подписка\)/);
  assert.match(html, /<option value="glm-4\.7" data-limit="2"/);
});

// --- 10. Admin page -------------------------------------------------------------
test('admin page renders the provider toggle, parallelism and the required hint', () => {
  resetSpawnEnv({ provider: 'herdr', template: 'glm-speed-worker' });
  initShared({ dbPath: 'unused.db', Database: FakeDatabase, workerLogRoots: [] });
  const api = createAdminEndpointsApi({
    runtimeConfig: { orchestrationMode: 'factory-lifecycle' },
    dbPath, page: (title, body) => body, sagaApplication: {}, workerModel: 'glm-4.7',
  });
  const html = api.renderAdmin([], null);
  assert.match(html, /Шаблон задаёт агента и модель воркера\. Действует на новые запуски движка\./);
  assert.match(html, /name="worker_provider" value="herdr"/);
  assert.match(html, /name="worker_provider" value="claude"/);
  assert.match(html, /id="herdr-parallelism"[^>]*max="10"/);
  assert.match(html, /id="herdr-template-select"/, 'herdr template selector kept');
  assert.match(html, /id="claude-model-select"/, 'claude-mode model catalogue kept');
});
