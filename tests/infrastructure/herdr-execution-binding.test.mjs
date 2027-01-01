// tests/infrastructure/herdr-execution-binding.test.mjs
//
// Herdr worker provider — execution identity without environment plumbing,
// plus the supervision parity of a Herdr-fenced execution and the provider
// ratchets (claude path untouched, herdr path never spawns claude).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { closeDb, getDb } from '../../dist/db.js';
import { handlers as projects } from '../../dist/tools/projects.js';
import { handlers as epics } from '../../dist/tools/epics.js';
import { handlers as tasks } from '../../dist/tools/tasks.js';
import { handlers as dispatcher, setWorkerRouteResolver } from '../../dist/tools/dispatcher.js';
import { DEFAULT_ROUTE, withWorkerProviderExecutor } from '../../dist/application/routing/worker-execution-route.js';
import { resolveWorkerProvider, resolveHerdrWorkerSettings, WORKER_PROVIDER_ENV } from '../../dist/runtime/worker-provider.js';
import {
  bindHerdrTerminal,
  hasAcceptedWorkerDoneReceipt,
  reconcileWorkerExecutions,
  closeRuntimeDbCache,
} from '../../dist/worker-executions.js';
import {
  parseWindowsProcessTable,
  resolveHerdrExecutionBinding,
} from '../../dist/shared/authority/herdr-execution-binding.js';
import { authorizeSagaToolCall } from '../../dist/shared/authority/authorize-tool-call.js';
import { readExecutionContextStrict } from '../../dist/shared/authority/authorize-tool-call.js';

const temp = mkdtempSync(path.join(os.tmpdir(), 'saga-herdr-bind-'));
process.env.DB_PATH = path.join(temp, 'bind.db');
const dbPath = process.env.DB_PATH;

test.after(() => {
  closeRuntimeDbCache();
  closeDb();
  rmSync(temp, { recursive: true, force: true });
  setWorkerRouteResolver(null);
});

let setupCounter = 0;
function setupProject() {
  setupCounter += 1;
  const p = projects.project_create({ name: `herdr-bind-${process.pid}-${setupCounter}` });
  const e = epics.epic_create({ project_id: p.id, name: 'herdr epic' });
  return { projectId: p.id, epicId: e.id };
}

/** Claim one card under the herdr provider so the frozen context says herdr-agent. */
function claimHerdrExecution() {
  const { projectId, epicId } = setupProject();
  const db = getDb();
  const runId = 1000 + setupCounter;
  db.prepare(
    `INSERT INTO factory_process_runs
      (id,project_id,epic_id,module_name,module_version,module_ref_key,idempotency_key,
       executor_kind,input_schema,input_snapshot,input_hash,status)
     VALUES (?,?,?,'test-module','1.0.0','test-module@1.0.0',?,
             'generic-flow','test.input.v1','{}',?,'running')`,
  ).run(runId, projectId, epicId, `test-process:${runId}`, 'a'.repeat(64));
  const task = tasks.task_create({ epic_id: epicId, title: 'herdr card' });
  db.prepare(`UPDATE tasks SET metadata=json_set(COALESCE(metadata,'{}'),'$.process_run_id',?) WHERE id=?`).run(runId, task.id);
  setWorkerRouteResolver(() => withWorkerProviderExecutor({ ...DEFAULT_ROUTE }, 'herdr'));
  const workerId = `herdr-worker-${setupCounter}`;
  let claimed;
  try {
    claimed = dispatcher.worker_next({
      worker_id: workerId,
      project_id: projectId,
      machine_id: os.hostname(),
      execution_id: `worker-execution-herdr-${task.id}`,
      run_id: 'herdr-run',
      task_ids: [task.id],
    });
  } finally {
    setWorkerRouteResolver(null);
  }
  assert.ok(claimed.task, `worker_next must claim the card: ${JSON.stringify(claimed).slice(0, 300)}`);
  return { projectId, taskId: task.id, executionId: `worker-execution-herdr-${task.id}`, workerId };
}

