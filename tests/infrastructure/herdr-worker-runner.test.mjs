// tests/infrastructure/herdr-worker-runner.test.mjs
//
// Herdr worker provider — process host acceptance.
//
// The Herdr runner is the ONE alternative to spawning a claude child process
// (SAGA_WORKER_PROVIDER=herdr). These tests pin the contract the factory
// relies on: the physical launch is `hc run` (never a child-process spawn),
// the worker receives the SAME full contract as its first message and original, the execution is
// fenced with the Herdr terminal's real pid + birth token, completion is
// classified from the durable worker_done receipt (never from the agent), and
// every failure lands in the existing spawn_failed / lost policy unchanged.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HerdrBoardRunner, buildHerdrToolInstructions } from '../../dist/infrastructure/workers/herdr-worker-runner.js';
import { herdrWorkerTerminalName } from '../../dist/infrastructure/workers/herdr-cli.js';
import {
  ClaudeBoardWorkerExecutor,
} from '../../dist/infrastructure/workers/claude-board-worker-executor.js';
import { resolveHerdrWorkerSettings } from '../../dist/runtime/worker-provider.js';

function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('timed out'));
      setTimeout(poll, 5);
    };
    poll();
  });
}

const PID = 4242;
const BIRTH = `birth-${PID}`;

function term(overrides = {}) {
  return {
    address: 't9q',
    name: 'saga-w-test',
    state: 'live',
    status: { app: 'vibe', state: 'working', msg: 'x' },
    turn: 1,
    pid: PID,
    exitCode: null,
    exitReason: null,
    firstMessage: { sent: true, started: true },
    ...overrides,
  };
}

/** Scripted hc: `get` walks the script (last entry repeats). */
function makeFakeHerdr(script, options = {}) {
  const calls = [];
  let gets = 0;
  return {
    calls,
    run(command) {
      calls.push(['run', command]);
      if (options.runError) throw new Error(options.runError);
      return { address: 't9q' };
    },
    get(name) {
      calls.push(['get', name]);
      const entry = script[Math.min(gets, script.length - 1)];
      gets += 1;
      return typeof entry === 'function' ? entry() : entry;
    },
    keys(name, key) { calls.push(['keys', name, key]); },
    send(name, text) { calls.push(['send', name, text]); },
    kill(name) { calls.push(['kill', name]); return true; },
    remove(name) { calls.push(['rm', name]); return true; },
    read(name, lines) { calls.push(['read', name, lines]); return `transcript:${name}`; },
  };
}

