// Projects root resolution (tracker-view/shared.mjs) + the napkin-start gate.
//
// DEV_ROOT used to be a hardcoded 'D:/Development' (monolith copy). It is now
// resolvable with the precedence: explicit config (initShared({ devRoot })) →
// env SAGA_DEV_ROOT → legacy default. These tests pin the resolver, the
// DEV_ROOT_UNAVAILABLE start gate in /api/factory/start, and the dev_root /
// dev_root_source fields served by /api/factory/status.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import {
  initShared,
  resolveDevRoot,
  resolveDevRootInfo,
  devRootUnavailableError,
} from '../../tracker-view/shared.mjs';
import { createAdminEndpointsApi } from '../../tracker-view/admin-endpoints.mjs';
import { createLifecycleEndpointsApi } from '../../tracker-view/lifecycle-endpoints.mjs';

function waitFor(predicate, timeoutMs = 2000) {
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
    headers: null,
    body: null,
    writeHead(code, headers) { this.statusCode = code; this.headers = headers; },
    end(payload) { this.body = payload ? JSON.parse(payload) : null; },
  };
}

// Minimal better-sqlite3 stand-in: /api/factory/status only calls prepare(..).get(..).
class FakeDatabase {
  prepare() { return { get: () => null, run: () => ({ changes: 0 }) }; }
  close() {}
}

function makeTempDir(label) {
  return mkdtempSync(path.join(os.tmpdir(), `dev-root-${label}-`));
}

test('dev root falls back to the legacy default when nothing is configured', () => {
  assert.deepEqual(resolveDevRootInfo({}), { root: 'D:/Development', source: 'default' });
  assert.equal(resolveDevRoot({}), 'D:/Development');
  // Blank/whitespace env values behave as "not configured".
  assert.deepEqual(resolveDevRootInfo({ SAGA_DEV_ROOT: '   ' }), { root: 'D:/Development', source: 'default' });
});

test('SAGA_DEV_ROOT env var overrides the default (trimmed)', () => {
  assert.deepEqual(resolveDevRootInfo({ SAGA_DEV_ROOT: 'X:/projects' }), { root: 'X:/projects', source: 'env' });
  assert.deepEqual(resolveDevRootInfo({ SAGA_DEV_ROOT: '  X:/projects  ' }), { root: 'X:/projects', source: 'env' });
});

test('explicit config (initShared devRoot) wins over the env var', () => {
  initShared({ dbPath: 'unused.db', Database: FakeDatabase, workerLogRoots: [], devRoot: 'C:/cfg-root' });
  try {
    assert.deepEqual(
      resolveDevRootInfo({ SAGA_DEV_ROOT: 'X:/projects' }),
      { root: 'C:/cfg-root', source: 'config' },
    );
  } finally {
    // Reset module state so later tests see env/default behaviour again.
    initShared({ dbPath: 'unused.db', Database: FakeDatabase, workerLogRoots: [] });
  }
  assert.deepEqual(resolveDevRootInfo({ SAGA_DEV_ROOT: 'X:/projects' }), { root: 'X:/projects', source: 'env' });
});

test('napkin start is refused when the resolved root is not an existing directory', async () => {
  const base = makeTempDir('gate');
  try {
    // Unit level: missing path and file-instead-of-directory are both unavailable.
    const missing = path.join(base, 'does-not-exist');
    const asFile = path.join(base, 'plain-file');
    writeFileSync(asFile, 'not a dir', 'utf8');
    for (const root of [missing, asFile]) {
      const error = devRootUnavailableError({ SAGA_DEV_ROOT: root });
      assert.ok(error, `expected refusal for ${root}`);
      assert.equal(error.code, 'DEV_ROOT_UNAVAILABLE');
      assert.match(error.message, new RegExp(root.replace(/[\\/]/g, '.')));
      assert.match(error.message, /SAGA_DEV_ROOT/);
    }
    // Existing directory → the gate passes.
    const realDir = path.join(base, 'real-dir');
    mkdirSync(realDir);
    assert.equal(devRootUnavailableError({ SAGA_DEV_ROOT: realDir }), null);

    // Endpoint level: POST /api/factory/start with an idea_url must fail with
    // DEV_ROOT_UNAVAILABLE BEFORE capturing the idea source (no side effects).
    const priorEnv = process.env.SAGA_DEV_ROOT;
    process.env.SAGA_DEV_ROOT = missing;
    try {
      let ideaCaptured = false;
      const api = createAdminEndpointsApi({
        runtimeConfig: { orchestrationMode: 'direct' },
        dbPath: path.join(base, 'saga.db'),
        page: title => title,
        sagaApplication: {},
        captureIdeaSource: async () => { ideaCaptured = true; throw new Error('must not be called'); },
        workerModel: 'test-model',
      });
      const res = jsonResponse();
      api.handleFactoryStart(jsonRequest({ idea_url: 'https://example.com/product-idea' }), res);
      await waitFor(() => res.body !== null);
      assert.equal(res.statusCode, 400);
      assert.equal(res.body.ok, false);
      assert.equal(res.body.code, 'DEV_ROOT_UNAVAILABLE');
      assert.match(res.body.error, new RegExp(missing.replace(/[\\/]/g, '.')));
      assert.equal(ideaCaptured, false);
    } finally {
      if (priorEnv === undefined) delete process.env.SAGA_DEV_ROOT;
      else process.env.SAGA_DEV_ROOT = priorEnv;
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('GET /api/factory/status exposes dev_root + dev_root_source', () => {
  const priorEnv = process.env.SAGA_DEV_ROOT;
  try {
    initShared({ dbPath: 'unused.db', Database: FakeDatabase, workerLogRoots: [] });
    const api = createLifecycleEndpointsApi({
      sagaApplication: {
        getEngineStatus: () => ({ epicId: 7, running: false, pid: null, concurrency: 1, startedAt: null, alive: false }),
      },
      repositoryHandlers: {},
      workerLogRoots: [],
      isProcessAlive: () => false,
    });
    const url = new URL('http://localhost/api/factory/status?epic_id=7');

    // Default source when the env var is unset.
    delete process.env.SAGA_DEV_ROOT;
    const resDefault = jsonResponse();
    api.handleEngineStatus({}, resDefault, url);
    assert.equal(resDefault.body.ok, true);
    assert.equal(resDefault.body.dev_root, 'D:/Development');
    assert.equal(resDefault.body.dev_root_source, 'default');

    // Env-configured source.
    const configured = makeTempDir('status');
    process.env.SAGA_DEV_ROOT = configured;
    const resEnv = jsonResponse();
    api.handleEngineStatus({}, resEnv, url);
    assert.equal(resEnv.body.dev_root, configured);
    assert.equal(resEnv.body.dev_root_source, 'env');
    rmSync(configured, { recursive: true, force: true });
  } finally {
    if (priorEnv === undefined) delete process.env.SAGA_DEV_ROOT;
    else process.env.SAGA_DEV_ROOT = priorEnv;
  }
});