const fakeTable = [
  { pid: 100, parentPid: 1, birthToken: 'B100' },   // herdr-core
  { pid: 200, parentPid: 100, birthToken: 'B200' }, // Herdr terminal main process (sh -c <template>)
  { pid: 300, parentPid: 200, birthToken: 'B300' }, // vibe.exe
  { pid: 400, parentPid: 300, birthToken: 'B400' }, // vibe-rs
  { pid: 500, parentPid: 400, birthToken: 'B500' }, // saga MCP server (this process)
];

test('provider switch: default claude, explicit herdr, invalid fails closed', () => {
  assert.equal(resolveWorkerProvider({}), 'claude');
  assert.equal(resolveWorkerProvider({ [WORKER_PROVIDER_ENV]: '  ' }), 'claude');
  assert.equal(resolveWorkerProvider({ [WORKER_PROVIDER_ENV]: 'herdr' }), 'herdr');
  assert.equal(resolveWorkerProvider({ [WORKER_PROVIDER_ENV]: 'Claude' }), 'claude');
  assert.throws(
    () => resolveWorkerProvider({ [WORKER_PROVIDER_ENV]: 'codex' }),
    error => error.code === 'WORKER_PROVIDER_INVALID' && /expected 'claude' or 'herdr'/.test(error.message),
  );
  const settings = resolveHerdrWorkerSettings({});
  assert.equal(settings.workerTemplate, 'saga-worker-nano', 'owner-selected default: Mistral 5 Nano via Vibe, saga worker contract');
  assert.equal(settings.hcPath, process.platform === 'win32' ? 'hc.exe' : 'hc');
  assert.deepEqual(settings.runFlags, []);
  const custom = resolveHerdrWorkerSettings({
    SAGA_HERDR_WORKER_TEMPLATE: 'glm-regular-worker',
    SAGA_HERDR_HC_PATH: 'C:/tools/hc.exe',
    SAGA_HERDR_RUN_FLAGS: ' --no-parent   --no-notify ',
    SAGA_HERDR_WORKER_POLL_MS: '250',
    SAGA_HERDR_WORKER_KEEP_TERMINALS: '1',
  });
  assert.equal(custom.workerTemplate, 'glm-regular-worker');
  assert.equal(custom.hcPath, 'C:/tools/hc.exe');
  assert.deepEqual(custom.runFlags, ['--no-parent', '--no-notify']);
  assert.equal(custom.pollMs, 250);
  assert.equal(custom.keepTerminals, true);
  assert.equal(resolveHerdrWorkerSettings({ SAGA_HERDR_WORKER_POLL_MS: 'nope' }).pollMs, 3000, 'invalid → default');
});

test('the provider owns only the executor dimension of the route', () => {
  const route = { ...DEFAULT_ROUTE, provider: { id: 'zai' }, model: { id: 'glm-5.4' }, inference: { effort: 'high' } };
  assert.equal(withWorkerProviderExecutor(route, 'claude'), route, 'claude: the same route object, untouched');
  const herdr = withWorkerProviderExecutor(route, 'herdr');
  assert.deepEqual(herdr.executor, { kind: 'herdr-agent' });
  assert.equal(herdr.provider, route.provider);
  assert.equal(herdr.model, route.model);
  assert.equal(herdr.inference, route.inference);
  assert.equal(herdr.policyRef, route.policyRef);
});

test('a herdr-agent frozen context is a first-class managed execution for the authority gateway', () => {
  const { executionId } = claimHerdrExecution();
  const db = getDb();
  const strict = readExecutionContextStrict(db, executionId);
  assert.equal(strict.ok, true, strict.ok ? '' : strict.reason);
  assert.equal(strict.snapshot.executor_kind, 'herdr-agent');
  // Managed provenance resolution accepts the row exactly like a claude-cli one.
  const decision = authorizeSagaToolCall({ toolName: 'task_get', db, executionId, managedExecution: '1' });
  assert.equal(decision.allow, false);
  assert.equal(decision.code, 'AUTHORITY_CONTEXT_INVALID');
  assert.match(decision.details.reason, /missing authority/);
  const stored = JSON.parse(db.prepare('SELECT metadata FROM worker_executions WHERE execution_id=?').get(executionId).metadata);
  assert.equal(stored.execution_context.executor_kind, 'herdr-agent');
});

