/**
 * Worker provider switch (SAGA_WORKER_PROVIDER).
 *
 * The factory has exactly ONE spawn point (composition-root → WorkerExecutorFactory).
 * The provider selects WHICH physical worker runtime that spawn point hires:
 *
 *   'claude' (default) — the claude CLI is spawned as an OS child process
 *                        (tracker-view/claude-runner.mjs). Byte-for-byte the
 *                        pre-switch behavior; nothing in that path reads this file.
 *   'herdr'            — the worker is a Herdr agent terminal started with
 *                        `hc run --bg --outlive-parent --name saga-w-<id> <template> "<task>"`
 *                        (src/infrastructure/workers/herdr-worker-runner.ts). The
 *                        agent lives in the Herdr terminal tree, survives the
 *                        engine process, and hands material back through the
 *                        SAME Saga MCP contract (worker_done / worker_ask_need).
 *
 * The switch is read ONCE at composition (the single spawn-side authority) and
 * freezes the executor kind of every execution reserved afterwards
 * (`execution_context.executor_kind = 'herdr-agent'`). The frozen kind — not
 * the environment — decides which runner an execution is launched through.
 *
 * Fail closed: an unknown value is a composition error, never a silent
 * fallback to the claude CLI (a factory that believes it is spending no
 * cloud budget must not quietly spawn claude).
 */

export type WorkerProvider = 'claude' | 'herdr';

export const WORKER_PROVIDER_ENV = 'SAGA_WORKER_PROVIDER';

export const HERDR_EXECUTOR_KIND = 'herdr-agent' as const;

export interface HerdrWorkerSettings {
  /** hc executable. Default: `hc.exe` resolved through PATH (Windows) / `hc`. */
  hcPath: string;
  /** Herdr template that runs the worker agent. Default: `nano-hard-worker`. */
  workerTemplate: string;
  /** Extra flags for `hc run` (e.g. `--no-parent --no-notify`), split on whitespace. */
  runFlags: readonly string[];
  /** Terminal observation interval. Default 3000 ms. */
  pollMs: number;
  /** Throttle for progress_at updates while the agent reports `working`. Default 30 s. */
  progressThrottleMs: number;
  /**
   * Grace after an accepted worker_done before an agent that reports no
   * working/done status is considered settled. Default 20 s.
   */
  settleMs: number;
  /**
   * How long an agent blocked on a permission prompt (Herdr status
   * `state=blocked`) is waited for before the execution is recovered. Default
   * 10 minutes. A factory worker must never wait on a human approval.
   */
  blockedMs: number;
  /** Seconds before the first_message nudge (`hc keys <t> enter`) is sent. Default 15. */
  nudgeAfterMs: number;
  /** Keep the Herdr terminal after a clean completion (default: kill + rm). */
  keepTerminals: boolean;
}

const DEFAULT_HERDR_SETTINGS: Omit<HerdrWorkerSettings, 'hcPath' | 'workerTemplate' | 'runFlags'> = {
  pollMs: 3_000,
  progressThrottleMs: 30_000,
  settleMs: 20_000,
  blockedMs: 10 * 60_000,
  nudgeAfterMs: 15_000,
  keepTerminals: false,
};

export class WorkerProviderError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'WorkerProviderError';
    this.code = code;
  }
}

/**
 * Resolve the worker provider from the environment. Unset/blank → 'claude'
 * (the pre-switch default). Any other value than 'claude' | 'herdr' is a
 * typed composition error (fail closed, no silent claude fallback).
 */
export function resolveWorkerProvider(env: NodeJS.ProcessEnv = process.env): WorkerProvider {
  const raw = env[WORKER_PROVIDER_ENV];
  if (raw === undefined || raw.trim() === '') return 'claude';
  const value = raw.trim().toLowerCase();
  if (value === 'claude' || value === 'herdr') return value;
  throw new WorkerProviderError(
    'WORKER_PROVIDER_INVALID',
    `${WORKER_PROVIDER_ENV}='${raw.trim()}' is not a worker provider; expected 'claude' or 'herdr'`,
  );
}

function positiveIntEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Default hc binary per platform (resolved through PATH by the spawner). */
export function defaultHerdrHcPath(platform: string = process.platform): string {
  return platform === 'win32' ? 'hc.exe' : 'hc';
}

/**
 * Herdr runner settings. Read once at composition and handed to the runner
 * explicitly — infrastructure adapters never read process.env themselves.
 */
export function resolveHerdrWorkerSettings(env: NodeJS.ProcessEnv = process.env): HerdrWorkerSettings {
  const hcPath = env.SAGA_HERDR_HC_PATH?.trim() || defaultHerdrHcPath();
  // Owner decision: the provider spawns WORKERS only — which agent and LLM a
  // worker gets is defined entirely by the Herdr worker template NAME
  // (hc run <template>). A Herdr template carries NOTHING but its launch
  // command (operator rule 2027-01-02): no prose, no work specification —
  // the desk contract owns the work. Fallback when nothing is configured:
  // the everyday cloud engineering launcher. The factory never knows
  // agent/model details beyond the template name.
  const workerTemplate = env.SAGA_HERDR_WORKER_TEMPLATE?.trim() || 'glm-regular-worker';
  const runFlags = (env.SAGA_HERDR_RUN_FLAGS ?? '')
    .split(/\s+/)
    .map(flag => flag.trim())
    .filter(flag => flag.length > 0);
  return {
    hcPath,
    workerTemplate,
    runFlags,
    pollMs: positiveIntEnv(env, 'SAGA_HERDR_WORKER_POLL_MS', DEFAULT_HERDR_SETTINGS.pollMs),
    progressThrottleMs: positiveIntEnv(
      env,
      'SAGA_HERDR_WORKER_PROGRESS_THROTTLE_MS',
      DEFAULT_HERDR_SETTINGS.progressThrottleMs,
    ),
    settleMs: positiveIntEnv(env, 'SAGA_HERDR_WORKER_SETTLE_MS', DEFAULT_HERDR_SETTINGS.settleMs),
    blockedMs: positiveIntEnv(env, 'SAGA_HERDR_WORKER_BLOCKED_MS', DEFAULT_HERDR_SETTINGS.blockedMs),
    nudgeAfterMs: positiveIntEnv(env, 'SAGA_HERDR_WORKER_NUDGE_AFTER_MS', DEFAULT_HERDR_SETTINGS.nudgeAfterMs),
    keepTerminals: env.SAGA_HERDR_WORKER_KEEP_TERMINALS === '1',
  };
}