function makeHarness({
  script = [term()],
  runError = null,
  acceptedWorkerDone = () => false,
  taskState = () => ({ id: 101, status: 'in_progress', assigned_to: 'worker-101' }),
  executorKind = 'herdr-agent',
  settings = {},
  bindError = null,
  contractWriteFailure = false,
} = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'herdr-runner-'));
  if (contractWriteFailure) writeFileSync(path.join(root, 'blocked'), 'blocked');
  const skills = path.join(root, 'package', 'skills');
  const skillFiles = {
    protocol: path.join(skills, 'protocol', 'SKILL.md'),
    author: path.join(skills, 'author', 'SKILL.md'),
  };
  for (const file of Object.values(skillFiles)) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `instructions:${path.basename(path.dirname(file))}`, 'utf8');
  }
  const task = {
    id: 101, title: 'Build target', status: 'in_progress', tags: '[]', description: 'test',
    task_kind: 'factory.author', workflow_stage: 'development', execution_mode: 'git_change',
  };
  const profile = { protocolSkill: 'protocol', semanticSkill: 'author', reviewSkill: null };
  const herdr = makeFakeHerdr(script, { runError });
  const store = [];
  const recoveries = [];
  const runner = new HerdrBoardRunner({
    dbPath: path.join(root, 'saga.db'), sagaEntry: path.join(root, 'index.js'),
    sagaSkillRoot: path.join(root, 'unused'), logRoot: path.join(root, 'logs'), contractRoot: path.join(root, contractWriteFailure ? 'blocked' : 'contracts'),
    heartbeatLog: path.join(root, 'heartbeat.log'),
    getProject: id => ({ id, name: 'target-project', tags: '[]' }),
    resolveWorkspace: () => root, getTask: () => task,
    getTaskState: (taskId, executionId) => ({ ...taskState(taskId, executionId), id: taskId }),
    recoverAssignment: event => { recoveries.push(event); return true; },
    resolveProfile: () => ({ profile }),
    resolveLaunchSpec: () => ({
      installationId: 77, role: profile, allowedToolIds: ['Read', 'Edit'],
      strictResources: true,
      resolveSkill: name => ({ protocol: skillFiles.protocol, author: skillFiles.author })[name] ?? null,
    }),
    herdr,
    settings: resolveHerdrWorkerSettings({
      SAGA_HERDR_WORKER_POLL_MS: '15',
      SAGA_HERDR_WORKER_SETTLE_MS: '45',
      SAGA_HERDR_WORKER_NUDGE_AFTER_MS: '5',
      SAGA_HERDR_WORKER_BLOCKED_MS: '60',
      ...settings,
    }),
    executionStore: {
      markExited: (...args) => store.push(['exited', ...args]),
      markProgress: (...args) => store.push(['progress', ...args]),
      markRunning: (...args) => store.push(['running', ...args]),
      readBirthToken: pid => (pid === PID ? BIRTH : null),
      bindTerminal: (...args) => { if (bindError) throw new Error(bindError); store.push(['bind', ...args]); },
      hasAcceptedWorkerDone: (_dbPath, executionId) => acceptedWorkerDone(executionId),
    },
  });
  const assignment = {
    taskId: task.id, epicId: 1, projectId: 7, status: 'in_progress', skill: 'author',
    workerExecutionId: 'worker-execution-0123456789abcdef', fenceToken: 'fence-101', runId: 'run-101',
    workerId: 'worker-101', machineId: 'test-host',
    repository: { name: 'product', local_path: root },
    executionContext: {
      policy_version: 'factory.execution.v2', executor_kind: executorKind,
      authority: { enforcement: 'runtime', allowed_saga_tools: ['task_get', 'worker_done'] },
      model_route: { provider: 'zai', model: null, effort: 'high' }, captured_at: new Date().toISOString(),
    },
  };
  const cleanup = () => { runner.dispose(); rmSync(root, { recursive: true, force: true }); };
  return { root, runner, herdr, store, recoveries, assignment, task, cleanup };
}