test('ancestry binding resolves the Herdr execution whose terminal process is an ancestor, with birth token', () => {
  const { taskId, executionId, workerId } = claimHerdrExecution();
  const db = getDb();
  // Fence the execution like the runner does: terminal pid 200 + its OS birth token.
  bindHerdrTerminal(dbPath, executionId, {
    name: 'saga-w-test', address: 't9q', template: 'nano-hard-worker', pid: 200, bound_at: new Date().toISOString(),
  });
  db.prepare(
    `UPDATE worker_executions SET state='running', pid=200, process_birth_token='B200', started_at=datetime('now') WHERE execution_id=?`,
  ).run(executionId);
  const stored = JSON.parse(db.prepare('SELECT metadata FROM worker_executions WHERE execution_id=?').get(executionId).metadata);
  assert.equal(stored.herdr_terminal.name, 'saga-w-test');
  assert.equal(stored.herdr_terminal.pid, 200);

  let probes = 0;
  const bound = resolveHerdrExecutionBinding(db, { pid: 500, readProcessTable: () => { probes += 1; return fakeTable; } });
  assert.deepEqual(bound, { executionId, taskId, workerId });
  assert.equal(probes, 1);

  // PID reuse (same pid, different birth token) never binds.
  assert.equal(resolveHerdrExecutionBinding(db, {
    pid: 500, readProcessTable: () => fakeTable.map(e => (e.pid === 200 ? { ...e, birthToken: 'OTHER' } : e)),
  }), null);
  // A process outside the terminal tree never binds.
  assert.equal(resolveHerdrExecutionBinding(db, {
    pid: 777, readProcessTable: () => [...fakeTable, { pid: 777, parentPid: 1, birthToken: 'B777' }],
  }), null);
  // Table unreadable → no binding (fail closed).
  assert.equal(resolveHerdrExecutionBinding(db, { pid: 500, readProcessTable: () => null }), null);

  // bindHerdrTerminal fails closed on an inactive execution.
  db.prepare(`UPDATE worker_executions SET state='exited' WHERE execution_id=?`).run(executionId);
  assert.throws(
    () => bindHerdrTerminal(dbPath, executionId, { name: 'x', address: null, template: null, pid: 1, bound_at: 'now' }),
    /HERDR_TERMINAL_BIND_FAILED/,
  );
});

test('no active herdr execution → no OS probe at all (owner sessions pay nothing)', () => {
  const db = getDb();
  // The previous test terminalized its execution; make sure none is active.
  db.prepare(`UPDATE worker_executions SET state='exited' WHERE json_extract(metadata,'$.execution_context.executor_kind')='herdr-agent'`).run();
  let probes = 0;
  assert.equal(resolveHerdrExecutionBinding(db, { pid: process.pid, readProcessTable: () => { probes += 1; return fakeTable; } }), null);
  assert.equal(probes, 0);
});

test('hasAcceptedWorkerDoneReceipt reads the exact durable completion evidence', () => {
  const db = getDb();
  const row = db.prepare(`SELECT execution_id, task_id FROM worker_executions WHERE execution_id LIKE 'worker-execution-herdr-%' ORDER BY reserved_at DESC LIMIT 1`).get();
  assert.equal(hasAcceptedWorkerDoneReceipt(dbPath, row.execution_id), false);
  db.prepare(
    `INSERT INTO command_receipts
       (command_id,command_kind,actor_kind,actor_id,task_id,execution_id,payload_hash,accepted,result_json,reply_json)
     VALUES ('cmd-herdr-done','worker_done','managed_execution',NULL,?,?,'h',1,'{}','{"completed_new_status":"done"}')`,
  ).run(row.task_id, row.execution_id);
  assert.equal(hasAcceptedWorkerDoneReceipt(dbPath, row.execution_id), true);
});

