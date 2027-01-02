import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ClaudeBoardRunner } from '../tracker-view/claude-runner.mjs';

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

function fakeChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.prompt = '';
  child.stdin.setEncoding('utf8');
  child.stdin.on('data', chunk => { child.prompt += chunk.toString('utf8'); });
  child.kill = () => true;
  return child;
}

function makeHarness(overrides = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'factory-runner-'));
  const skills = path.join(root, 'package', 'skills');
  const protocolPath = path.join(skills, 'protocol', 'SKILL.md');
  const authorPath = path.join(skills, 'author', 'SKILL.md');
  const reviewerPath = path.join(skills, 'reviewer', 'SKILL.md');
  for (const file of [protocolPath, authorPath, reviewerPath]) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `instructions:${path.basename(path.dirname(file))}`, 'utf8');
  }
  const spawns = [];
  const executionEvents = [];
  const task = {
    id: 101, title: 'Build target', status: 'in_progress', tags: '[]', description: 'test',
    task_kind: 'factory.author', workflow_stage: 'development', execution_mode: 'git_change',
  };
  const profile = {
    protocolSkill: 'protocol', semanticSkill: 'author', reviewSkill: 'reviewer',
  };
  const runner = new ClaudeBoardRunner({
    dbPath: path.join(root, 'saga.db'), sagaEntry: path.join(root, 'index.js'),
    sagaSkillRoot: path.join(root, 'unused'), logRoot: path.join(root, 'logs'), contractRoot: overrides.contractRoot ?? path.join(root, 'contracts'),
    heartbeatLog: path.join(root, 'heartbeat.log'),
    getProject: id => ({ id, name: 'target-project', tags: '[]' }),
    resolveWorkspace: () => root, getTask: () => task,
    getTaskState: overrides.getTaskState
      ?? (() => ({ id: task.id, status: 'review', assigned_to: null })),
    recoverAssignment: event => executionEvents.push(['recover', event]),
    resolveProfile: () => ({ profile }),
    resolveLaunchSpec: () => ({
      installationId: 77, role: profile, allowedToolIds: ['Read', 'Edit'],
      strictResources: true,
      resolveSkill: name => ({ protocol: protocolPath, author: authorPath, reviewer: reviewerPath })[name] ?? null,
    }),
    executionStore: {
      markExited: (...args) => executionEvents.push(['exited', args]),
      markProgress: () => {}, markRunning: (...args) => executionEvents.push(['running', args]),
      markSpawnFailed: (...args) => executionEvents.push(['spawn-failed', args]),
      readBirthToken: () => 'birth-token',
    },
    spawn: (command, args, options) => {
      const child = fakeChild(1001);
      if (overrides.stdinFactory) child.stdin = overrides.stdinFactory();
      child.kill = () => { setImmediate(() => child.emit('close', 1)); return true; };
      spawns.push({ command, args, options, child });
      setTimeout(() => child.emit('close', overrides.closeCode ?? 0), 20);
      return child;
    },
  });
  const assignment = {
    taskId: task.id, epicId: 1, projectId: 7, status: 'in_progress', skill: 'author',
    workerExecutionId: 'exec-101', fenceToken: 'fence-101', runId: 'run-101',
    workerId: 'worker-101', machineId: 'test-host',
    repository: { name: 'product', local_path: root },
    executionContext: {
      policy_version: 'factory.execution.v1', authority: { enforcement: 'strict', allowed_saga_tools: ['task_get', 'worker_done'] },
      model_route: { provider: 'zai', model: null, effort: 'high' }, captured_at: new Date().toISOString(),
    },
  };
  return { root, runner, assignment, spawns, executionEvents, task };
}