test('launch is ONE hc run with the frozen identity, a prompt-file contract and the terminal pid as the OS fence', async () => {
  const h = makeHarness({
    script: [term(), term({ status: { app: 'vibe', state: 'done' }, turn: 2 }), term({ status: { app: 'vibe', state: 'done' }, turn: 2 })],
    taskState: () => ({ status: 'review', assigned_to: null }),
  });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'completed');
    const runs = h.herdr.calls.filter(([kind]) => kind === 'run');
    assert.equal(runs.length, 1, 'exactly one hc run');
    const [, command] = runs[0];
    assert.equal(command.template, 'glm-regular-worker', 'spawn fallback template 5 Nano via Vibe with the saga worker contract');
    assert.equal(command.name, herdrWorkerTerminalName('worker-execution-0123456789abcdef'));
    assert.match(command.name, /^saga-w-[a-z0-9]{6,16}$/);
    assert.equal(command.cwd, h.root, 'agent starts inside the repository checkout / desk');
    assert.match(command.task, /Never call worker_next/);
    assert.match(command.task, /execution_id="worker-execution-0123456789abcdef"/);
    assert.match(command.task, /task_id=101/);
    assert.match(command.task, /worker_id=worker-101/);
    assert.match(command.task, /product_submit/);
    assert.match(command.task, /\n/, 'the entire multiline contract is the initial message');

    // Prompt contract: the SAME buildPrompt text the claude worker gets on stdin.
    const promptPath = JSON.parse(command.task.match(/^Original UTF-8 contract: (.+)$/m)[1]);
    assert.ok(existsSync(promptPath), 'prompt file written before hc run');
    const prompt = readFileSync(promptPath, 'utf8');
    assert.equal(command.task, prompt, 'initial message and original are byte-identical');
    assert.match(prompt, /You are a single-use Saga CLI worker/);
    assert.match(prompt, /task_id=101/);
    assert.match(prompt, /execution_id=worker-execution-0123456789abcdef/);
    assert.match(prompt, /Never call worker_next/);
    assert.match(prompt, /actual mcp__saga__worker_done tool/);
    assert.match(prompt, /instructions:protocol/);
    assert.match(prompt, /launch_spec_installation=77/);

    // Fence: terminal pid + OS birth token, bound BEFORE running.
    // store entries: ['bind', dbPath, executionId, binding] / ['running', dbPath, executionId, pid, token, log, startedAt]
    const bind = h.store.find(([kind]) => kind === 'bind');
    assert.ok(bind, 'terminal bound on the execution row');
    assert.equal(bind[2], h.assignment.workerExecutionId);
    assert.equal(bind[3].name, command.name);
    assert.equal(bind[3].address, 't9q');
    assert.equal(bind[3].pid, PID);
    assert.equal(bind[3].template, 'glm-regular-worker');
    const running = h.store.find(([kind]) => kind === 'running');
    assert.ok(running, 'execution marked running');
    assert.equal(running[2], h.assignment.workerExecutionId);
    assert.equal(running[3], PID);
    assert.equal(running[4], BIRTH);
    assert.ok(h.store.indexOf(bind) < h.store.indexOf(running), 'bind precedes markRunning');

    // The typed task mentions how Vibe/Pi reach the saga MCP tools.
    assert.match(command.task, /mcp_saga/);
    assert.match(command.task, /run_typescript/);
    assert.match(command.task, /mcp__saga__worker_done/);
  } finally { h.cleanup(); }
});

test('agent turn ending after an accepted worker_done completes the run: exited, terminal cleaned up, no recovery', async () => {
  const h = makeHarness({
    script: [term(), term({ status: { app: 'vibe', state: 'done' }, turn: 2 }), term({ status: { app: 'vibe', state: 'done' }, turn: 2 })],
    acceptedWorkerDone: () => true,
    taskState: () => ({ status: 'review', assigned_to: null, worker_done_accepted: true }),
  });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'completed');
    const status = h.runner.status(7);
    assert.equal(status.completed, 1);
    assert.equal(status.failed, 0);
    assert.deepEqual(h.recoveries, []);
    const exited = h.store.find(([kind]) => kind === 'exited');
    assert.deepEqual(exited.slice(2), [h.assignment.workerExecutionId, null, 'exited']);
    assert.equal(h.herdr.calls.some(([kind]) => kind === 'read'), false, 'TUI echoes are excluded from metadata logs');
    assert.ok(h.herdr.calls.some(([kind]) => kind === 'kill'), 'idle terminal ended after clean completion');
    assert.ok(h.herdr.calls.some(([kind]) => kind === 'rm'));
    assert.equal(status.active.length, 0);
  } finally { h.cleanup(); }
});

test('terminal exit without worker_done is lost (crash repair), terminal kept for inspection', async () => {
  const h = makeHarness({
    script: [term(), term({ state: 'finished', exitCode: 1, exitReason: 'exited', status: null })],
  });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'failed');
    assert.equal(h.runner.status(7).failed, 1);
    assert.equal(h.recoveries.length, 1);
    assert.equal(h.recoveries[0].spawnFailure, false, 'started-then-ended → lost, never spawn_failed');
    assert.equal(h.recoveries[0].executionId, h.assignment.workerExecutionId);
    assert.match(h.recoveries[0].reason, /terminal finished/);
    assert.equal(h.store.find(([kind]) => kind === 'exited')[4], 'exited');
    assert.equal(h.herdr.calls.some(([kind]) => kind === 'rm'), false, 'failure terminal is kept');
  } finally { h.cleanup(); }
});