test('supervision parity: a Herdr-fenced execution is kept while its terminal process lives and reaped when it is dead', () => {
  const db = getDb();
  const { projectId, taskId, executionId } = claimHerdrExecution();
  db.prepare(
    `UPDATE worker_executions SET state='running', pid=200, process_birth_token='B200',
            heartbeat_at=datetime('now'), lease_expires_at=datetime('now','+5 minutes'), started_at=datetime('now')
      WHERE execution_id=?`,
  ).run(executionId);
  const hostname = os.hostname();
  db.prepare('UPDATE worker_executions SET machine_id=? WHERE execution_id=?').run(hostname, executionId);
  const live = { isAlive: pid => pid === 200, readBirthToken: pid => (pid === 200 ? 'B200' : null), killVerified: () => true };
  const kept = reconcileWorkerExecutions(db, projectId, undefined, Date.now(), { processProbe: live, hostname, clock: { now: () => new Date() } });
  const mine = kept.find(r => r.executionId === executionId);
  assert.equal(mine.action, 'kept', 'live terminal process + fresh lease → kept (same as a claude child)');

  // The terminal died (agent crashed, owner closed it) and nobody observed it.
  const dead = { isAlive: () => false, readBirthToken: () => null, killVerified: () => false };
  const reaped = reconcileWorkerExecutions(db, projectId, undefined, Date.now(), { processProbe: dead, hostname, clock: { now: () => new Date() } });
  const reapedMine = reaped.find(r => r.executionId === executionId);
  assert.equal(reapedMine.action, 'lost');
  assert.equal(reapedMine.lostViaDeadPid, true);
  assert.equal(db.prepare('SELECT state FROM worker_executions WHERE execution_id=?').get(executionId).state, 'lost');
  assert.equal(db.prepare('SELECT current_execution_id FROM tasks WHERE id=?').get(taskId).current_execution_id, null);
});

test('windows process table parser accepts the single-row object and the array forms', () => {
  assert.deepEqual(parseWindowsProcessTable('{"ProcessId":1,"ParentProcessId":0,"Birth":"2026-12-31T13:04:51.1Z"}'),
    [{ pid: 1, parentPid: 0, birthToken: '2026-12-31T13:04:51.1Z' }]);
  assert.deepEqual(parseWindowsProcessTable('[{"ProcessId":10,"ParentProcessId":1,"Birth":"a"},{"ProcessId":11,"ParentProcessId":10,"Birth":null}]'),
    [{ pid: 10, parentPid: 1, birthToken: 'a' }, { pid: 11, parentPid: 10, birthToken: null }]);
  assert.deepEqual(parseWindowsProcessTable(''), []);
  assert.equal(parseWindowsProcessTable('not json'), null);
});

test('provider ratchets: the MCP gateway binds before authorizing, the herdr path never spawns claude, the claude path is untouched', () => {
  const root = new URL('../../', import.meta.url);
  const read = rel => readFileSync(new URL(rel, root), 'utf8');
  const index = read('src/index.ts');
  assert.match(index, /ensureHerdrExecutionBinding\(\);\s*\n\s*const visibleNames = visibleSagaToolNames/);
  assert.match(index, /ensureHerdrExecutionBinding\(\);\s*\n\s*const decision = authorizeSagaToolCall/);

  for (const file of [
    'src/infrastructure/workers/herdr-worker-runner.ts',
    'src/infrastructure/workers/herdr-worker-executor-factory.ts',
    'src/infrastructure/workers/herdr-cli.ts',
  ]) {
    const src = read(file);
    assert.doesNotMatch(src, /import\s*\{[^}]*\bspawn\b[^}]*\}\s*from\s*'node:child_process'/, `${file} never spawns a worker process itself (hc run does)`);
    assert.doesNotMatch(src, /claudePath|realClaudePath|createClaudeBoardRunner/, `${file} has no claude spawn dependency`);
  }
  const composition = read('src/app/composition-root.ts');
  assert.match(composition, /resolveWorkerProvider\(env\)/);
  assert.match(composition, /withWorkerProviderExecutor\(routeResolver\.resolve\(key\), workerProvider\)/);
  assert.match(composition, /createHerdrWorkerExecutorFactory\(/);
  // The claude provider keeps its default runner construction verbatim.
  const factory = read('src/infrastructure/workers/claude-worker-executor-factory.ts');
  assert.match(factory, /options\.createRunner\s*\?\s*options\.createRunner\(runnerOptions\)\s*:\s*createClaudeBoardRunner\(runnerOptions\)/);
  assert.match(factory, /options\.executorKind \?\? 'claude-cli'/);
  // The claude runner module only gained an export of its prompt builder.
  const runner = read('tracker-view/claude-runner.mjs');
  assert.match(runner, /export function buildPrompt\(/);
});
