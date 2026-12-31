/**
 * Herdr CLI adapter (`hc.exe`).
 *
 * The Herdr worker provider never touches the Herdr API directly: every
 * interaction is one `hc` invocation with `--json`, run synchronously through
 * an injectable command runner so tests never spawn the real binary. The
 * adapter is deliberately tiny — it only knows the five commands the runner
 * needs (`run`, `get`, `keys`, `kill`, `rm`, `read`) and the JSON shapes those
 * commands print. Nothing here knows about executions, tasks or the factory.
 */

import { spawnSync } from 'node:child_process';

/** One observation of a Herdr terminal (`hc get <t> --json`, projected). */
export interface HerdrTerminalState {
  /** Terminal address (e.g. `t5x`). Null when hc did not report one. */
  address: string | null;
  name: string | null;
  /** `live` while the program runs, `finished` after it exited. */
  state: 'live' | 'finished' | 'unknown';
  /** Agent self-report (OSC): Pi → working|done, Vibe → idle|working|done|blocked. */
  status: { app?: string; state?: string; kind?: string; msg?: string } | null;
  turn: number | null;
  /** pid of the terminal's main process (the `sh -c "<template command>"` wrapper). */
  pid: number | null;
  exitCode: number | null;
  exitReason: string | null;
  /** `hc run <template> "<task>"` delivery status of the first message. */
  firstMessage: { sent: boolean; started: boolean } | null;
}

export interface HerdrRunCommand {
  /** Terminal name; unique among live terminals (`[a-z0-9-_]{1,32}`). */
  name: string;
  /** Working directory of the agent. */
  cwd?: string;
  /** Herdr template name. */
  template: string;
  /** Single-line task text typed into the agent. */
  task: string;
  /** Extra `hc run` flags (already split). */
  flags?: readonly string[];
}

export interface HerdrRunResult {
  address: string;
}