test('hc run failure is a spawn failure: spawn_failed + human pause policy, execution never marked running', async () => {
  const h = makeHarness({ runError: 'HERDR_CLI_FAILED: hc.exe exited with code 1: name already in use' });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'failed');
    assert.equal(h.recoveries.length, 1);
    assert.equal(h.recoveries[0].spawnFailure, true);
    assert.match(h.recoveries[0].reason, /HERDR_RUN_FAILED: .*name already in use/);
    assert.equal(h.store.some(([kind]) => kind === 'running'), false);
    assert.equal(h.store.some(([kind]) => kind === 'bind'), false);
  } finally { h.cleanup(); }
});

test('a terminal that dies before it can be fenced is a spawn failure with redacted metadata', async () => {
  const h = makeHarness({
    script: [term({ state: 'finished', pid: null, exitCode: 1, status: null })],
  });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'failed');
    assert.equal(h.recoveries.length, 1);
    assert.equal(h.recoveries[0].spawnFailure, true);
    assert.match(h.recoveries[0].reason, /HERDR_WORKER_EXITED_BEFORE_FENCE/);
    assert.match(h.recoveries[0].reason, /transcript omitted/);
    assert.equal(h.store.some(([kind]) => kind === 'running'), false);
  } finally { h.cleanup(); }
});

test('a pid that hc reports a beat late is still fenced (bounded probe retry), never condemned', async () => {
  let gets = 0;
  let fenced = false;
  const h = makeHarness({
    // First two observations carry no pid yet, the third does; once fenced,
    // the agent reports its turn ended.
    script: [
      () => {
        gets += 1;
        if (gets < 3) return term({ pid: null });
        if (!fenced) { fenced = true; return term(); }
        return term({ status: { app: 'vibe', state: 'done' }, turn: 2 });
      },
    ],
    acceptedWorkerDone: () => true,
    taskState: () => ({ status: 'review', assigned_to: null, worker_done_accepted: true }),
  });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'completed');
    assert.ok(gets >= 3, `two pid-less probes, then the pid (gets=${gets})`);
    assert.equal(h.store.find(([kind]) => kind === 'running')[3], PID);
    assert.equal(h.herdr.calls.some(([kind]) => kind === 'kill' && h.recoveries.length > 0), false);
  } finally { h.cleanup(); }
});

test('an unobservable terminal right after hc run is a spawn failure (never an unfenced worker)', async () => {
  const h = makeHarness({ script: [null] });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'failed');
    assert.equal(h.recoveries[0].spawnFailure, true);
    assert.match(h.recoveries[0].reason, /HERDR_WORKER_UNFENCEABLE/);
    assert.equal(h.store.some(([kind]) => kind === 'running'), false);
    assert.ok(h.herdr.calls.some(([kind]) => kind === 'kill'), 'the terminal is ended best-effort');
  } finally { h.cleanup(); }
});

test('a fence that cannot be written ends the live terminal and spawn-fails with evidence', async () => {
  const h = makeHarness({ script: [term()], bindError: 'SQLITE_BUSY: database is locked' });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'failed');
    assert.equal(h.recoveries[0].spawnFailure, true);
    assert.match(h.recoveries[0].reason, /HERDR_WORKER_FENCE_FAILED: terminal saga-w-[a-z0-9]+ \(t9q\) pid=4242: SQLITE_BUSY/);
    assert.equal(h.store.some(([kind]) => kind === 'running'), false);
    assert.ok(h.herdr.calls.some(([kind]) => kind === 'kill'), 'live but unfenceable terminal is ended');
  } finally { h.cleanup(); }
});

test('an agent that reports no status is finalized only after an accepted worker_done has settled', async () => {
  let accepted = false;
  const h = makeHarness({
    script: [term({ status: null }), term({ status: null })],
    acceptedWorkerDone: () => accepted,
    taskState: () => ({ status: 'review', assigned_to: null, worker_done_accepted: true }),
  });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(h.runner.status(7).status, 'running', 'no durable completion → keeps observing');
    assert.deepEqual(h.recoveries, []);
    accepted = true;
    await waitFor(() => h.runner.status(7)?.status === 'completed');
    assert.deepEqual(h.recoveries, []);
    assert.equal(h.runner.status(7).completed, 1);
  } finally { h.cleanup(); }
});

