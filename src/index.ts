#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { definitions as projectDefs, handlers as projectHandlers } from './tools/projects.js';
import { definitions as epicDefs, handlers as epicHandlers } from './tools/epics.js';
import { definitions as taskDefs, handlers as taskHandlers } from './tools/tasks.js';
import { definitions as subtaskDefs, handlers as subtaskHandlers } from './tools/subtasks.js';
import { definitions as noteDefs, handlers as noteHandlers } from './tools/notes.js';
import { definitions as dashboardDefs, handlers as dashboardHandlers } from './tools/dashboard.js';
import { definitions as searchDefs, handlers as searchHandlers } from './tools/search.js';
import { definitions as activityDefs, handlers as activityHandlers } from './tools/activity.js';
import { definitions as commentDefs, handlers as commentHandlers } from './tools/comments.js';
import { definitions as templateDefs, handlers as templateHandlers } from './tools/templates.js';
import { definitions as exportImportDefs, handlers as exportImportHandlers } from './tools/export-import.js';
import { definitions as dispatcherDefs, handlers as dispatcherHandlers } from './tools/dispatcher.js';
import { definitions as artifactDefs, handlers as artifactHandlers } from './tools/artifacts.js';
import { definitions as repositoryDefs, handlers as repositoryHandlers } from './tools/repositories.js';
import { definitions as lifecycleDefs, handlers as lifecycleHandlers } from './tools/lifecycle.js';
import { definitions as observationDefs, handlers as observationHandlers } from './tools/observations.js';
import { definitions as conflictDefs, handlers as conflictHandlers } from './tools/conflicts.js';
import { definitions as providerDefs, handlers as providerHandlers } from './tools/providers.js';
import { definitions as productDefs, handlers as productHandlers } from './tools/products.js';
import {
  definitions as processModuleDefs,
  handlers as processModuleHandlers,
} from './tools/process-modules.js';
import {
  definitions as processNodeSubmissionDefs,
  handlers as processNodeSubmissionHandlers,
} from './tools/process-node-submissions.js';
import {
  definitions as deliveryApprovalDefs,
  handlers as deliveryApprovalHandlers,
} from './tools/delivery-approvals.js';
import {
  definitions as lifecycleRunDefs,
  handlers as lifecycleRunHandlers,
} from './tools/lifecycle-runs.js';
import {
  definitions as settlementDebugDefs,
  handlers as settlementDebugHandlers,
} from './tools/settlement-debug.js';
import {
  authorizeSagaToolCall,
  visibleSagaToolNames,
} from './shared/authority/authorize-tool-call.js';
import {
  readProcessTable,
  resolveHerdrExecutionBinding,
  type ProcessTableEntry,
} from './shared/authority/herdr-execution-binding.js';
import { closeDb, getDb } from './db.js';
import {
  installWorkshopPayloadContracts,
  recordWorkshopBindingReceipt,
} from './process-modules/application/workshop-capability-manifest.js';

// ADR-053 Phase 1: the worker MCP host is a separate process from the
// lifecycle orchestrator, but BOTH install payload contracts from the SAME
// single source of truth — `WORKSHOP_PAYLOAD_CONTRACTS` in the workshop
// capability manifest. There is no hand-list to drift: adding a contract to
// the manifest registers it in both processes. Durable WorkIntent pins still
// reject any id/version/digest drift at runtime.
installWorkshopPayloadContracts();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function assertManagedExecutionIdentity(env: NodeJS.ProcessEnv = process.env): void {
  const marker = env.SAGA_MANAGED_EXECUTION;
  const executionId = env.SAGA_EXECUTION_ID;
  if (marker !== undefined && marker !== '0' && marker !== '1') {
    throw new Error(`AUTHORITY_CONTEXT_INVALID: invalid SAGA_MANAGED_EXECUTION='${marker}'`);
  }
  if (marker === '1' && !executionId) {
    throw new Error('AUTHORITY_CONTEXT_INVALID: managed MCP child is missing SAGA_EXECUTION_ID');
  }
  if (marker !== '1' && executionId) {
    throw new Error('AUTHORITY_CONTEXT_INVALID: SAGA_EXECUTION_ID requires SAGA_MANAGED_EXECUTION=1');
  }
}

// ---------------------------------------------------------------------------
// Herdr worker provider: execution identity by process ancestry.
//
// A worker started by the Herdr provider (`hc run`) connects to Saga through
// the OWNER's agent MCP configuration (Vibe / Pi user config), which is shared
// by every session on the machine and spawns this server without the
// per-execution SAGA_* variables the claude runner injects. What is
// per-execution is the process tree: the engine records the Herdr terminal's
// main process (pid + birth token) on the worker_executions row before the
// agent starts, and this server is a descendant of that process. When the
// environment carries no managed-execution marker at all, we resolve that
// ancestry ONCE (lazily, at the first request) and then set the exact same
// variables the claude path sets — so the authority gateway, managed
// production provenance and post-completion closure run unchanged.
//
// Explicitly unmanaged servers (SAGA_MANAGED_EXECUTION='0', the claude
// runner's shared config) and managed ones never reach this path. A failed
// resolution is fail-closed: the server stays unmanaged and product_submit /
// artifact_create refuse with their existing typed errors.
// ---------------------------------------------------------------------------