test('accepted worker_done for the exact execution dominates later task projection and nonzero close', async () => {
  const observed = [];
  const h = makeHarness({
    closeCode: 1,
    getTaskState: (taskId, executionId) => {
      observed.push({ taskId, executionId });
      return {
        id: taskId,
        status: 'in_progress',
        assigned_to: null,
        integration_state: 'pending',
        worker_done_accepted: executionId === 'exec-101',
      };
    },
  });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'completed');
    const status = h.runner.status(7);
    assert.equal(status.completed, 1);
    assert.equal(status.failed, 0);
    assert.deepEqual(observed.at(-1), { taskId: 101, executionId: 'exec-101' });
    assert.equal(h.executionEvents.some(([event]) => event === 'recover'), false);
  } finally { h.runner.dispose(); rmSync(h.root, { recursive: true, force: true }); }
});

test('runner rejects any launch that is not preassigned and fenced', () => {
  const h = makeHarness();
  try {
    assert.throws(() => h.runner.start({ projectId: 7, concurrency: 1 }), /PREASSIGNED_WORK_REQUIRED/);
  } finally { h.runner.dispose(); rmSync(h.root, { recursive: true, force: true }); }
});

test('runner launches one frozen card with pinned skills, tools, repository and execution identity', async () => {
  const h = makeHarness();
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'completed');
    assert.equal(h.spawns.length, 1);
    const call = h.spawns[0];
    assert.equal(call.options.cwd, h.root);
    assert.equal(call.options.env.SAGA_EXECUTION_ID, 'exec-101');
    const prompt = call.child.prompt;
    assert.match(prompt, /instructions:protocol/);
    assert.match(prompt, /instructions:author/);
    assert.match(prompt, /launch_spec_installation=77/);
    const allowed = call.args[call.args.indexOf('--allowedTools') + 1];
    assert.match(allowed, /Read/);
    assert.match(allowed, /Edit/);
    assert.match(allowed, /mcp__saga__task_get/);
    const disallowed = call.args[call.args.indexOf('--disallowedTools') + 1];
    assert.match(disallowed, /mcp__saga__worker_next/);
    assert.match(disallowed, /Bash/);
    assert.match(disallowed, /Write/);
    assert.match(disallowed, /MultiEdit/);
    assert.match(disallowed, /Task/);
    assert.doesNotMatch(disallowed, /(?:^|,)Read(?:,|$)/);
    assert.doesNotMatch(disallowed, /(?:^|,)Edit(?:,|$)/);
    assert.equal(call.args[call.args.indexOf('--permission-mode') + 1], 'dontAsk');
    assert.equal(call.args.includes('--dangerously-skip-permissions'), false);
    assert.doesNotMatch(prompt, /bash -c/);
    assert.match(prompt, /Runtime owns the operator heartbeat/);
    const runnerSource = readFileSync(
      new URL('../tracker-view/claude-runner.mjs', import.meta.url),
      'utf8',
    );
    assert.match(runnerSource, /tracker is runtime-owned for this read-only profile/);
    assert.match(runnerSource, /modelMayUpdateTracker/);
    assert.ok(h.executionEvents.some(([event]) => event === 'running'));
    assert.ok(h.executionEvents.some(([event]) => event === 'exited'));
  } finally { h.runner.dispose(); rmSync(h.root, { recursive: true, force: true }); }
});

test('runner starts a repository task in the exact Factory-provisioned desk', async () => {
  const h = makeHarness();
  const desk = path.join(h.root, '.worktrees', 'task-101');
  mkdirSync(desk, { recursive: true });
  h.runner.prepareWorkspace = () => ({
    repositoryDesk: {
      executionPath: desk,
      repositoryRoot: h.root,
      role: 'author',
      git: { branch: 'task/101', baseCommit: 'base', integrationBranch: 'dev', detached: false },
    },
  });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'completed');
    assert.equal(h.spawns.length, 1);
    assert.equal(h.spawns[0].options.cwd, desk);
  } finally { h.runner.dispose(); rmSync(h.root, { recursive: true, force: true }); }
});

