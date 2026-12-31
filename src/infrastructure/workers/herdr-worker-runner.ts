/**
 * HerdrBoardRunner — the Herdr-provider process host for one assigned card.
 *
 * Same contract as tracker-view/claude-runner.mjs (start/stop/status/
 * setConcurrency/dispose, one pre-assigned card per run, the same run
 * snapshot shape, the same recovery callbacks), a different physical launch:
 *
 *   claude runner : spawn(claude …) with the prompt on stdin, close event.
 *   Herdr runner  : `hc run --bg --json --outlive-parent --name saga-w-<id>
 *                   --cwd <desk> <template> "<task>"`, then observe the Herdr
 *                   terminal until the agent's turn ends or the terminal exits.
 *
 * What stays identical on purpose:
 *   - the worker contract text (buildPrompt — the SAME prompt the claude
 *     worker receives; only the transport differs: a file instead of stdin,
 *     because a command line cannot carry 50 KB of inlined skills);
 *   - pinned workspace / Repository Desk provisioning (prepareWorkspace) and
 *     the artifact_change source snapshot;
 *   - execution registration: the Herdr terminal's main process pid + OS birth
 *     token are stored on worker_executions exactly like a claude child pid, so
 *     the existing supervision (liveness probe, verified kill, PID-reuse
 *     protection, stuck policy) applies unchanged — the engine never relies on
 *     an OS parent/child relationship for durability;
 *   - completion classification: the durable accepted worker_done receipt
 *     decides completed vs. lost, never the agent's exit code.
 *
 * What is Herdr-specific:
 *   - the terminal is bound onto the execution row before the row leaves
 *     `reserved` (metadata.$.herdr_terminal) — the Saga MCP server the agent
 *     spawns resolves its execution identity from this binding's pid by
 *     process ancestry (src/shared/authority/herdr-execution-binding.ts);
 *   - the "close event" is an observation: `hc get <name> --json` every
 *     pollMs. Terminal `finished` → finalize. Agent status `done` (turn
 *     ended, Pi/Vibe OSC self-report) stable for two polls → finalize. An
 *     agent that reports no status at all is finalized only after an
 *     accepted worker_done has settled (settleMs) — never before durable
 *     completion. `blocked` (permission prompt) is waited for at most
 *     blockedMs, then recovered — a factory worker never waits on a human;
 *   - `hc run <template> "<task>"` types the task when the agent may not be
 *     ready yet; a message that was pasted but not submitted (`first_message
 *     .sent && !started`) is nudged with `keys enter`;
 *   - stop()/dispose() end the terminal with `hc kill`; the observation loop
 *     finalizes the execution from the durable state.
 */

import { createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { buildPrompt } from '../../../tracker-view/claude-runner.mjs';
import type {
  ClaudeBoardRunner,
} from './claude-board-worker-executor.js';
import type { RunnerOptions } from './claude-worker-executor-factory.js';
import {
  herdrWorkerTerminalName,
  type HerdrCli,
  type HerdrTerminalState,
} from './herdr-cli.js';
import type { HerdrWorkerSettings } from '../../runtime/worker-provider.js';
import type { HerdrTerminalBinding } from '../../shared/authority/herdr-execution-binding.js';
import {
  bindHerdrTerminal,
  hasAcceptedWorkerDoneReceipt,
  markExecutionExited,
  markExecutionProgress,
  markExecutionRunning,
  readProcessBirthToken,
} from '../../worker-executions.js';
import type { AssignedWork } from '../../application/ports/worker-executor.js';
import type { WorkplaceDesk } from '../../process-modules/application/pinned-workspace-materializer.js';

const TERMINAL_RUN_STATES = new Set(['completed', 'stopped', 'failed']);

/** Observation store seam (same shape as the claude runner's executionStore). */
export interface HerdrExecutionStore {
  markExited: typeof markExecutionExited;
  markProgress: typeof markExecutionProgress;
  markRunning: typeof markExecutionRunning;
  readBirthToken: typeof readProcessBirthToken;
  bindTerminal: typeof bindHerdrTerminal;
  hasAcceptedWorkerDone: typeof hasAcceptedWorkerDoneReceipt;
}

export interface HerdrBoardRunnerOptions extends Omit<RunnerOptions, 'resolveProfile' | 'resolveLaunchSpec'> {
  /** Execution-profile resolver (required, as on the claude launch path). */
  resolveProfile: NonNullable<RunnerOptions['resolveProfile']>;
  /** Package-pinned launch spec resolver (required). */
  resolveLaunchSpec: NonNullable<RunnerOptions['resolveLaunchSpec']>;
  herdr: HerdrCli;
  settings: HerdrWorkerSettings;
  executionStore?: HerdrExecutionStore;
  now?: () => number;
}

interface RunnerTask {
  id: number;
  title: string;
  status: string;
  task_kind: string | null;
  execution_mode?: string | null;
}

interface HerdrExecution {
  taskId: number;
  title: string;
  workerId: string;
  executionId: string | null;
  originalStatus: string;
  taskKind: string | null;
  executionMode: string | null;
  terminalName: string;
  address: string | null;
  pid: number | null;
  startedAt: string;
  launchedAt: number;
  workspaceRoot: string;
  repository: string | null;
  processWorkspace: unknown;
  promptPath: string;
  logPath: string;
  log: ReturnType<typeof createWriteStream> | null;
  timer: ReturnType<typeof setInterval> | null;
  lastProgressAt: number;
  lastStatusSignature: string | null;
  idleStreak: number;
  doneStreak: number;
  blockedSince: number | null;
  blockedReported: boolean;
  nudges: number;
  lastNudgeAt: number;
  observationFailures: number;
  finalized: boolean;
  terminationRequested: boolean;
}

interface HerdrRun {
  id: string;
  projectId: number;
  epicId: number | null;
  projectName: string;
  workspaceRoot: string;
  concurrency: number;
  status: 'running' | 'stopping' | 'completed' | 'stopped' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  preassignedWork: AssignedWork | null;
  active: Map<string, HerdrExecution>;
  completed: number;
  failed: number;
  claimed: number;
  lastError: string | null;
  stopRequested: boolean;
  emptyChecks: number;
}

type TaskState = {
  status?: string;
  assigned_to?: string | null;
  integration_state?: string | null;
  worker_done_accepted?: boolean;
} | null | undefined;

function nowIso(): string {
  return new Date().toISOString();
}

/** Synchronous sleep (same technique as the claude runner's retry back-off). */
function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) { /* spin */ }
  }
}