export class HerdrCliError extends Error {
  readonly command: string;
  readonly exitCode: number | null;
  readonly stderr: string;
  constructor(command: string, message: string, exitCode: number | null, stderr: string) {
    super(message);
    this.name = 'HerdrCliError';
    this.command = command;
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

export interface HerdrCli {
  /** `hc run --bg --json ...` — returns the new terminal's address or throws. */
  run(command: HerdrRunCommand): HerdrRunResult;
  /** `hc get <name> --json` — null when hc itself failed (unreachable, bad json). */
  get(name: string): HerdrTerminalState | null;
  /** `hc keys <name> <key>` — press a key in the terminal (e.g. `enter`). */
  keys(name: string, key: string): void;
  /** `hc send <name> <text>` — type text into the terminal; "" submits the pasted prompt (Enter). */
  send(name: string, text: string): void;
  /** `hc kill <name>` — true when the terminal was ended (or already finished). */
  kill(name: string): boolean;
  /** `hc rm <name>` — true when the (finished) terminal was removed. */
  remove(name: string): boolean;
  /** `hc read <name> [--lines N]` — screen/history text, null on failure. */
  read(name: string, lines?: number): string | null;
}

export type HerdrCommandRunner = (argv: readonly string[]) => {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
};

/** Herdr terminal-name grammar: 1-32 of a-z 0-9 - _ (case-insensitive on input). */
const TERMINAL_NAME_RE = /^[a-z0-9_-]{1,32}$/;

export function assertHerdrTerminalName(name: string): void {
  if (!TERMINAL_NAME_RE.test(name)) {
    throw new Error(
      `HERDR_TERMINAL_NAME_INVALID: '${name}' must match [a-z0-9_-]{1,32}`,
    );
  }
}

function parseJsonObject<T>(text: string): T | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(trimmed.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

interface RawRunJson {
  address?: unknown;
  state?: unknown;
  name?: unknown;
}

interface RawGetJson {
  address?: unknown;
  name?: unknown;
  state?: unknown;
  status?: unknown;
  turn?: unknown;
  pid?: unknown;
  exit_code?: unknown;
  reason?: unknown;
  first_message?: unknown;
}

/** Project the raw `hc get --json` document onto the runner-facing shape. */
export function projectHerdrTerminalState(raw: RawGetJson): HerdrTerminalState {
  const statusRaw = raw.status;
  let status: HerdrTerminalState['status'] = null;
  if (statusRaw && typeof statusRaw === 'object' && !Array.isArray(statusRaw)) {
    const s = statusRaw as Record<string, unknown>;
    status = {
      ...(asString(s.app) !== null ? { app: asString(s.app)! } : {}),
      ...(asString(s.state) !== null ? { state: asString(s.state)! } : {}),
      ...(asString(s.kind) !== null ? { kind: asString(s.kind)! } : {}),
      ...(asString(s.msg) !== null ? { msg: asString(s.msg)! } : {}),
    };
  }
  const firstRaw = raw.first_message;
  let firstMessage: HerdrTerminalState['firstMessage'] = null;
  if (firstRaw && typeof firstRaw === 'object' && !Array.isArray(firstRaw)) {
    const f = firstRaw as Record<string, unknown>;
    firstMessage = {
      sent: f.sent === true,
      started: f.started === true,
    };
  }
  return {
    address: asString(raw.address),
    name: asString(raw.name),
    state: raw.state === 'live'
      ? 'live'
      : raw.state === 'finished'
        ? 'finished'
        : 'unknown',
    status,
    turn: asNumber(raw.turn),
    pid: asNumber(raw.pid),
    exitCode: asNumber(raw.exit_code),
    exitReason: asString(raw.reason),
    firstMessage,
  };
}

/**
 * Production adapter over the real `hc` binary. Every call is a synchronous
 * child process (the engine already blocks on PowerShell for birth tokens on
 * the claude path; `hc` is a native binary and returns in ~70 ms).
 */
export class NodeHerdrCli implements HerdrCli {
  private readonly run_: HerdrCommandRunner;

  constructor(
    private readonly hcPath: string,
    options: { run?: HerdrCommandRunner; timeoutMs?: number } = {},
  ) {
    // SAGA_HERDR_CLI_TIMEOUT_MS: `hc run` with a template whose command
    // chains the engine pre-flight (nano-quiet-turbo.py) can legitimately take
    // longer than a bare spawn; the default keeps room for that pre-flight.
    const envTimeoutMs = Number(process.env.SAGA_HERDR_CLI_TIMEOUT_MS);
    this.run_ = options.run ?? defaultHerdrCommandRunner(
      options.timeoutMs
        ?? (Number.isFinite(envTimeoutMs) && envTimeoutMs > 0 ? envTimeoutMs : 120_000),
    );
  }

  private invoke(command: string, argv: readonly string[]): { stdout: string; stderr: string } {
    const result = this.run_([this.hcPath, ...argv]);
    if (result.error) {
      throw new HerdrCliError(
        command,
        `HERDR_CLI_FAILED: ${this.hcPath} ${argv.join(' ')} → ${result.error.message}`,
        null,
        result.stderr,
      );
    }
    if (result.status !== 0) {
      throw new HerdrCliError(
        command,
        `HERDR_CLI_FAILED: ${this.hcPath} ${argv.join(' ')} exited with code ${result.status}: `
        + `${(result.stderr || result.stdout).trim().slice(0, 2000)}`,
        result.status,
        result.stderr,
      );
    }
    return { stdout: result.stdout, stderr: result.stderr };
  }

  run(command: HerdrRunCommand): HerdrRunResult {
    assertHerdrTerminalName(command.name);
    if (!command.template.trim()) {
      throw new Error('HERDR_TEMPLATE_REQUIRED: the herdr worker provider needs a template name');
    }
    if (!command.task.trim()) {
      throw new Error('HERDR_TASK_REQUIRED: the herdr worker provider needs a task text');
    }
    const argv = [
      'run',
      '--bg',
      '--json',
      // The worker outlives the launching engine/terminal: it completes its
      // durable contract (worker_done) even if the factory host exits.
      '--outlive-parent',
      '--name',
      command.name,
      ...(command.cwd ? ['--cwd', command.cwd] : []),
      ...(command.flags ?? []),
      command.template,
      command.task,
    ];
    const { stdout } = this.invoke('run', argv);
    const json = parseJsonObject<RawRunJson>(stdout);
    const address = asString(json?.address);
    if (!address) {
      throw new HerdrCliError(
        'run',
        `HERDR_RUN_NO_ADDRESS: hc run did not report a terminal address: ${stdout.trim().slice(0, 500)}`,
        0,
        stdout,
      );
    }
    return { address };
  }

  get(name: string): HerdrTerminalState | null {
    let stdout: string;
    try {
      ({ stdout } = this.invoke('get', ['get', name, '--json']));
    } catch {
      // Observation failure (hc unreachable, terminal unknown) is not a
      // liveness verdict. The runner keeps its previous view; the durable
      // lease/stuck policy remains the safety net.
      return null;
    }
    const json = parseJsonObject<RawGetJson>(stdout);
    if (!json) return null;
    return projectHerdrTerminalState(json);
  }

  keys(name: string, key: string): void {
    this.invoke('keys', ['keys', name, key]);
  }

  send(name: string, text: string): void {
    this.invoke('send', ['send', name, text]);
  }

  kill(name: string): boolean {
    try {
      this.invoke('kill', ['kill', name, '--json']);
      return true;
    } catch {
      return false;
    }
  }

  remove(name: string): boolean {
    try {
      this.invoke('rm', ['rm', name, '--json']);
      return true;
    } catch {
      return false;
    }
  }

  read(name: string, lines?: number): string | null {
    try {
      const { stdout } = this.invoke(
        'read',
        lines && lines > 0 ? ['read', name, '--lines', String(lines)] : ['read', name],
      );
      return stdout;
    } catch {
      return null;
    }
  }
}

/** Default synchronous runner (production). Isolated so tests inject a fake. */
export function defaultHerdrCommandRunner(timeoutMs: number): HerdrCommandRunner {
  return argv => {
    const result = spawnSync(argv[0]!, argv.slice(1), {
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      shell: false,
    });
    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      ...(result.error ? { error: result.error } : {}),
    };
  };
}

/**
 * Terminal name for one worker execution: `saga-w-<short>` where `<short>` is
 * the execution id reduced to the Herdr name grammar. Two live executions
 * never share an id, so the name is unique among live terminals; hc rejects a
 * collision (→ spawn failure → `spawn_failed`, never a silent reuse).
 */
export function herdrWorkerTerminalName(executionId: string): string {
  const normalized = executionId.toLowerCase().replace(/[^a-z0-9]/g, '');
  const short = normalized.slice(-16).padStart(6, '0');
  return `saga-w-${short}`;
}