interface HerdrBindingState {
  status: 'unbound' | 'bound' | 'exhausted';
  attempts: number;
  lastAttemptAt: number;
}

const HERDR_BINDING_MAX_ATTEMPTS = 3;
const HERDR_BINDING_RETRY_MS = 3_000;
let herdrBinding: HerdrBindingState = { status: 'unbound', attempts: 0, lastAttemptAt: 0 };
// A process's ancestry never changes: ONE process-table read serves every
// retry (retries exist only because the execution row may receive its pid a
// beat after the agent's MCP server starts).
let herdrProcessTable: ProcessTableEntry[] | null = null;

/** Exported for tests; production resets nothing. */
export function _resetHerdrExecutionBindingForTests(): void {
  herdrBinding = { status: 'unbound', attempts: 0, lastAttemptAt: 0 };
  herdrProcessTable = null;
}

/**
 * Resolve (once per server process) the Herdr worker execution this server
 * belongs to and adopt its managed-execution identity. No-op when the
 * environment already decides the mode.
 */
export function ensureHerdrExecutionBinding(
  env: NodeJS.ProcessEnv = process.env,
  pid: number = process.pid,
): HerdrBindingState['status'] {
  if (env.SAGA_MANAGED_EXECUTION !== undefined) return 'unbound';
  if (herdrBinding.status !== 'unbound') return herdrBinding.status;
  const now = Date.now();
  if (herdrBinding.attempts > 0 && now - herdrBinding.lastAttemptAt < HERDR_BINDING_RETRY_MS) {
    return 'unbound';
  }
  herdrBinding.attempts += 1;
  herdrBinding.lastAttemptAt = now;
  let binding: ReturnType<typeof resolveHerdrExecutionBinding>;
  try {
    binding = resolveHerdrExecutionBinding(getDb(), {
      pid,
      readProcessTable: () => {
        if (herdrProcessTable === null) herdrProcessTable = readProcessTable();
        return herdrProcessTable;
      },
    });
  } catch (error) {
    console.error(`[saga-mcp] herdr execution binding probe failed: ${error instanceof Error ? error.message : String(error)}`);
    binding = null;
  }
  if (binding === null) {
    if (herdrBinding.attempts >= HERDR_BINDING_MAX_ATTEMPTS) herdrBinding.status = 'exhausted';
    return 'unbound';
  }
  env.SAGA_MANAGED_EXECUTION = '1';
  env.SAGA_EXECUTION_ID = binding.executionId;
  env.SAGA_TASK_ID = String(binding.taskId);
  env.SAGA_WORKER_ID = binding.workerId;
  herdrBinding.status = 'bound';
  console.error(
    `[saga-mcp] herdr execution binding resolved: execution=${binding.executionId} `
    + `task=${binding.taskId} worker=${binding.workerId} (managed authority active)`,
  );
  return 'bound';
}

/**
 * Saga4 exposes one worker-production desk for every workshop:
 *
 *   product_submit / product_read / candidate_read
 *
 * Discovery-specific proposal/normalization/readiness submit protocols are no
 * longer registered on the MCP surface. Discovery compatibility tables may
 * still exist as deterministic kernel/read-model projections behind
 * `product_submit`, but a worker cannot select another persistence protocol by
 * choosing a module-specific tool.
 */
const INTERNAL_ONLY_TOOL_NAMES = new Set([
  'project_create',
  'project_resolve_by_name',
  'epic_create',
  'process_run_start',
  'process_run_set',
  'process_run_cancel',
]);

const ALL_TOOLS: Tool[] = [
  ...projectDefs,
  ...epicDefs,
  ...taskDefs,
  ...subtaskDefs,
  ...noteDefs,
  ...commentDefs,
  ...templateDefs,
  ...dashboardDefs,
  ...searchDefs,
  ...activityDefs,
  ...exportImportDefs,
  ...dispatcherDefs,
  ...artifactDefs,
  ...repositoryDefs,
  ...lifecycleDefs,
  ...observationDefs,
  ...conflictDefs,
  ...providerDefs,
  ...productDefs,
  ...processModuleDefs,
  ...processNodeSubmissionDefs,
  ...deliveryApprovalDefs,
  ...lifecycleRunDefs,
  ...settlementDebugDefs,
].filter(tool => !INTERNAL_ONLY_TOOL_NAMES.has(tool.name));

