// Napkin-start project names: «Идея на салфетке» projects used to surface on
// the board as unreadable `idea-<digest12>` rows, because BOTH the project
// name and the repository directory were derived from the idea-source digest
// (tracker-view/admin-endpoints.mjs). Pins the operator ask (2027-01-02):
//   1. NEW napkin projects get a human-readable name: the idea's first
//      meaningful line — markdown heading markers / «Идея на салфетке:» /
//      "Idea on a napkin:" prefixes / wrapping quotes stripped, whitespace
//      collapsed, capped at ~60 chars at a word boundary. Cyrillic stays
//      as-is (the board renders it fine). No readable line (empty/garbage/
//      binary source) → the old `idea-<digest12>` fallback.
//   2. A name already taken by another project gets ' (2)', ' (3)'…
//      appended — display-level only, identity stays the row id.
//   3. The repository DIRECTORY stays the stable digest key: the binding's
//      local_path must keep pointing at idea-<digest12> (unchanged derivation).
//   4. Existing projects are NOT migrated — only the start path writes names.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import {
  initShared,
  withDb,
  withDbWrite,
} from '../../tracker-view/shared.mjs';
import {
  createAdminEndpointsApi,
  ensureUniqueProjectName,
} from '../../tracker-view/admin-endpoints.mjs';
import { deriveReadableProjectName } from '../../tracker-view/product-idea-source.mjs';

const require = createRequire(import.meta.url);
const Database = require('../../node_modules/better-sqlite3');

