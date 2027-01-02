# ADR-076: Herdr worker provider — one spawn point, two physical runtimes, identity by process ancestry

- **Status:** Accepted (owner decision 2026-12-31: every factory LLM call may be routed through Herdr; default herdr worker = Mistral Vibe on Nano, `nano-hard-worker`)
- **Date:** 2026-12-31
- **Relates to:** ADR-009 (worker executions / fences), ADR-022 (narrow supervision clock), ADR-036 (dispatch-loop admission), GUARDRAILS Signs 010/013, `herdr/README.md` §A, `ANALYSIS-HERDR-ROLE.md`

---

## Context

The factory has exactly one spawn point (`composition-root` → `WorkerExecutorFactory`
→ `ClaudeBoardWorkerExecutor` → `tracker-view/claude-runner.mjs`), and that
spawn point knows one physical runtime: the claude CLI as an OS child process.
Three things are welded to that runtime:

1. **Identity plumbing.** The runner writes a per-execution `--mcp-config`
   whose `env` carries `SAGA_MANAGED_EXECUTION=1` + `SAGA_EXECUTION_ID/TASK_ID/
   WORKER_ID` into the saga MCP child. The gateway (`authorizeSagaToolCall`),
   managed production provenance (`resolveManagedExecutionProvenance`) and the
   post-completion closure all read those variables.
2. **The fence.** `markExecutionRunning` stores the claude pid + OS birth
   token; the reaper (`reconcileWorkerExecutions`, pure `decideStuckAction`)
   decides by `process.kill(pid,0)`, verified `taskkill`, PID-reuse protection.
3. **The close event.** Completion classification (completed / changes_requested
   / lost) runs in the child's close handler from the durable worker_done
   receipt.

The owner moved the machine's agent tree to Herdr (`hc run` terminals) and
asked that `SAGA_WORKER_PROVIDER=herdr` make the factory hire its workers as
Herdr agents instead of claude processes — without breaking the claude path,
without weakening durability, and with the same worker contract.

Empirical constraints discovered on the target machine (Herdr 0.1.23, Vibe
3.2.10, Pi):

- A Herdr agent's MCP children are spawned from the **owner's** agent config
  (`~/.vibe/config.toml`, `~/.pi/agent/mcp.json`), shared by every session;
  the agent's own environment (`HC_TERMINAL_ID`) does **not** reach the MCP
  child, and Pi's `env` block replaces the environment outright. Per-execution
  identity therefore cannot travel by environment.
- `hc run --bg --json` returns the terminal address at once; `hc get <t> --json`
  exposes the terminal's main-process pid, live/finished state and the agent's
  OSC status (`idle | working | done | blocked`); the terminal pid is a real,
  long-lived OS process (`sh -c "<template command>"`).
- `hc run <template> "<task>"` may paste the task before the agent is ready
  (`first_message.sent=true, started=false`); `nano-hard-worker` runs Vibe with
  the default `accept-edits` policy, i.e. a factory worker would block on the
  first bash permission prompt.

## Decision

1. **`SAGA_WORKER_PROVIDER` selects the physical runtime at the single spawn
   point.** `'claude'` (default) keeps `createClaudeBoardRunner`; `'herdr'`
   injects `HerdrBoardRunner` through a new `createRunner` hook of the SAME
   pinned factory. Pinned-package resolution, process workspace / Repository
   Desk provisioning, the in-process capsule replay and the recovery policy
   (`spawn_failed` + human pause vs `lost` + crash repair) are shared verbatim;
   only the launch differs. Unknown values fail composition
   (`WORKER_PROVIDER_INVALID`) — never a silent claude fallback.
2. **The provider freezes a new executor kind, `herdr-agent`.** Applied to every
   route at composition (`withWorkerProviderExecutor`) before the claim-time
   freeze, so `execution_context.executor_kind` is the single value spawn,
   supervision and provenance read. The routing policy file keeps owning only
   provider/model/effort; `herdr-agent` is not a policy value.
3. **One complete contract and one recoverable original.** Both providers compose
   `buildPrompt` once, then call `prepareWorkerContract`. Herdr adds only its
   MCP tool access adapter. The immutable UTF-8 original lives under
   `~/.zcode/cli/worker-contracts/execution-*/contract.md`, outside product source
   and delivered artifacts. The initial message is identical to that file.
   Its header and footer identify the execution and original; an inventory
   lists the actual required sections and a unique marker occupies the final
   line. An intact message needs no reread. Missing sections, clipping or doubt
   require consecutive reads of the original through the matching final line;
   identity mismatch or failed recovery stops work via `worker_ask_need`.
   Claude uses its existing prompt pipe with bounded asynchronous writes and
   error/close/timeout handling. Herdr uses one UTF-8 JSON + LF request over
   `hc connect` stdin/stdout: `jsonrpc:"2.0"`, unique `id`, method
   `terminal.run`, params `argv:[selectedTemplate,fullContract]`, `cwd`, `name`,
   `outlive_parent:true`, `wait:false`. This argv is JSON data, never Windows
   process arguments; no shell line or interpolation is introduced.
   Before transmission `hc templates --json` verifies the selected template;
   an unknown name would otherwise become a direct program invocation with
   the contract as its argument. The adapter validates the response id, flattened result identity, and
   `first_message.sent:true`. Malformed replies, RPC errors, absent/negative
   delivery and transport failures fail launch without resending. A unique
   `saga_delivery` label allows one reconciliation; cleanup kills only the
   matching physical terminal address. Unresolved outcomes require operator
   reconciliation, never an automatic fallback or duplicate launch.