function safeName(value: unknown): string {
  return String(value).replace(/[^a-zA-Z0-9._-]+/g, '-');
}

function statusSignature(state: HerdrTerminalState): string {
  const s = state.status;
  return `${state.state}|${s?.app ?? ''}|${s?.state ?? ''}|${s?.kind ?? ''}|${state.turn ?? ''}`;
}

/**
 * The single-line task typed into the agent by `hc run`. It carries the
 * worker identity, points at the full contract file (the exact prompt the
 * claude worker receives on stdin) and states the completion contract. It is
 * agent-agnostic on purpose: Mistral Vibe reaches MCP tools through its tool
 * search + run_typescript (`tools.mcp_saga.<tool>`), Pi/Claude expose them as
 * `mcp__saga__<tool>`; both are told to use whatever the `saga` server exposes.
 */
export function buildHerdrTask(input: {
  promptPath: string;
  projectId: number;
  taskId: number;
  workerId: string;
  executionId: string | null;
}): string {
  const executionRef = input.executionId ? ` execution_id="${input.executionId}".` : '';
  return [
    'SAGA FACTORY WORKER: your task was assigned atomically BEFORE you started; do not look for other work.',
    `IDENTITY: project_id=${input.projectId} task_id=${input.taskId} worker_id=${input.workerId}${executionRef}`,
    `FULL CONTRACT: read the file ${input.promptPath} COMPLETELY FIRST - it is your binding worker contract (identity, machine-provisioned workspace and desk paths, inlined protocol/semantic skills, hard rules, the assigned task payload). Follow it exactly; it overrides generic habits.`,
    'SAGA MCP ACCESS: the Saga server is registered as MCP server "saga" (tool group mcp_saga). If its tools are not in your direct tool list, surface them with your tool search (search_tool_functions: "worker_done", "product_submit", "task_get", ...) and call them the way your runtime exposes MCP tools - e.g. Mistral Vibe: run_typescript with `await tools.mcp_saga.worker_done({...})`; Pi/Claude: mcp__saga__worker_done({...}). Whatever the saga server names its worker_done tool, THAT is the worker_done the contract means.',
    'COMPLETION: hand the result back ONLY through the Saga MCP tools - product_submit for material, then worker_done (with execution_id) or worker_ask_need when blocked. NEVER call worker_next. Never end your turn without an accepted worker_done or worker_ask_need reply. When worker_done returns stop:true, give a one-line summary and end your turn; do not start anything else.',
  ].join(' ');
}

export class HerdrBoardRunner implements ClaudeBoardRunner {
  private readonly runs = new Map<number, HerdrRun>();
  private readonly store: HerdrExecutionStore;
  private readonly settings: HerdrWorkerSettings;
  private readonly herdr: HerdrCli;
  private readonly logRoot: string;
  private readonly heartbeatLog: string;
  private readonly now: () => number;
  private readonly options: HerdrBoardRunnerOptions;

