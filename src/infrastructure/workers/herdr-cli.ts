/**
 * Herdr 0.1.23 adapter. Worker launch is one JSON-RPC terminal.run request
 * over `hc connect` stdin/stdout; the contract never enters OS arguments.
 * Short observations and management calls retain the ordinary hc CLI.
 * The injectable process runner keeps tests away from the live core.
 */

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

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
  labels?: Record<string, unknown>;
}

export interface HerdrRunCommand {
  /** Terminal name; unique among live terminals (`[a-z0-9-_]{1,32}`). */
  name: string;
  /** Working directory of the agent. */
  cwd?: string;
  /** Herdr template name. */
  template: string;
  /** Full initial message, sent only in the JSON-RPC stdin payload. */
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
  /** `hc connect` / terminal.run (wait:false) — new address or fail closed. */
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

export type HerdrCommandRunner = (argv: readonly string[], input?: string) => {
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
  labels?: unknown;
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
    ...(raw.labels && typeof raw.labels === 'object' ? { labels: raw.labels as Record<string, unknown> } : {}),
  };
}

/** v0.1.23 RunParams. CLI-only --bg becomes wait:false; never infer a shell line. */
export function herdrRunParams(command: HerdrRunCommand): Record<string, unknown> {
  const params: Record<string, unknown> = {
    argv: [command.template, command.task],
    name: command.name,
    cwd: path.resolve(command.cwd ?? process.cwd()),
    outlive_parent: true,
    wait: false,
    caller: process.env.HC_TERMINAL_ID || `ppid:${process.pid}`,
    labels: {},
  };
  const booleans = new Set(['--no-parent', '--no-notify', '--rm', '--keep']);
  const values = new Set(['--parent', '--label', '--timeout']);
  const flags = command.flags ?? [];
  for (let i = 0; i < flags.length; i += 1) {
    const [flag, inline] = flags[i]!.split(/=(.*)/s);
    if (['--bg', '--json', '--outlive-parent'].includes(flag!) && inline === undefined) continue;
    if (booleans.has(flag!) && inline === undefined) {
      params[flag!.slice(2).replaceAll('-', '_')] = true;
    } else if (values.has(flag!)) {
      const value = inline ?? flags[++i];
      if (!value || value.startsWith('--')) throw new Error('HERDR_RUN_FLAGS_INVALID');
      if (flag === '--label') {
        const separator = value.indexOf('=');
        if (separator < 1) throw new Error('HERDR_RUN_FLAGS_INVALID');
        (params.labels as Record<string, string>)[value.slice(0, separator)] = value.slice(separator + 1);
      } else if (flag === '--timeout') {
        const seconds = Number(value);
        if (!Number.isFinite(seconds) || seconds < 0) throw new Error('HERDR_RUN_FLAGS_INVALID');
        params.timeout = seconds;
      } else params.parent = value;
    } else {
      // Remote machines cannot supply the local OS identity fence. Reject
      // unknown flags before launch, without printing operator-supplied text.
      throw new Error('HERDR_RUN_FLAGS_UNSUPPORTED');
    }
  }
  if (params.parent && params.no_parent) throw new Error('HERDR_RUN_FLAGS_INVALID');
  return params;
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
    const params = herdrRunParams(command);
    // Without a matching template Herdr treats argv as a program + OS args.
    // Fail before sending any contract unless the selected template exists.
    try {
      const listed = this.run_([this.hcPath, 'templates', '--json']);
      const catalog = JSON.parse(listed.stdout) as { templates?: Array<{ name?: unknown; command?: unknown; error?: unknown }> };
      if (listed.error || listed.status !== 0 || !catalog.templates?.some(template =>
        template.name === command.template && typeof template.command === 'string'
        && template.command.trim() && !template.error)) throw new Error();
    } catch {
      throw new HerdrCliError('run', 'HERDR_TEMPLATE_UNAVAILABLE: selected template could not be verified', null, '');
    }
    // A name collision must never let cleanup touch an earlier execution.
    if (this.get(command.name)) throw new HerdrCliError('run', 'HERDR_RUN_NAME_IN_USE', null, '');
    const token = randomUUID();
    const id = randomUUID();
    params.labels = { ...(params.labels as Record<string, string>), saga_delivery: token };
    const input = JSON.stringify({ jsonrpc: '2.0', id, method: 'terminal.run', params }) + '\n';
    let failure = 'HERDR_RUN_TRANSPORT_FAILED';
    try {
      // params.argv is JSON data, never the operating-system argument vector.
      // spawnSync's input writer handles partial writes; error/timeout/overflow
      // invalidate the reply, even when some request bytes may have arrived.
      const reply = this.run_([this.hcPath, 'connect'], input);
      if (reply.error || reply.status !== 0) throw new Error('HERDR_RUN_TRANSPORT_FAILED');
      failure = 'HERDR_RUN_REPLY_MALFORMED';
      const envelope = JSON.parse(reply.stdout.trim()) as Record<string, unknown>;
      failure = 'HERDR_RUN_RPC_FAILED';
      if (envelope.jsonrpc !== '2.0' || envelope.id !== id || 'error' in envelope) {
        throw new Error('HERDR_RUN_RPC_FAILED');
      }
      failure = 'HERDR_RUN_REPLY_INVALID';
      const result = envelope.result as Record<string, unknown> | undefined;
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('HERDR_RUN_REPLY_INVALID');
      const address = asString(result.address);
      failure = 'HERDR_RUN_IDENTITY_MISMATCH';
      // Local physical addresses only; never kill a name or a remote terminal.
      if (!address || !/^t[a-z0-9]+$/.test(address) || result.name !== command.name
        || result.template !== command.template) throw new Error('HERDR_RUN_IDENTITY_MISMATCH');
      failure = 'HERDR_RUN_DELIVERY_UNCONFIRMED';
      const first = result.first_message as Record<string, unknown> | null;
      if (!first || typeof first !== 'object' || Array.isArray(first) || first.sent !== true
        || (first.started !== undefined && first.started !== null && typeof first.started !== 'boolean')) {
        throw new Error('HERDR_RUN_DELIVERY_UNCONFIRMED');
      }
      return { address };
    } catch {
      // Uncertain start is never retried or re-sent. Reconcile once using our
      // unpredictable label, then clean up only the matching physical address.
      const observed = this.get(command.name);
      const reconciledAddress = observed?.address;
      if (observed?.labels?.saga_delivery === token && reconciledAddress
        && /^t[a-z0-9]+$/.test(reconciledAddress)) this.kill(reconciledAddress);
      throw new HerdrCliError('run',
        `HERDR_RUN_FAILED: ${failure}; delivery unconfirmed; no retry; reconciliation=${observed?.labels?.saga_delivery === token ? 'owned-terminal' : 'unresolved'}`,
        null, '');
    }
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
  return (argv, input) => {
    const result = spawnSync(argv[0]!, argv.slice(1), {
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: input === undefined ? 16 * 1024 * 1024 : 1024 * 1024,
      shell: false,
      ...(input !== undefined ? { input } : {}),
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