4. **The fence is the Herdr terminal's main process.** Immediately after
   `hc run`, the runner reads the terminal pid, takes its OS birth token,
   binds `{name, address, template, pid}` onto `worker_executions.metadata
   .$.herdr_terminal`, and calls the unchanged `markExecutionRunning(pid,
   token)`. The existing reaper, stuck policy, verified kill and PID-reuse
   protection apply unchanged. Durability is not weakened: it never relied on
   an OS parent/child relationship, only on the durable lease and the fence.
5. **Execution identity for the MCP server is resolved by process ancestry.**
   When a saga MCP server process starts with no managed-execution marker in
   its environment, it looks for an active `herdr-agent` execution whose pid
   (with matching birth token) is an **ancestor** of its own process, and then
   sets the very same `SAGA_*` variables the claude runner injects. A process
   cannot choose its parent, so this is at least as strong as the environment
   path; the authority gateway, provenance and closure run unchanged. No
   binding → unmanaged → `product_submit` refuses fail-closed. No OS probe is
   performed while no herdr execution is active (owner sessions pay nothing).
6. **The close event becomes an observation.** `hc get` every `pollMs`:
   terminal `finished` → finalize; agent status `done` stable for two polls →
   finalize; an agent reporting no status is finalized only after an accepted
   worker_done has settled; `blocked` is waited for at most `blockedMs` and then
   recovered — a factory worker never waits on a human. Classification stays
   receipt-driven (`getTaskState` / `recoverAssignment` exactly as the claude
   close handler). `hc run` failures are `spawn_failed`; a terminal that dies
   before it can be fenced is `spawn_failed` with redacted metadata. TUI
   transcripts may echo the contract and are not copied into runner logs.
7. **Progress is the agent's self-report.** `progress_at` is refreshed while
   the terminal reports `working` (the claude runner refreshes it on stdout).
   The Herdr turn counter is NOT a progress signal — a whole factory cycle is
   one agent turn — and the screen carries a live elapsed timer, so neither is
   used. Consequence: an agent hung inside a tool call but still reporting
   `working` is bounded by the agent's own tool timeouts, not by
   `STUCK_SILENCE_MS`; dead terminals, idle-without-worker_done and blocked
   agents are still recovered exactly as described above.
8. **`--outlive-parent` semantics.** The worker survives the engine; its
   worker_done lands durably. A restarted engine treats a survivor with an
   expired lease exactly as it treats a surviving claude process (verified
   TERMINATE after birth-token match) — the lease remains the supervisor
   authority.

## Consequences

- With `SAGA_WORKER_PROVIDER=herdr` the only LLM-invoking spawn is `terminal.run` through `hc connect`;
  `nodeSpawn` of a claude binary is never constructed (ratcheted by
  `tests/infrastructure/herdr-execution-binding.test.mjs`).
- `ClaudeBoardWorkerExecutor` takes an optional frozen executor kind
  (default `claude-cli`, identical error strings); the claude runner module
  shares the delivery preparation and preserves the stdin transport.
- `nano-hard-worker` is the default template by owner decision; because its
  Vibe runs under `accept-edits`, `herdr/saga-worker-nano.template.md` (same
  runtime, `--approval-policy auto-approve`, worker contract) is the
  recommended factory template (`SAGA_HERDR_WORKER_TEMPLATE=saga-worker-nano`).
- Operator soft-stop kills the terminal wrapper tree by pid; the Herdr
  terminal entry remains listed as finished until `hc rm`.

## Follow-ups

- Adoption of surviving herdr executions on engine restart (re-attach the
  observation loop by terminal name instead of lease-expiry termination).
- Reconcile-side kill through `hc kill` when the terminal wrapper pid is gone
  but the terminal still reports `live`.
- A dedicated `saga-worker-*` role in `~/.config/herdr-app/glm-roles/` for
  cloud GLM workers under the same provider.

## Delivery verification and operational limits

The wire shape was checked against installed `hc schema`, `hc connect --help`,
and the v0.1.23 sources (`api/types.rs`, `api/run.rs`, `cli.rs::connect`,
`templates.rs`). JSON `params.argv` preserves multiline Unicode and avoids the
32,767 UTF-16-unit Windows command-line limit. The chosen template remains the
operator's setting. Do not mutate or remove templates during launch: v0.1.23
has no atomic require-template flag between catalog verification and run. `--no-parent`, `--no-notify`, `--parent`, `--label`, `--rm`,
`--keep` and `--timeout` map to RunParams; `--bg`, `--json` and
`--outlive-parent` retain the fixed background transport semantics. Unknown
flags and remote `--on` fail before launch because a remote terminal cannot
supply this provider's local OS identity fence.

`first_message.sent` proves terminal input acceptance, not that the agent or
model received every byte in context. `started:false` may require the existing
bounded submit nudge; `started:null` means the program does not report status.
Client paste limits, template-added instructions, context-window limits and
model truncation still apply. The marker and section inventory guide recovery;
they are not a cryptographic or model-context attestation. The original must
remain readable under the worker's existing filesystem permissions. Copies are
retained for recovery; retention cleanup belongs to an operator after the
execution is finished. Do not submit originals as product artifacts.

Tests use isolated storage, backpressured dummy streams and local mock hc
processes at 32, 64, 128, 256 and 512 KiB, including CRLF, Cyrillic, quotes,
emoji, spaced paths and negative/ambiguous delivery. No live worker or real
model is invoked. Rollout requires an approved engine restart/new execution;
existing workers, templates, extensions and external settings are untouched.