// --- helpers -----------------------------------------------------------------
function mdSource(body, { mediaType = 'text/markdown', digest } = {}) {
  return {
    requestedUrl: 'https://example.com/product-idea',
    finalUrl: 'https://example.com/product-idea',
    mediaType,
    body,
    digest: digest ?? 'sha256:aaaa',
    capturedAt: new Date().toISOString(),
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

// --- 1. Readable name derivation ----------------------------------------------
test('derivation strips the russian napkin prefix and heading markers', () => {
  assert.equal(
    deriveReadableProjectName(mdSource('# Идея на салфетке: Мой супер-продукт\n\nДетали идеи')),
    'Мой супер-продукт',
  );
});

test('derivation strips the english prefix (case-insensitive)', () => {
  assert.equal(
    deriveReadableProjectName(mdSource('Idea on a napkin: Cargo Logistics Platform')),
    'Cargo Logistics Platform',
  );
  assert.equal(
    deriveReadableProjectName(mdSource('ИДЕЯ НА САЛФЕТКЕ: дрон-доставщик')),
    'дрон-доставщик',
  );
});

test('derivation strips wrapping quotes after the prefix', () => {
  assert.equal(
    deriveReadableProjectName(mdSource('# Идея на салфетке: «Каверзная идея»')),
    'Каверзная идея',
  );
  assert.equal(
    deriveReadableProjectName(mdSource('"Просто идея в кавычках"')),
    'Просто идея в кавычках',
  );
});

test('derivation keeps a plain heading intact and skips decoration lines', () => {
  assert.equal(
    deriveReadableProjectName(mdSource('# Платформа учёта времени')),
    'Платформа учёта времени',
  );
  assert.equal(
    deriveReadableProjectName(mdSource('---\n***\nНастоящая идея')),
    'Настоящая идея',
  );
});

test('derivation collapses whitespace', () => {
  assert.equal(
    deriveReadableProjectName(mdSource('#  Идея\tна  салфетке:    Много   пробелов  ')),
    'Много пробелов',
  );
});

test('derivation moves past a prefix-only first line', () => {
  assert.equal(
    deriveReadableProjectName(mdSource('Идея на салфетке:\nСборник идей')),
    'Сборник идей',
  );
});

test('derivation caps at 60 chars on a word boundary (Cyrillic kept)', () => {
  const longLine = Array(5).fill('Мама мыла раму').join(' '); // 74 chars
  assert.ok(longLine.length > 60);
  const expected = Array(4).fill('Мама мыла раму').join(' '); // 59 chars
  const name = deriveReadableProjectName(mdSource(longLine));
  assert.equal(name, expected);
  assert.ok(name.length <= 60);
});

test('derivation hard-caps a single overlong word at 60 chars', () => {
  assert.equal(deriveReadableProjectName(mdSource('А'.repeat(70))), 'А'.repeat(60));
});

test('derivation strips dangling list punctuation left by the cut', () => {
  const name = deriveReadableProjectName(mdSource('слово, '.repeat(9) + 'слово'));
  assert.equal(name, 'слово, слово, слово, слово, слово, слово, слово, слово');
  assert.doesNotMatch(name, /[,;:]$/);
  assert.ok(name.length <= 60);
});

test('derivation reads the HTML title line, not the markup', () => {
  assert.equal(
    deriveReadableProjectName(mdSource(
      '<!DOCTYPE html>\n<html><head><title>Идея на салфетке: Веб-морда</title></head>'
      + '<body><p>Текст</p></body></html>',
      { mediaType: 'text/html' },
    )),
    'Веб-морда',
  );
});

test('derivation falls back to null for binary, empty and decoration-only sources', () => {
  assert.equal(
    deriveReadableProjectName(mdSource('%PDF-1.7 binary', { mediaType: 'application/pdf' })),
    null,
  );
  assert.equal(deriveReadableProjectName(mdSource('')), null);
  assert.equal(deriveReadableProjectName(mdSource('---\n***\n---')), null);
  assert.equal(deriveReadableProjectName(mdSource('   \n\t\n')), null);
});

// --- 2. Display-level uniqueness ------------------------------------------------
test('uniqueness: free name as-is, taken name gets (2), then (3)', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'napkin-uniq-'));
  try {
    const db = new Database(path.join(base, 'saga.db'));
    db.prepare('CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT)').run();
    assert.equal(ensureUniqueProjectName(db, 'Мой супер-продукт'), 'Мой супер-продукт');

    db.prepare("INSERT INTO projects (name) VALUES ('Мой супер-продукт')").run();
    assert.equal(ensureUniqueProjectName(db, 'Мой супер-продукт'), 'Мой супер-продукт (2)');

    db.prepare("INSERT INTO projects (name) VALUES ('Мой супер-продукт (2)')").run();
    assert.equal(ensureUniqueProjectName(db, 'Мой супер-продукт'), 'Мой супер-продукт (3)');
    db.close();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('uniqueness: a bare (2) row does not block the base name', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'napkin-uniq2-'));
  try {
    const db = new Database(path.join(base, 'saga.db'));
    db.prepare('CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT)').run();
    db.prepare("INSERT INTO projects (name) VALUES ('X (2)')").run();
    assert.equal(ensureUniqueProjectName(db, 'X'), 'X');
    db.close();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// --- 3. The start path writes the readable name, the dir stays digest-based ----
// Same seam as herdr-spawn-settings.test.mjs: devRoot contains a FILE named
// exactly like the digest checkout dir → git bootstrap fails AFTER the durable
// rows are written and BEFORE any engine spawn. No engine, no model calls.
const DIGEST = `sha256:${'9'.repeat(52)}1234abcd5678`; // digest12 = '1234abcd5678'
const DIGEST12 = '1234abcd5678';
const IDEA_BODY = '# Идея на салфетке: Мой супер-продукт\n\nДетали и обоснование идеи.';

const ENV_KEYS = [
  'SAGA_WORKER_PROVIDER', 'SAGA_HERDR_WORKER_TEMPLATE', 'HERDR_TEMPLATES_DIR',
  'SAGA_FACTORY_CHECKPOINT_STORE', 'SAGA_DEV_ROOT',
];
const savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
function setEnv(k, v) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
test.after(() => { for (const [k, v] of Object.entries(savedEnv)) setEnv(k, v); });

const base = mkdtempSync(path.join(os.tmpdir(), 'napkin-start-'));
const devRootDir = path.join(base, 'dev-root');
const storeRoot = path.join(base, 'checkpoints');
mkdirSync(devRootDir, { recursive: true });
mkdirSync(storeRoot, { recursive: true });
// Block the digest checkout path with a FILE → git bootstrap fails at mkdir.
writeFileSync(path.join(devRootDir, `idea-${DIGEST12}`), 'not a directory', 'utf8');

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
initShared({ dbPath, Database, workerLogRoots: [], devRoot: devRootDir });

// claude provider → the model choice falls back to workerModel (no herdr
// templates, no sidecar of the operator is touched: checkpoint store redirected).
setEnv('SAGA_WORKER_PROVIDER', 'claude');
setEnv('SAGA_HERDR_WORKER_TEMPLATE', '');
setEnv('SAGA_FACTORY_CHECKPOINT_STORE', storeRoot);

function resetTables() {
  withDbWrite(db => {
    for (const table of [
      'lifecycle_execution_controls', 'factory_orders', 'activity_log',
      'project_repositories', 'epics', 'repositories', 'projects',
    ]) {
      db.prepare(`DELETE FROM ${table}`).run();
    }
  });
}

function startApi(capture) {
  return createAdminEndpointsApi({
    runtimeConfig: { orchestrationMode: 'factory-lifecycle' },
    dbPath,
    page: (title, body) => body,
    sagaApplication: {},
    captureIdeaSource: capture ?? (async () => mdSource(IDEA_BODY, { digest: DIGEST })),
    workerModel: 'glm-4.7',
  });
}

async function startAndWait(api) {
  const res = jsonResponse();
  api.handleFactoryStart(jsonRequest({ idea_url: 'https://example.com/product-idea' }), res);
  await waitFor(() => res.body !== null);
  return res;
}

function projectRow(id) {
  return withDb(db => db.prepare('SELECT id,name,description FROM projects WHERE id=?').get(id));
}
function repoRow(id) {
  return withDb(db => db.prepare('SELECT id,name FROM repositories WHERE id=?').get(id));
}
function bindingRow(projectId) {
  return withDb(db => db.prepare(
    'SELECT local_path FROM project_repositories WHERE project_id=?',
  ).get(projectId));
}
function epicRow(projectId) {
  return withDb(db => db.prepare(
    'SELECT id,name FROM epics WHERE project_id=?',
  ).get(projectId));
}

test('napkin start writes the readable name; the repo dir stays digest-based', async () => {
  resetTables();
  const res = await startAndWait(startApi());
  // The blocked-checkout seam: rows are durable, no engine was spawned.
  assert.equal(res.statusCode, 500);
  assert.match(res.body.error, /^git bootstrap:/);

  const project = projectRow(1);
  assert.equal(project.name, 'Мой супер-продукт');
  assert.match(project.description, /UNTRUSTED PRODUCT IDEA SOURCE/);

  assert.equal(repoRow(1).name, 'Мой супер-продукт', 'repositories.name carries the readable name');

  const binding = bindingRow(1);
  assert.equal(path.resolve(binding.local_path), path.resolve(path.join(devRootDir, `idea-${DIGEST12}`)),
    'project_repositories.local_path keeps the digest directory');

  assert.equal(epicRow(1).name, 'REQ-001-Мой супер-продукт');

  // The activity log row is only written on the fully successful path — the
  // git-bootstrap seam returns before it. Pin the order provenance instead.
  const order = withDb(db => db.prepare(
    'SELECT state,last_error,source_digest FROM factory_orders WHERE project_id=1',
  ).get());
  assert.equal(order.state, 'start_failed');
  assert.match(order.last_error, /^git bootstrap:/);
  assert.equal(order.source_digest, DIGEST);
});

test('a duplicate idea gets (2), (3)… suffixes; the digest dir is reused as-is', async () => {
  // Tables NOT reset: the previous test's project already owns the name.
  for (const [index, expected] of [[2, 'Мой супер-продукт (2)'], [3, 'Мой супер-продукт (3)']]) {
    const res = await startAndWait(startApi());
    assert.equal(res.statusCode, 500);
    const project = projectRow(index);
    assert.equal(project.name, expected);
    assert.equal(repoRow(index).name, expected);
    assert.equal(
      path.resolve(bindingRow(index).local_path),
      path.resolve(path.join(devRootDir, `idea-${DIGEST12}`)),
      'the stable digest checkout path is unchanged for every start',
    );
  }
});

test('unreadable (binary) source falls back to the digest name, dir unchanged', async () => {
  resetTables();
  const capture = async () => mdSource('%PDF-1.7', {
    mediaType: 'application/pdf',
    digest: DIGEST,
  });
  const res = await startAndWait(startApi(capture));
  assert.equal(res.statusCode, 500);
  const project = projectRow(1);
  assert.equal(project.name, `idea-${DIGEST12}`, 'digest fallback preserved');
  assert.equal(
    path.resolve(bindingRow(1).local_path),
    path.resolve(path.join(devRootDir, `idea-${DIGEST12}`)),
  );
});

test('existing projects are not migrated: a pre-existing readable name just gets the suffix', async () => {
  resetTables();
  withDbWrite(db => db.prepare(
    "INSERT INTO projects (name,description,status) VALUES ('Мой супер-продукт','legacy','active')",
  ).run());
  const res = await startAndWait(startApi());
  assert.equal(res.statusCode, 500);
  assert.equal(projectRow(2).name, 'Мой супер-продукт (2)',
    'the new start dedupes against pre-existing rows instead of migrating them');
});

test.after(() => { rmSync(base, { recursive: true, force: true }); });