  constructor(options: HerdrBoardRunnerOptions) {
    this.options = options;
    this.herdr = options.herdr;
    this.settings = options.settings;
    this.store = options.executionStore ?? {
      markExited: markExecutionExited,
      markProgress: markExecutionProgress,
      markRunning: markExecutionRunning,
      readBirthToken: readProcessBirthToken,
      bindTerminal: bindHerdrTerminal,
      hasAcceptedWorkerDone: hasAcceptedWorkerDoneReceipt,
    };
    this.logRoot = options.logRoot
      ?? path.join(os.homedir(), '.zcode', 'cli', 'herdr-workers');
    this.heartbeatLog = options.heartbeatLog
      ?? path.join(os.homedir(), '.zcode', 'cli', 'worker-heartbeat.log');
    this.now = options.now ?? (() => Date.now());
    mkdirSync(this.logRoot, { recursive: true });
  }

  // ----------------------------------------------------------------Lifecycle

  start(command: { projectId: number; epicId?: number | null; concurrency: number; assignment: AssignedWork }): ReturnType<ClaudeBoardRunner['start']> {
    const { projectId, epicId, concurrency, assignment } = command;
    const existing = this.runs.get(projectId);
    if (existing && !TERMINAL_RUN_STATES.has(existing.status)) {
      throw new Error(`Project ${projectId} already has an active board run`);
    }
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) {
      throw new Error('concurrency must be an integer from 1 to 10');
    }
    if (!assignment) {
      throw new Error('PREASSIGNED_WORK_REQUIRED: the dispatcher must fence one card before worker launch');
    }
    const project = this.options.getProject(projectId) as { id?: number; name?: string } | undefined;
    if (!project) throw new Error(`Project ${projectId} not found`);
    const workspaceRoot = this.options.resolveWorkspace(project);
    if (!workspaceRoot) {
      throw new Error(`PROJECT_WORKSPACE_NOT_FOUND: project ${projectId} has no active local checkout`);
    }
    const runId = `herdr-${projectId}-${process.pid}-${this.now()}`;
    const run: HerdrRun = {
      id: runId,
      projectId,
      epicId: epicId ?? null,
      projectName: String(project.name ?? projectId),
      workspaceRoot,
      concurrency,
      status: 'running',
      startedAt: nowIso(),
      finishedAt: null,
      preassignedWork: assignment,
      active: new Map(),
      completed: 0,
      failed: 0,
      claimed: 0,
      lastError: null,
      stopRequested: false,
      emptyChecks: 0,
    };
    this.runs.set(projectId, run);
    mkdirSync(path.join(this.logRoot, safeName(runId)), { recursive: true });
    queueMicrotask(() => this.pump(run));
    return this.snapshot(run);
  }

  stop(projectId: number): ReturnType<ClaudeBoardRunner['stop']> {
    const run = this.runs.get(projectId);
    if (!run || TERMINAL_RUN_STATES.has(run.status)) {
      return run ? this.snapshot(run) : null;
    }
    run.stopRequested = true;
    run.status = 'stopping';
    for (const execution of run.active.values()) {
      execution.terminationRequested = true;
      try { this.herdr.kill(execution.terminalName); } catch { /* observation remains authoritative */ }
    }
    if (run.active.size === 0) this.finish(run, 'stopped');
    return this.snapshot(run);
  }

  status(projectId: number): ReturnType<ClaudeBoardRunner['status']> {
    const run = this.runs.get(projectId);
    return run ? this.snapshot(run) : null;
  }

  setConcurrency(projectId: number, concurrency: number): void {
    const run = this.runs.get(projectId);
    if (!run) return;
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) return;
    run.concurrency = concurrency;
  }

  dispose(): void {
    for (const run of this.runs.values()) {
      if (!TERMINAL_RUN_STATES.has(run.status)) this.stop(run.projectId);
    }
  }

  private snapshot(run: HerdrRun) {
    return {
      id: run.id,
      project_id: run.projectId,
      project_name: run.projectName,
      concurrency: run.concurrency,
      status: run.status,
      started_at: run.startedAt,
      finished_at: run.finishedAt,
      active: [...run.active.values()].map(execution => ({
        task_id: execution.taskId,
        title: execution.title,
        worker_id: execution.workerId,
        pid: execution.pid,
        started_at: execution.startedAt,
        log_path: execution.logPath,
      })),
      completed: run.completed,
      failed: run.failed,
      claimed: run.claimed,
      last_error: run.lastError,
    };
  }

  private finish(run: HerdrRun, status: 'completed' | 'stopped' | 'failed'): void {
    if (TERMINAL_RUN_STATES.has(run.status)) return;
    run.status = status;
    run.finishedAt = nowIso();
  }

  // --------------------------------------------------------------------Pump

  /** One pre-assigned card = one worker terminal. Mirrors the claude pump. */
  private pump(run: HerdrRun): void {
    if (run.stopRequested || run.status !== 'running') {
      if (run.active.size === 0) this.finish(run, 'stopped');
      return;
    }
    if (run.preassignedWork) {
      const work = run.preassignedWork;
      run.preassignedWork = null;
      const workerId = work.workerId;
      const assignment = this.assignmentFromAssignedWork(work);
      run.claimed += 1;
      try {
        this.launch(run, assignment, workerId);
      } catch (error) {
        run.failed += 1;
        run.lastError = error instanceof Error ? error.message : String(error);
        // Spawn-failure policy (unchanged): the terminal could not be started
        // or died before it could be fenced → `spawn_failed` + human pause.
        // `hc run` is retried identically by a retry, so retrying is pointless.
        this.options.recoverAssignment({
          taskId: work.taskId,
          workerId,
          originalStatus: work.status === 'review_in_progress' ? 'review' : 'todo',
          executionId: work.workerExecutionId,
          reason: `Herdr worker launch failed (pre-assigned): ${run.lastError}`,
          spawnFailure: true,
        });
        this.finish(run, 'failed');
      }
      return;
    }
    if (run.active.size === 0) {
      run.emptyChecks += 1;
      this.finish(run, run.failed > 0 && run.completed === 0 ? 'failed' : 'completed');
    }
  }

  private assignmentFromAssignedWork(work: AssignedWork): {
    task: RunnerTask;
    skill: string;
    repository: AssignedWork['repository'];
    execution_context: unknown;
    execution_id: string;
  } {
    if (!this.options.getTask) {
      throw new Error(
        'PREASSIGNED_WORK_REQUIRES_GET_TASK: the runner was constructed without a getTask callback, '
        + 'which is required to launch a pre-assigned card.',
      );
    }
    const task = this.options.getTask(work.taskId) as RunnerTask | undefined;
    if (!task) {
      throw new Error(
        `Pre-assigned task ${work.taskId} not found (was it deleted between assignTask and launch?)`,
      );
    }
    return {
      task,
      skill: work.skill,
      repository: work.repository,
      execution_context: work.executionContext,
      execution_id: String(work.workerExecutionId),
    };
  }

  // ------------------------------------------------------------------Launch

  private launch(
    run: HerdrRun,
    assignment: ReturnType<HerdrBoardRunner['assignmentFromAssignedWork']>,
    workerId: string,
  ): void {
    const task = assignment.task;
    const workspaceRoot = assignment.repository?.local_path || run.workspaceRoot;
    if (!assignment.repository) {
      throw new Error('PINNED_REPOSITORY_REQUIRED: assignment has no repository binding');
    }
    if (!assignment.execution_id || !assignment.execution_context) {
      throw new Error('FENCED_EXECUTION_CONTEXT_REQUIRED: assignment is not frozen');
    }
    if (!workspaceRoot || !existsSync(workspaceRoot)) {
      throw new Error(
        `Local checkout for repository '${assignment.repository.name}' was not found`,
      );
    }
    const frozenKind = (assignment.execution_context as { executor_kind?: unknown } | null)
      ?.executor_kind;
    if (frozenKind !== 'herdr-agent') {
      throw new Error(
        `FROZEN_EXECUTOR_KIND_REQUIRED: expected 'herdr-agent', got ${String(frozenKind)}`,
      );
    }
    // The frozen route is provenance for the herdr executor (the template
    // decides the physical model); it must still be present and well-formed.
    const snapshotRoute = (assignment.execution_context as { model_route?: unknown } | null)
      ?.model_route;
    if (!snapshotRoute) throw new Error('FROZEN_MODEL_ROUTE_REQUIRED');

    const resolvedProfile = this.options.resolveProfile(task.task_kind);
    if (!resolvedProfile) throw new Error(`EXECUTION_PROFILE_NOT_FOUND: ${task.task_kind}`);
    const launchSpec = this.options.resolveLaunchSpec({ assignment, resolvedProfile });
    if (!launchSpec) throw new Error('AGENT_LAUNCH_SPEC_REQUIRED');
    const processWorkspace: WorkplaceDesk | null = typeof this.options.prepareWorkspace === 'function'
      ? this.options.prepareWorkspace({
          assignment,
          project: { id: run.projectId, name: run.projectName },
          workerId,
          workspaceRoot,
          resolvedProfile,
        })
      : null;

    const executionCwd = this.readExecutionCwd(processWorkspace) ?? workspaceRoot;
    if (this.readRepositoryDesk(processWorkspace) && !existsSync(executionCwd)) {
      throw new Error(
        `REPOSITORY_DESK_PATH_MISSING: provisioned worktree '${executionCwd}' does not exist`,
      );
    }
    if (!this.readRepositoryDesk(processWorkspace)) {
      this.materializeSourceSnapshot(workspaceRoot, processWorkspace);
    }

    const prompt = buildPrompt({
      assignment: assignment as Parameters<typeof buildPrompt>[0]['assignment'],
      project: { id: run.projectId, name: run.projectName },
      workerId,
      executionId: assignment.execution_id || null,
      workspaceRoot,
      sagaSkillRoot: this.options.sagaSkillRoot,
      resolvedProfile,
      processWorkspace,
      launchSpec: launchSpec as unknown as Parameters<typeof buildPrompt>[0]['launchSpec'],
    });
    const executionId = assignment.execution_id;
    const terminalName = herdrWorkerTerminalName(executionId);
    const runDir = path.join(this.logRoot, safeName(run.id));
    mkdirSync(runDir, { recursive: true });
    const promptPath = path.join(runDir, `task-${task.id}-${safeName(workerId)}.prompt.md`);
    writeFileSync(promptPath, prompt, 'utf8');
    const logPath = path.join(runDir, `task-${task.id}-${safeName(workerId)}.log`);
    const log = createWriteStream(logPath, { flags: 'a' });
    const writeLog = (line: string): void => { try { log.write(`${line}\n`); } catch { /* best-effort */ } };

    const task_ = buildHerdrTask({
      promptPath,
      projectId: run.projectId,
      taskId: task.id,
      workerId,
      executionId,
    });
    writeLog(`[herdr-runner] ${nowIso()} launch template=${this.settings.workerTemplate} name=${terminalName} cwd=${executionCwd} task=${task.id} exec=${executionId} prompt_bytes=${Buffer.byteLength(prompt, 'utf8')} prompt=${promptPath}`);

    // ---- The ONE physical spawn of the herdr provider: `hc run`. ----------
    let address: string;
    try {
      address = this.herdr.run({
        name: terminalName,
        cwd: executionCwd,
        template: this.settings.workerTemplate,
        task: task_,
        flags: this.settings.runFlags,
      }).address;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      writeLog(`[herdr-runner] hc run failed: ${message}`);
      log.end();
      throw new Error(`HERDR_RUN_FAILED: ${message}`);
    }

    // ---- Fence: the terminal's main process is the worker's OS identity. --
    // hc may need a moment to report the pid; a transient observation error
    // must not condemn a terminal that hc run just confirmed live.
    const observed = this.probeTerminal(terminalName);
    const pid = observed?.pid ?? null;
    const birthToken = pid !== null ? this.store.readBirthToken(pid) : null;
    if (pid === null || birthToken === null) {
      const transcript = this.herdr.read(terminalName, 80) ?? '';
      writeLog(`[herdr-runner] terminal ${address} has no live main process (state=${observed?.state ?? 'unobservable'} exit=${observed?.exitCode ?? '?'}) — transcript:\n${transcript}`);
      log.end();
      try { this.herdr.kill(terminalName); } catch { /* best-effort */ }
      throw new Error(
        observed?.state === 'finished'
          ? `HERDR_WORKER_EXITED_BEFORE_FENCE: terminal ${terminalName} (${address}) ended before its process could be fenced `
            + `(exit=${observed.exitCode ?? '?'}, reason=${observed.exitReason ?? 'exited'}): `
            + `${this.transcriptTail(transcript)}`
          : `HERDR_WORKER_UNFENCEABLE: terminal ${terminalName} (${address}) has no observable main process `
            + `(state=${observed?.state ?? 'unobservable'}, pid=${pid ?? 'none'}, birth_token=${birthToken ? 'ok' : 'missing'}): `
            + `${this.transcriptTail(transcript)}`,
      );
    }
    const binding: HerdrTerminalBinding = {
      name: terminalName,
      address,
      template: this.settings.workerTemplate,
      pid,
      bound_at: nowIso(),
    };
    try {
      this.store.bindTerminal(this.options.dbPath, executionId, binding);
      this.store.markRunning(
        this.options.dbPath,
        executionId,
        pid,
        birthToken,
        logPath,
        nowIso(),
      );
    } catch (error) {
      // The terminal is live but the durable fence could not be written: the
      // agent must not run unfenced. End it, keep the evidence, spawn-fail.
      const message = error instanceof Error ? error.message : String(error);
      const transcript = this.herdr.read(terminalName, 80) ?? '';
      writeLog(`[herdr-runner] fence failed: ${message}\n${transcript}`);
      log.end();
      try { this.herdr.kill(terminalName); } catch { /* best-effort */ }
      throw new Error(
        `HERDR_WORKER_FENCE_FAILED: terminal ${terminalName} (${address}) pid=${pid}: ${message}`,
      );
    }

    const execution: HerdrExecution = {
      taskId: task.id,
      title: task.title,
      workerId,
      executionId,
      originalStatus: task.status,
      taskKind: task.task_kind ?? null,
      executionMode: task.execution_mode ?? null,
      terminalName,
      address,
      pid,
      startedAt: nowIso(),
      launchedAt: this.now(),
      workspaceRoot,
      repository: assignment.repository?.name || null,
      processWorkspace,
      promptPath,
      logPath,
      log,
      timer: null,
      lastProgressAt: 0,
      lastStatusSignature: null,
      idleStreak: 0,
      doneStreak: 0,
      blockedSince: null,
      blockedReported: false,
      nudges: 0,
      lastNudgeAt: 0,
      observationFailures: 0,
      finalized: false,
      terminationRequested: false,
    };
    run.active.set(workerId, execution);
    writeLog(`[herdr-runner] ${nowIso()} STARTED address=${address} pid=${pid} template=${this.settings.workerTemplate}`);
    this.heartbeat(run, execution, 'STARTED',
      `hc run ${this.settings.workerTemplate} task_id=${task.id} terminal=${terminalName} pid=${pid}`);

    execution.timer = setInterval(() => this.observe(run, execution), this.settings.pollMs);
    execution.timer.unref?.();
    // First observation right away so a template whose pre-command fails is
    // caught within the first poll instead of after one full interval.
    setImmediate(() => this.observe(run, execution));
  }

  // -------------------------------------------------------------Observation

  private observeTerminal(name: string): HerdrTerminalState | null {
    return this.herdr.get(name);
  }

  /** Launch-time pid probe with a short bounded retry (hc may lag `run` by a beat). */
  private probeTerminal(name: string): HerdrTerminalState | null {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let state: HerdrTerminalState | null;
      try {
        state = this.observeTerminal(name);
      } catch {
        state = null;
      }
      if (state && (state.pid !== null || state.state === 'finished')) return state;
      if (attempt < 2) sleepSync(250);
    }
    return null;
  }

  /**
   * One observation tick. Never declares an execution terminal on a tooling
   * error (hc unreachable): that is left to the durable lease / stuck policy.
   */
  private observe(run: HerdrRun, execution: HerdrExecution): void {
    if (execution.finalized) return;
    let state: HerdrTerminalState | null;
    try {
      state = this.observeTerminal(execution.terminalName);
    } catch {
      state = null;
    }
    if (state === null) {
      execution.observationFailures += 1;
      if (execution.observationFailures === 1 || execution.observationFailures % 20 === 0) {
        this.heartbeat(run, execution, 'ERROR',
          `hc get ${execution.terminalName} failed ${execution.observationFailures}x — observing`);
      }
      return;
    }
    execution.observationFailures = 0;
    const now = this.now();
    const signature = statusSignature(state);
    if (signature !== execution.lastStatusSignature) {
      this.writeLog(execution, `[herdr-runner] ${nowIso()} state=${state.state} status=${JSON.stringify(state.status)} turn=${state.turn ?? '?'}`);
      execution.lastStatusSignature = signature;
    }

    // (a) The terminal exited (agent crashed, template pre-command refused,
    //     owner closed it, stop() killed it): the close event.
    if (state.state === 'finished') {
      this.finalize(run, execution, state.exitCode, `terminal finished (${state.exitReason ?? 'exited'}, exit=${state.exitCode ?? '?'})`);
      return;
    }

    // (b) The task was pasted but not submitted: the agent sits idle with
    //     turn 0 (`hc get` carries no firstMessage field for live terminals —
    //     that flag exists only in the `hc run` launch receipt — so the
    //     reliable live signal is status idle + turn 0).
    const turnCount = typeof state.turn === 'number' ? state.turn : 0;
    if (
      (state.firstMessage?.sent === true && state.firstMessage?.started === false
        || state.firstMessage === undefined && turnCount === 0)
      && state.status?.state === 'idle'
      && now - execution.launchedAt >= this.settings.nudgeAfterMs
      && execution.nudges < 3
      && now - execution.lastNudgeAt >= this.settings.nudgeAfterMs
    ) {
      execution.nudges += 1;
      execution.lastNudgeAt = now;
      // `hc send <name> ""` is the proven submit for Vibe terminals (an empty
      // message presses Enter on the pasted prompt); `keys enter` stays as a
      // fallback for terminals where a bare keypress works better.
      try {
        this.herdr.send(execution.terminalName, '');
        this.writeLog(execution, `[herdr-runner] ${nowIso()} first message pasted but not started — nudged enter via hc send ("${execution.nudges}/3)`);
      } catch {
        try {
          this.herdr.keys(execution.terminalName, 'enter');
          this.writeLog(execution, `[herdr-runner] ${nowIso()} first message pasted but not started — nudged enter via keys (${execution.nudges}/3)`);
        } catch { /* next tick retries */ }
      }
    }

    const agentState = state.status?.state ?? null;
    if (agentState === 'working') {
      execution.idleStreak = 0;
      execution.doneStreak = 0;
      execution.blockedSince = null;
      if (now - execution.lastProgressAt >= this.settings.progressThrottleMs) {
        execution.lastProgressAt = now;
        try { this.store.markProgress(this.options.dbPath, execution.executionId!); } catch { /* best-effort */ }
      }
      return;
    }
    if (agentState === 'blocked') {
      if (execution.blockedSince === null) execution.blockedSince = now;
      if (!execution.blockedReported) {
        execution.blockedReported = true;
        this.heartbeat(run, execution, 'BLOCKED',
          `agent blocked (${state.status?.kind ?? 'unknown'}: ${state.status?.msg ?? ''}) — waiting at most ${this.settings.blockedMs / 1000}s; a factory worker must run unattended`);
        this.writeLog(execution, `[herdr-runner] ${nowIso()} BLOCKED ${JSON.stringify(state.status)}`);
      }
      if (now - execution.blockedSince >= this.settings.blockedMs) {
        this.finalize(run, execution, null,
          `agent blocked on ${state.status?.kind ?? 'permission'} prompt "${state.status?.msg ?? ''}" for ${Math.round((now - execution.blockedSince) / 1000)}s — the worker template must run the agent unattended (e.g. Vibe --auto-approve)`);
      }
      return;
    }

    // (c) The agent reports the end of its turn (Pi: done, Vibe: done).
    //     Two consecutive idle observations with the same turn: the agent
    //     will not act again unless spoken to — the claude analogue of the
    //     process exiting after its final message.
    if (agentState === 'done') {
      execution.doneStreak += 1;
      if (execution.doneStreak >= 2) {
        this.finalize(run, execution, null, 'agent turn ended');
        return;
      }
    } else {
      execution.doneStreak = 0;
    }

    // (d) No usable agent status: only DURABLE completion may end the wait —
    //     an accepted worker_done that has settled for settleMs.
    if (agentState !== 'done' && execution.executionId) {
      const accepted = this.store.hasAcceptedWorkerDone(this.options.dbPath, execution.executionId);
      if (accepted) {
        execution.idleStreak += 1;
        if (execution.idleStreak * this.settings.pollMs >= this.settings.settleMs) {
          this.finalize(run, execution, null, 'durable worker_done settled without an agent status report');
        }
      }
    }
  }

  // --------------------------------------------------------------Finalize

  private finalize(run: HerdrRun, execution: HerdrExecution, code: number | null, reason: string): void {
    if (execution.finalized) return;
    execution.finalized = true;
    if (execution.timer !== null) {
      clearInterval(execution.timer);
      execution.timer = null;
    }
    run.active.delete(execution.workerId);

    const transcript = this.herdr.read(execution.terminalName, 400);
    this.writeLog(execution, `[herdr-runner] ${nowIso()} FINALIZE reason=${reason} exit=${code ?? '?'}`);
    if (transcript !== null) {
      this.writeLog(execution, `--- terminal transcript (hc read ${execution.terminalName}) ---\n${transcript}\n--- end transcript ---`);
    }

    // Same classification as the claude close handler: the durable accepted
    // worker_done receipt (readTaskState) is the completion oracle.
    const taskState = this.options.getTaskState(execution.taskId, execution.executionId) as TaskState;
    const semanticCompletionAccepted = taskState?.worker_done_accepted === true;
    const integrationComplete = !(
      execution.originalStatus === 'review'
      && execution.taskKind
      && execution.executionMode === 'git_change'
    ) || taskState?.integration_state === 'merged';
    const completed = semanticCompletionAccepted || Boolean(
      taskState
      && (taskState.status === 'review' || taskState.status === 'done')
      && !taskState.assigned_to
      && integrationComplete
    );
    const changesRequested = execution.originalStatus === 'review'
      && taskState?.status === 'todo'
      && !taskState.assigned_to;
    const reviewExhausted = execution.originalStatus === 'review'
      && taskState?.status === 'blocked'
      && !taskState.assigned_to;
    const captureOutcome = completed
      ? 'completed'
      : changesRequested || reviewExhausted
        ? 'changes_requested'
        : 'failed';
    if (typeof this.options.captureWorkspace === 'function') {
      try {
        this.options.captureWorkspace({
          workspaceRoot: execution.workspaceRoot,
          processWorkspace: execution.processWorkspace as WorkplaceDesk | null,
          outcome: captureOutcome,
        });
      } catch (error) {
        this.heartbeat(run, execution, 'ERROR',
          `test draft cache capture failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (completed) {
      run.completed += 1;
      this.heartbeat(run, execution, 'CLOSED',
        `exit=${code ?? '?'} completed from durable worker_done status=${taskState?.status || '?'} (${reason})`);
    } else if (changesRequested) {
      run.completed += 1;
      this.heartbeat(run, execution, 'CLOSED', 'changes_requested → returned to dev queue');
    } else if (reviewExhausted) {
      run.completed += 1;
      this.heartbeat(run, execution, 'CLOSED', 'changes_requested → review budget exhausted; task blocked');
    } else {
      run.failed += 1;
      run.lastError = `Task ${execution.taskId} Herdr worker ended before terminal worker_done: ${reason}`;
      this.heartbeat(run, execution, 'FAILED', `${reason} → task recovered`);
      this.options.recoverAssignment({
        taskId: execution.taskId,
        workerId: execution.workerId,
        originalStatus: execution.originalStatus,
        executionId: execution.executionId,
        reason: run.lastError,
        spawnFailure: false,
      });
    }

    if (execution.executionId) {
      try {
        this.store.markExited(
          this.options.dbPath,
          execution.executionId,
          code ?? null,
          execution.terminationRequested ? 'terminated' : 'exited',
        );
      } catch (error) {
        run.lastError = `execution close persistence failed: ${error instanceof Error ? error.message : String(error)}`;
      }
    }

    const cleanCompletion = completed || changesRequested || reviewExhausted;
    if (cleanCompletion && !this.settings.keepTerminals) {
      // Durable completion is recorded; an idle agent terminal is only clutter.
      // Failures are KEPT so the operator can `hc read saga-w-<id>`.
      try { this.herdr.kill(execution.terminalName); } catch { /* already finished */ }
      try { this.herdr.remove(execution.terminalName); } catch { /* keep on failure */ }
    } else {
      this.heartbeat(run, execution, 'TERMINAL_KEPT', `hc read ${execution.terminalName}`);
    }

    try { execution.log?.end(); } catch { /* best-effort */ }
    execution.log = null;

    if (run.stopRequested) {
      if (run.active.size === 0) this.finish(run, 'stopped');
    } else {
      queueMicrotask(() => this.pump(run));
    }
  }

  // -----------------------------------------------------------------Helpers

  private readRepositoryDesk(processWorkspace: unknown): { executionPath: string } | null {
    const desk = (processWorkspace as { repositoryDesk?: { executionPath?: string } } | null)
      ?.repositoryDesk;
    return desk && typeof desk.executionPath === 'string' ? { executionPath: desk.executionPath } : null;
  }

  private readExecutionCwd(processWorkspace: unknown): string | null {
    return this.readRepositoryDesk(processWorkspace)?.executionPath ?? null;
  }

  /**
   * Managed source snapshot (artifact_change without a desk): the exact
   * effective-base tree read-only next to the execution log — the same
   * materialization the claude runner performs, so the worker is never blind.
   */
  private materializeSourceSnapshot(workspaceRoot: string, processWorkspace: unknown): void {
    const snapshot = (processWorkspace as { source_snapshot?: Record<string, unknown> } | null)
      ?.source_snapshot;
    const repoPath = snapshot?.repository_local_path;
    const baseCommit = snapshot?.effective_base_commit;
    if (typeof repoPath !== 'string' || !repoPath) return;
    if (!/^[a-f0-9]{40}$/u.test(String(baseCommit))) return;
    const snapshotDir = path.join(workspaceRoot, 'repo-snapshot');
    try {
      mkdirSync(snapshotDir, { recursive: true });
      const tar = spawnSync('git', ['-C', repoPath, 'archive', String(baseCommit)], {
        encoding: 'buffer', maxBuffer: 256 * 1024 * 1024,
      });
      if (tar.status === 0 && tar.stdout?.length) {
        spawnSync('tar', ['-x', '-C', snapshotDir], { input: tar.stdout, maxBuffer: 256 * 1024 * 1024 });
        snapshot!.snapshot_directory = snapshotDir;
      }
    } catch {
      // The prompt still names the repository; the worker falls back to it.
    }
  }

  private transcriptTail(transcript: string): string {
    const lines = transcript.split(/\r?\n/).map(line => line.trimEnd()).filter(line => line.trim() !== '');
    return lines.slice(-6).join(' | ').slice(0, 600);
  }

  private writeLog(execution: HerdrExecution, line: string): void {
    try { execution.log?.write(`${line}\n`); } catch { /* best-effort */ }
  }

  private heartbeat(run: HerdrRun, execution: HerdrExecution, event: string, message: string): void {
    const line = [
      nowIso(),
      `pid=${execution.pid ?? '?'}`,
      `worker=${execution.workerId}`,
      `project=${run.projectId} [${run.projectName}]`,
      `task=${execution.taskId}`,
      event,
      message,
    ].join(' ').replace(/\s+/g, ' ').trim() + '\n';
    try {
      writeFileSync(this.heartbeatLog, line, { flag: 'a' });
    } catch {
      // лог не критичен — падать не должны
    }
  }
}

export function createHerdrBoardRunner(options: HerdrBoardRunnerOptions): ClaudeBoardRunner {
  return new HerdrBoardRunner(options);
}