// Worker feedback loop map, Fix-C: the REPAIR ATTEMPT prompt block must inline
// the top decoded rejection reasons — not only point at recovery-feedback.json
// (a file the model may never open; observed live in the P01 blind loop).
test('repair-attempt prompt inlines the top rejection reasons verbatim', async () => {
  const h = makeHarness();
  try {
    h.runner.prepareWorkspace = () => ({
      profileId: 'author-profile',
      moduleRef: 'test-module@1.0.0',
      trackerPath: 'docs/development/tracker.md',
      trackerAbsolutePath: path.join(h.root, 'docs/development/tracker.md'),
      executionDirectory: 'docs/development/exec-1',
      callFiles: [],
      checklists: [],
      workspaceFiles: [],
      recoveryFeedback: {
        present: true,
        path: 'docs/development/exec-1/recovery-feedback.json',
        reasons: [
          "implementation items 'left' and 'right' overlap without a dependency order",
          "repository 3 does not assign required change scope 'tests/'",
        ],
      },
      reviewFeedback: { present: false, path: null },
      agentAssistance: { required: false, path: null },
    });
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.runner.status(7)?.status === 'completed');
    assert.equal(h.spawns.length, 1);
    const prompt = h.spawns[0].child.prompt;
    assert.match(prompt, /REPAIR ATTEMPT — YOUR PREVIOUS SUBMISSION WAS REJECTED/);
    assert.match(prompt, /The top rejection reasons, quoted verbatim from that file:/);
    assert.match(prompt, /1\. implementation items 'left' and 'right' overlap without a dependency order/);
    assert.match(prompt, /2\. repository 3 does not assign required change scope 'tests\/'/);
  } finally { h.runner.dispose(); rmSync(h.root, { recursive: true, force: true }); }
});

for (const kib of [32, 64, 128, 256, 512]) {
  test(`Claude production launch delivers full ${kib} KiB Unicode contract and identical original`, async () => {
    const h = makeHarness();
    h.task.description = 'Кириллица "quotes" 😀\r\n'.repeat(Math.ceil(kib * 1024 / 30));
    try {
      h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
      await waitFor(() => h.runner.status(7)?.status === 'completed');
      assert.equal(h.spawns.length, 1);
      const { child, args } = h.spawns[0];
      const original = JSON.parse(child.prompt.match(/^Original UTF-8 contract: (.+)$/m)[1]);
      assert.equal(child.prompt, readFileSync(original, 'utf8'));
      assert.ok(child.prompt.includes(h.task.description.replaceAll('\r', '\\r').replaceAll('\n', '\\n').replaceAll('"', '\\"')), 'original task is in the JSON payload');
      assert.ok(args.every(arg => !arg.includes(h.task.description)));
    } finally { h.runner.dispose(); rmSync(h.root, { recursive: true, force: true }); }
  });
}

test('Claude async broken pipe cannot count as success from a task projection', async () => {
  const h = makeHarness({ stdinFactory: () => new Writable({ write(_chunk, _encoding, callback) { setImmediate(() => callback(new Error('private contract content'))); } }) });
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => ['completed', 'failed'].includes(h.runner.status(7)?.status));
    assert.equal(h.runner.status(7).completed, 0);
    assert.equal(h.runner.status(7).failed, 1);
    const recovery = h.executionEvents.find(([kind]) => kind === 'recover')[1];
    assert.match(recovery.reason, /WORKER_CONTRACT_PIPE_FAILED/);
    assert.doesNotMatch(recovery.reason, /private/);
    assert.equal(h.spawns.length, 1);
  } finally { h.runner.dispose(); rmSync(h.root, { recursive: true, force: true }); }
});

test('Claude original write failure prevents spawning', async () => {
  const h = makeHarness();
  writeFileSync(path.join(h.root, 'blocked'), 'blocked');
  h.runner.contractRoot = path.join(h.root, 'blocked');
  try {
    h.runner.start({ projectId: 7, epicId: 1, concurrency: 1, assignment: h.assignment });
    await waitFor(() => h.executionEvents.some(([kind]) => kind === 'recover'));
    assert.equal(h.spawns.length, 0);
    const recovery = h.executionEvents.find(([kind]) => kind === 'recover')[1];
    assert.equal(recovery.spawnFailure, true);
    assert.match(recovery.reason, /WORKER_CONTRACT_WRITE_FAILED/);
  } finally { h.runner.dispose(); rmSync(h.root, { recursive: true, force: true }); }
});
