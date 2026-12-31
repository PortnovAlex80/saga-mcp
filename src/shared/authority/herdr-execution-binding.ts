/**
 * Herdr worker execution binding — how a Saga MCP server process discovers
 * WHICH worker execution it serves when the worker is a Herdr agent.
 *
 * The claude provider plumbs execution identity into the MCP child's
 * environment (per-execution `--mcp-config`, SAGA_MANAGED_EXECUTION=1 +
 * SAGA_EXECUTION_ID/TASK_ID/WORKER_ID). A Herdr agent cannot do that: the
 * template command and the agent's MCP configuration are the owner's
 * (Vibe: `~/.vibe/config.toml`, Pi: `~/.pi/agent/mcp.json`), they are shared
 * by every session on the machine, and both agents spawn MCP children with
 * their OWN environment (verified: no HC_TERMINAL_ID reaches the child).
 *
 * What IS per-execution and unforgeable is the PROCESS TREE: the engine
 * records the Herdr terminal's main process (pid + OS birth token) on the
 * `worker_executions` row before the agent starts, and the MCP server the
 * agent spawns is a descendant of that process. A process cannot choose its
 * parent, so ancestry + birth token is a binding at least as strong as the
 * environment variables the claude runner sets for its own child.
 *
 * Once bound, the MCP server sets the SAME managed-execution variables the
 * claude path uses and every downstream check (authority gateway, managed
 * production provenance, post-completion closure) runs unchanged.
 *
 * Read-only and fail-closed: no binding → the server stays unmanaged →
 * product_submit / artifact_create refuse with the existing
 * MANAGED_NODE_SUBMISSION_REQUIRES_MANAGED_EXECUTION error.
 */

import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import type { Database } from 'better-sqlite3';

/** Durable record on `worker_executions.metadata.$.herdr_terminal`. */
export interface HerdrTerminalBinding {
  /** Herdr terminal name (`saga-w-<short>`), unique among live terminals. */
  name: string;
  address: string | null;
  template: string | null;
  /** Main process pid of the terminal (also stored in `worker_executions.pid`). */
  pid: number | null;
  bound_at: string;
}

export interface HerdrExecutionBinding {
  executionId: string;
  taskId: number;
  workerId: string;
}

/** One row of the OS process table (pid, parent, OS birth token). */
export interface ProcessTableEntry {
  pid: number;
  parentPid: number;
  /** Same representation as worker_executions.process_birth_token. */
  birthToken: string | null;
}

export type ProcessTableReader = () => ProcessTableEntry[] | null;

interface HerdrExecutionRow {
  execution_id: string;
  task_id: number;
  worker_id: string;
  pid: number | null;
  process_birth_token: string | null;
}

const ACTIVE_STATE_SQL = "'reserved','running','cancel_requested'";

/** Maximum ancestry depth walked (a Vibe MCP server sits ~9 levels below the terminal). */
const MAX_ANCESTRY_DEPTH = 48;

/**
 * Resolve the Herdr-worker execution whose terminal process is an ancestor of
 * `pid`, with a matching OS birth token. Returns null when there is nothing to
 * bind — and performs NO OS probe at all when no Herdr execution is active.
 */
export function resolveHerdrExecutionBinding(
  db: Database,
  options: {
    pid: number;
    readProcessTable?: ProcessTableReader;
  },
): HerdrExecutionBinding | null {
  if (!Number.isInteger(options.pid) || options.pid <= 0) return null;
  let rows: HerdrExecutionRow[];
  try {
    rows = db.prepare(
      `SELECT execution_id, task_id, worker_id, pid, process_birth_token
         FROM worker_executions
        WHERE state IN (${ACTIVE_STATE_SQL})
          AND pid IS NOT NULL
          AND CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.execution_context.executor_kind') END = 'herdr-agent'`,
    ).all() as HerdrExecutionRow[];
  } catch (error) {
    if (error instanceof Error && error.message.includes('no such table')) return null;
    throw error;
  }
  const candidates = rows.filter(row =>
    row.pid !== null
    && Number.isInteger(row.pid)
    && typeof row.process_birth_token === 'string'
    && row.process_birth_token.length > 0);
  if (candidates.length === 0) return null;

  const table = (options.readProcessTable ?? readProcessTable)();
  if (table === null) return null;
  const byPid = new Map<number, ProcessTableEntry>();
  for (const entry of table) byPid.set(entry.pid, entry);

  let current: ProcessTableEntry | undefined = byPid.get(options.pid);
  for (let depth = 0; current && depth < MAX_ANCESTRY_DEPTH; depth += 1) {
    const match = candidates.find(row =>
      row.pid === current!.pid
      && row.process_birth_token === current!.birthToken);
    if (match) {
      return {
        executionId: match.execution_id,
        taskId: match.task_id,
        workerId: match.worker_id,
      };
    }
    current = current.parentPid > 0 ? byPid.get(current.parentPid) : undefined;
  }
  return null;
}

/**
 * Production process-table reader: ONE bulk query per platform (PowerShell
 * CIM on Windows — the same CreationDate → 'o' conversion
 * `readProcessBirthToken` uses, so tokens compare equal; /proc on Linux).
 * Returns null when the table cannot be read (tooling error → no binding).
 */
export function readProcessTable(): ProcessTableEntry[] | null {
  if (process.platform === 'win32') return readWindowsProcessTable();
  if (process.platform === 'linux') return readLinuxProcessTable();
  return null;
}

function readWindowsProcessTable(): ProcessTableEntry[] | null {
  const powershellPath = process.env.POWERSHELL_PATH
    ?? 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
  const script =
    'Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, '
    + "@{n='Birth';e={ if ($null -ne $_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { $null } }} "
    + '| ConvertTo-Json -Compress';
  let result: { status: number | null; stdout: string };
  try {
    result = spawnSync(
      powershellPath,
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024 * 1024 },
    );
  } catch {
    return null;
  }
  if (result.status !== 0) return null;
  return parseWindowsProcessTable(result.stdout);
}

/** Parse the `ConvertTo-Json -Compress` output (object for one row, array otherwise). */
export function parseWindowsProcessTable(json: string): ProcessTableEntry[] | null {
  const text = json.trim();
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const table: ProcessTableEntry[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const pid = typeof r.ProcessId === 'number' ? r.ProcessId : Number(r.ProcessId);
    const parentPid = typeof r.ParentProcessId === 'number'
      ? r.ParentProcessId
      : Number(r.ParentProcessId);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    table.push({
      pid,
      parentPid: Number.isInteger(parentPid) && parentPid > 0 ? parentPid : 0,
      birthToken: typeof r.Birth === 'string' && r.Birth.length > 0 ? r.Birth : null,
    });
  }
  return table;
}

function readLinuxProcessTable(): ProcessTableEntry[] | null {
  try {
    const table: ProcessTableEntry[] = [];
    for (const entry of readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      let stat: string;
      try {
        stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
      } catch {
        continue; // process exited between readdir and read
      }
      const tail = stat.slice(stat.lastIndexOf(')') + 2).split(/\s+/);
      const parentPid = Number(tail[1]);
      const startTime = tail[19];
      table.push({
        pid: Number(entry),
        parentPid: Number.isInteger(parentPid) && parentPid > 0 ? parentPid : 0,
        birthToken: startTime ? `linux:${startTime}` : null,
      });
    }
    return table;
  } catch {
    return null;
  }
}