test('a permission-blocked agent is reported and recovered after the bounded wait, never left waiting on a human', async () => {
  const h = makeHarness({
    script: [term(), term({ status: { app: 'vibe', state: 'blocked', kind: 'permission', msg: 'Running command' } })],
  });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'failed');
    assert.equal(h.recoveries.length, 1);
    assert.equal(h.recoveries[0].spawnFailure, false);
    assert.match(h.recoveries[0].reason, /blocked on permission prompt/);
    assert.match(h.recoveries[0].reason, /unattended/);
    const heartbeat = readFileSync(path.join(h.root, 'heartbeat.log'), 'utf8');
    assert.match(heartbeat, /BLOCKED/);
    assert.match(heartbeat, /FAILED/);
  } finally { h.cleanup(); }
});

test('a pasted-but-unsubmitted first message is nudged with enter', async () => {
  // script[0] is the launch-time pid probe; the next two observations see the
  // pasted-but-unsubmitted message (the first one within the nudge grace).
  const h = makeHarness({
    script: [
      term({ status: { app: 'vibe', state: 'idle' }, turn: 0, firstMessage: { sent: true, started: false } }),
      term({ status: { app: 'vibe', state: 'idle' }, turn: 0, firstMessage: { sent: true, started: false } }),
      term({ status: { app: 'vibe', state: 'idle' }, turn: 0, firstMessage: { sent: true, started: false } }),
      term({ status: { app: 'vibe', state: 'working' }, turn: 1, firstMessage: null }),
      term({ status: { app: 'vibe', state: 'done' }, turn: 2, firstMessage: null }),
      term({ status: { app: 'vibe', state: 'done' }, turn: 2, firstMessage: null }),
    ],
    acceptedWorkerDone: () => true,
    taskState: () => ({ status: 'review', assigned_to: null, worker_done_accepted: true }),
  });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'completed');
    const nudges = h.herdr.calls.filter(([kind]) => kind === 'send' || kind === 'keys');
    assert.ok(nudges.length >= 1 && nudges.length <= 3, `1..3 nudges, got ${nudges.length}`);
    assert.deepEqual(nudges[0].slice(1), ['t9q', '']);
  } finally { h.cleanup(); }
});

test('stop() ends the terminal and the observation loop finalizes the execution', async () => {
  let killed = false;
  const h = makeHarness({
    script: [() => (killed ? term({ state: 'finished', exitCode: 1, exitReason: 'killed', status: null }) : term())],
  });
  const originalKill = h.herdr.kill;
  h.herdr.kill = name => { killed = true; return originalKill(name); };
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.store.some(([kind]) => kind === 'running'));
    const stopping = h.runner.stop(7);
    assert.equal(stopping.status, 'stopping');
    assert.equal(stopping.active[0].pid, PID);
    await waitFor(() => h.runner.status(7)?.status === 'stopped');
    assert.equal(h.recoveries.length, 1, 'stopped worker has no worker_done → recovered');
    assert.equal(h.store.find(([kind]) => kind === 'exited')[4], 'terminated');
  } finally { h.cleanup(); }
});

test('working status is a progress signal, throttled', async () => {
  let killed = false;
  const h = makeHarness({
    script: [() => (killed ? term({ state: 'finished', exitCode: 1, exitReason: 'killed', status: null }) : term())],
    settings: { SAGA_HERDR_WORKER_PROGRESS_THROTTLE_MS: '30' },
  });
  const originalKill = h.herdr.kill;
  h.herdr.kill = name => { killed = true; return originalKill(name); };
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await new Promise(resolve => setTimeout(resolve, 140));
    h.runner.stop(7);
    await waitFor(() => h.runner.status(7)?.status === 'stopped');
    const progress = h.store.filter(([kind]) => kind === 'progress');
    assert.ok(progress.length >= 1, 'progress recorded while working');
    assert.ok(progress.length <= 6, `throttled (got ${progress.length})`);
    assert.ok(progress.every(([, dbPath, executionId]) => executionId === h.assignment.workerExecutionId));
  } finally { h.cleanup(); }
});