const ALL_HANDLERS: Record<string, (args: Record<string, unknown>) => unknown> = {
  ...projectHandlers,
  ...epicHandlers,
  ...taskHandlers,
  ...subtaskHandlers,
  ...noteHandlers,
  ...commentHandlers,
  ...templateHandlers,
  ...dashboardHandlers,
  ...searchHandlers,
  ...activityHandlers,
  ...exportImportHandlers,
  ...dispatcherHandlers,
  ...artifactHandlers,
  ...repositoryHandlers,
  ...lifecycleHandlers,
  ...observationHandlers,
  ...conflictHandlers,
  ...providerHandlers,
  ...productHandlers,
  ...processModuleHandlers,
  ...processNodeSubmissionHandlers,
  ...deliveryApprovalHandlers,
  ...lifecycleRunHandlers,
  ...settlementDebugHandlers,
};
for (const name of INTERNAL_ONLY_TOOL_NAMES) delete ALL_HANDLERS[name];

const server = new Server(
  { name: 'tracker', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  ensureHerdrExecutionBinding();
  const visibleNames = visibleSagaToolNames(getDb());
  return {
    tools: visibleNames === null
      ? ALL_TOOLS
      : ALL_TOOLS.filter(tool => visibleNames.has(tool.name)),
  };
});

function friendlyError(msg: string): string {
  if (msg.includes('UNIQUE constraint failed')) {
    const match = msg.match(/UNIQUE constraint failed: \w+\.(\w+)/);
    return match ? `A record with that ${match[1]} already exists.` : 'A record with that value already exists.';
  }
  if (msg.includes('NOT NULL constraint failed')) {
    const match = msg.match(/NOT NULL constraint failed: \w+\.(\w+)/);
    return match ? `Missing required field: ${match[1]}.` : 'A required field is missing.';
  }
  if (msg.includes('FOREIGN KEY constraint failed')) {
    return 'Referenced record not found. Check that the parent item exists.';
  }
  if (msg.includes('no such table')) {
    return 'Database not initialized. Run tracker_init first.';
  }
  return msg;
}

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const { name, arguments: args } = request.params;
    const handler = ALL_HANDLERS[name];
    if (!handler) {
      throw new Error(`Unknown tool: ${name}`);
    }
    ensureHerdrExecutionBinding();
    const decision = authorizeSagaToolCall({ toolName: name, db: getDb() });
    if (!decision.allow) {
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({ code: decision.code, ...decision.details }, null, 2),
        }],
        isError: true,
      };
    }
    if (decision.advisory) {
      console.error(`[saga-authority] advisory ${decision.observation} (execution=${decision.executionId ?? '-'})`);
    }

    const result = handler(args ?? {});
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const friendly = friendlyError(msg);
    return {
      content: [{ type: 'text', text: `Error: ${friendly}` }],
      isError: true,
    };
  }
});

async function main() {
  assertManagedExecutionIdentity();
  recordWorkshopBindingReceipt({
    db: getDb(),
    role: 'worker-mcp',
    processIdentity: `worker-mcp:${process.pid}`,
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Tracker MCP Server running on stdio');

  if (process.env.TRACKER_AUTOSTART !== '0' && process.env.DB_PATH) {
    try {
      const trackerPath = path.join(__dirname, '..', 'tracker-view', 'tracker-view.mjs');
      if (existsSync(trackerPath)) {
        const trackerPort = process.env.TRACKER_PORT || '4321';
        const child = spawn('node', [trackerPath], {
          detached: true,
          stdio: 'ignore',
          env: {
            ...process.env,
            PORT: trackerPort,
            DB_PATH: process.env.DB_PATH,
            TRACKER_SPAWNED: '1',
          },
        });
        child.unref();
        console.error(`Tracker view → http://localhost:${trackerPort} (set TRACKER_AUTOSTART=0 to disable)`);
      }
    } catch (err) {
      console.error('Tracker view failed to start (non-fatal):', err instanceof Error ? err.message : err);
    }
  }

  if (process.env.DOCS_GRAPH_AUTOSTART !== '0' && process.env.DB_PATH) {
    try {
      const docsGraphPath = path.join(__dirname, '..', 'tracker-view', 'docs-graph', 'server.mjs');
      if (existsSync(docsGraphPath)) {
        const docsPort = process.env.DOCS_GRAPH_PORT || '4322';
        const child = spawn('node', [docsGraphPath], {
          detached: true,
          stdio: 'ignore',
          env: {
            ...process.env,
            DOCS_GRAPH_PORT: docsPort,
            DB_PATH: process.env.DB_PATH,
          },
        });
        child.unref();
        console.error(`Docs graph   → http://localhost:${docsPort} (set DOCS_GRAPH_AUTOSTART=0 to disable)`);
      }
    } catch (err) {
      console.error('Docs graph failed to start (non-fatal):', err instanceof Error ? err.message : String(err));
    }
  }
}

process.on('SIGINT', () => {
  closeDb();
  process.exit(0);
});
process.on('SIGTERM', () => {
  closeDb();
  process.exit(0);
});

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