test('the executor refuses a card frozen for another executor kind (fail closed)', () => {
  const h = makeHarness({ executorKind: 'claude-cli' });
  try {
    const executor = new ClaudeBoardWorkerExecutor(h.runner, undefined, 'herdr-agent');
    assert.throws(
      () => executor.start({ projectId: 7, concurrency: 1, assignment: h.assignment }),
      /FROZEN_EXECUTOR_KIND_REQUIRED: expected 'herdr-agent', got claude-cli/,
    );
    assert.equal(h.herdr.calls.length, 0, 'nothing launched');
  } finally { h.cleanup(); }
});

test('runner rejects an unfrozen assignment before touching hc', async () => {
  const h = makeHarness();
  try {
    assert.throws(() => h.runner.start({ projectId: 7, concurrency: 1 }), /PREASSIGNED_WORK_REQUIRED/);
    assert.throws(() => h.runner.start({ projectId: 7, concurrency: 0, assignment: h.assignment }), /concurrency must be an integer/);
    h.runner.start({
      projectId: 7, concurrency: 1,
      assignment: { ...h.assignment, executionContext: { ...h.assignment.executionContext, executor_kind: 'claude-cli' } },
    });
    await waitFor(() => h.runner.status(7)?.status === 'failed');
    assert.equal(h.herdr.calls.length, 0, 'a card frozen for another executor never reaches hc');
    assert.match(h.runner.status(7).last_error, /FROZEN_EXECUTOR_KIND_REQUIRED: expected 'herdr-agent', got claude-cli/);
  } finally { h.cleanup(); }
});

test('terminal names follow the Herdr grammar and are stable per execution', () => {
  assert.equal(herdrWorkerTerminalName('worker-execution-0123456789ABCDEF'), 'saga-w-0123456789abcdef');
  assert.equal(herdrWorkerTerminalName('we-1'), 'saga-w-000we1');
  assert.equal(herdrWorkerTerminalName('x'), 'saga-w-00000x');
  assert.ok(herdrWorkerTerminalName('worker-execution-0123456789abcdefghijklmnopqrstuvwxyz').length <= 32);
  const task = buildHerdrToolInstructions();
  assert.match(task, /SAGA MCP ACCESS/);
  assert.doesNotMatch(task, /\n/);
});

for (const kib of [32, 64, 128, 256, 512]) {
  test(`Herdr production launch delivers full ${kib} KiB Unicode contract and identical original`, async () => {
    const h = makeHarness({ script: [term(), term({ status: { app: 'vibe', state: 'done' } }), term({ status: { app: 'vibe', state: 'done' } })], taskState: () => ({ status: 'review', assigned_to: null }) });
    h.task.description = 'Кириллица "quotes" 😀\r\n'.repeat(Math.ceil(kib * 1024 / 30));
    try {
      h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
      await waitFor(() => h.runner.status(7)?.status === 'completed');
      const runs = h.herdr.calls.filter(([kind]) => kind === 'run');
      assert.equal(runs.length, 1);
      const text = runs[0][1].task;
      const original = JSON.parse(text.match(/^Original UTF-8 contract: (.+)$/m)[1]);
      assert.equal(text, readFileSync(original, 'utf8'));
      assert.ok(text.includes(JSON.stringify(h.task.description)));
    } finally { h.cleanup(); }
  });
}

test('Herdr original write failure prevents any terminal launch', async () => {
  const h = makeHarness({ contractWriteFailure: true });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.recoveries.length > 0);
    assert.equal(h.herdr.calls.some(([kind]) => kind === 'run'), false);
    assert.equal(h.recoveries[0].spawnFailure, true);
    assert.match(h.recoveries[0].reason, /WORKER_CONTRACT_WRITE_FAILED/);
  } finally { h.cleanup(); }
});
