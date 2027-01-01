# Guardrails

## Rules

These rules apply to ALL AI agents and human developers working in this repository.

- **Never delete test files** without explicit human approval
- **Never modify `docs/specs/*.md`** without also updating `AGENTS.md` if conventions or APIs changed
- **Always run tests** (`cargo test`) before claiming a task is done
- **Never introduce new dependencies** without creating a task in saga-mcp tracker first
- **Never use `unsafe`** without a `// SAFETY:` comment explaining the invariant
- **Never use `expect()` or `unwrap()`** in library/public API code — use `?` or return `Result`
- **Always read the relevant `docs/specs/*.md`** before modifying a subsystem
- **Always create an ADR** when making an architectural decision (library choice, API design, threading model)

## Signs

Append-only log of learned constraints from real bugs. **Never delete a sign.** Only append new ones.

<!-- No signs yet. Add signs when bugs reveal recurring pitfalls. -->
<!-- Format:
### NNN - Short Title
**Symptom:** What goes wrong (observable behavior)
**Cause:** Root cause analysis
**Fix:** How to prevent it (code change, pattern, or invariant)
**Date:** YYYY-MM-DD
**Related:** GUARDRAILS rule #N, ADR-NNN, docs/specs/foo.md
-->

### 001 - extractInputs silent-pass (нарушение NFR-1)
**Symptom:** `extractInputs(parentSessionId)` возвращал `coverage: 1.0, gate_passed: true` при `covered_count: 0, total_count: 113`. Completeness-gate (шлюз полноты) молча пропускал непокрытые реплики — ровно то, что NFR-1 должен предотвращать.
**Cause:** Helper не знает про brief — он только извлекает inputs. Воркер истолковал "extract complete = gate passed", но coverage = covered/total требует знания какие InputRow покрыты brief'ом. Возврат `coverage=1.0` был дефолтной ложью.
**Fix:** `extractInputs` возвращает `coverage: 0, gate_passed: false` (нейтрально). Caller (kickstart skill в main-context) маппит InputRow→brief section и считает coverage/gate_passed. Контракт обновлён в JSDoc: "Do NOT trust gate_passed from this helper alone".
**Date:** 2026-07-03
**Related:** saga-mcp commit `9d2c1a9`, smoke-test REQ-003 v1, kickstart-design.md §6 (completeness-gate)

### 002 - Scaffold-conflict при параллельных greenfield-воркерах
**Symptom:** N воркеров стартуют одновременно на пустом репо. Каждый создаёт свой scaffold (каркас: package.json, tsconfig, App.tsx). Merge (слияние) → `add/add` конфликт на всех общих файлах. REQ-001: 3/4 задач в conflict. REQ-003: 3/11 в conflict.
**Cause:** Без зафиксированного API contract ДО тел, каждый воркер независимо изобретает архитектуру. Git не может auto-merge `add/add` — это не line-level, а архитектурный конфликт.
**Fix:** Pattern B (scaffold-then-parallel): scaffold-задача (priority:critical) первой материализует сигнатуры как stubs (заглушки). Все body-задачи depends_on [scaffold_task_id]. Воркеры пишут под зафиксированный контракт. REQ-002 и REQ-004: **0 конфликтов** при 3 и 9 параллельных телах.
**Date:** 2026-07-03
**Related:** saga-planner skill (Pattern A/B), kickstart-design.md §16, REQ-001 3/4 conflicts vs REQ-004 0/9 conflicts

### 003 - Dispatcher role-filter пропускает review-задачи чужой роли
**Symptom:** saga-analyst вызвал `worker_next(role:'analyst')` ожидая AC-задачу. Получил UC-задачу в `review` (для saga-reviewer). role-фильтр не отличает "role работы" от "role ревью".
**Cause:** `findNextClaimable` отдаёт `review`-задачи раньше `todo`, и role-фильтр по tag `role:analyst` матчит UC-задачу (которая role:analyst по работе, но сейчас в review-статусе для reviewer'а).
**Fix:** (НЕ ЧИНИТЬ ПУТЕМ УГАДЫВАНИЯ — это архитектурный дефект dispatcher'а). Записан как known-issue. Нужен отдельный REQ: status-aware routing в worker_next (todo+role:X отдельно от review+role:reviewer).
**Date:** 2026-07-03
**Related:** smoke-test REQ-003 formalization, dispatcher.ts findNextClaimable, known-issue для REQ-006+

### 004 - saga-planner skill запрещает worker_done → задача зависает
**Symptom:** saga-planner создал dev-задачи, вернул summary, остановился. Его собственная задача осталась в `in_progress` навсегда — skill предписывает "Return a one-line summary, then stop. Do NOT call worker_next — that's the orchestrator's job". Но stop без worker_done = zombie (висящая задача).
**Cause:** Конфликт правил в SKILL.md: "stop, don't call worker_next" vs обязанность закрыть свою задачу через worker_done. Planner — bridge-роль, его работа создать задачи и вернуть summary, но закрыть себя он обязан.
**Fix:** (НЕ ЧИНИТЬ ПУТЕМ УГАДЫВАНИЯ). SKILL.md должен говорить "stop after worker_done", не "stop". Записан как known-issue для saga-orchestrator (REQ-006+).
**Date:** 2026-07-03
**Related:** saga-planner SKILL.md, smoke-test REQ-003 #214 stuck, saga-orchestrator концепция

### 005 - Kickstart = skill в main-context, НЕ subagent
**Symptom:** saga-kickstart запущенный как `Agent(subagent_type:"saga-kickstart")` не имеет Agent и AskUserQuestion tools. Decision-fork не может запустить 3 ассесоров. Verdict+override не может спросить пользователя. F1 degraded=true всегда.
**Cause:** subagent_child в ZCode 3.2.x не получает Agent/AskUserQuestion tools. Discovery по своей природе — диалог с пользователем (AskUser) + 3 ассесора (Agent). Это структурное противоречие.
**Fix:** Kickstart вызывается как **Skill("saga-kickstart") в main-context**, НЕ как subagent. Main-context имеет все tools. Профиль saga-kickstart.md остаётся как документация контракта, но не используется как subagent_type.
**Date:** 2026-07-03
**Related:** kickstart-design.md §13 (обновить), zcode-subagents-howto.md, smoke-test REQ-003 v1 (failed) vs v2 (passed)

### 006 - AC coverage ≠ AC satisfaction (implements не проверяет содержательно)
**Symptom:** `artifact_coverage(link_type:'implements')` показал 0 gaps — все AC связаны с dev-задачами. Но это **структурная** проверка (есть ли trace), не **содержательная** (удовлетворяет ли код конкретному Given/When/Then из AC). Reviewer APPROVE'нул задачу по "тесты green", но никто не сверял, что тесты **реально** утверждают то, что AC требует. Числа AC-1 (100000@12%→112682.50) были проверены только вручную, после факта, оркестратором — не workflow.
**Cause:** `implements` link_type означает "эта задача реализует этот AC" — но не "эта задача **проверена** против этого AC". Нет gate'а, который берёт AC.Given/When/Then, находит соответствующий test-assertion (через `verified_by`), запускает его и сверяет результат. Worker пишет тесты сам → может написать тесты про что-то другое, и reviewer видит "green" не зная покрывают ли они AC.
**Fix:** Использовать `verified_by` link_type (уже в enum, не использовался): AC ──verified_by──▶ конкретный test case. Перед merge (или в INTEGRATE) — прогон: для каждого AC найти verified_by test, запустить, сверить assertion. Это **содержательный AC-gate**, не структурный coverage. Пока не реализовано — reviewer должен вручную сверять "этот тест утверждает то, что AC требует", не просто "тесты green".
**Date:** 2026-07-04
**Related:** REQ-006 demo, artifact_coverage (implements vs verified_by), AC-template (DoD "Способ проверки")

### 007 - Fresh schema supports `brief`, migrated schema rejects it
**Symptom:** Discovery creates an accepted document, but fast-track cannot route it to a dev task. The row is stored as `type='decision'`, has no repository binding and no trace to kanban work.
**Cause:** `SCHEMA_SQL` added `brief/theme`, but existing SQLite databases retained the old `artifacts.type` CHECK constraint. Additive columns do not update CHECK constraints, so agents worked around the rejected `brief` type with `decision`; `routeFastTrack` correctly rejected that substitute.
**Fix:** Rebuild the artifacts table when its DDL lacks `brief`, preserving IDs, hashes, repository bindings and foreign keys; run `foreign_key_check`. Fast-track routing is typed, repository-scoped and idempotent per brief revision.
**Date:** 2026-07-05
**Related:** REQ-003-rangefinder artifact #347, task #376, ADR-004

### 008 - CGAD legitimacy-wash (ADR-005 descriptive mapping misread as implementation)
**Symptom:** A README, SKILL.md, ADR, tracker comment, or external communication claims saga "implements CGAD", "has a Constitution", "uses Frozen Contract Snapshots", "enforces guards with Trusted Providers", "runs a Workflow Ledger", or "computes RiskClass." Reviewers, onboarding users, or downstream REQ episodes believe formal CGAD guarantees exist and proceed against invariants that are actually informal.
**Cause:** ADR-005 adopts CGAD v2 as saga's target-state reference and maps saga entities to CGAD concepts for evolution planning. The mapping is **descriptive** (intent), not **implementive** (guarantee). Calling saga's `verified_by` "the CGAD Evidence Bundle", `activity_log` "the Workflow Ledger", GUARDRAILS "the Constitution", or `tasks.priority` "RiskClass" without qualification implies the formal CGAD machinery is in place. As of ADR-005 it is not — gaps #1 (4-valued verdict), #2 (RiskClass computation), #3 (semantic conflict model), #4 (runtime observation store), #5 (constitution versioning — permanently out of scope), #6 (cgad-spec-lint — only v0.1 partial close) remain open per the ADR-005 Roadmap.
**Fix:** Any artifact (ADR, README, SKILL.md, tracker comment, code comment, external doc) that references CGAD MUST distinguish the saga entity (what exists today) from the CGAD concept it maps to (target-state reference). Use "maps to" / "~=" language, never identity. A claim that a formal CGAD guarantee holds requires the corresponding REQ episode in the ADR-005 Roadmap to be `completed` with passing `verification_evidence`. The ADR-005 concept-mapping table is the authoritative source for which mappings are descriptive vs implementive. **Until REQ-008/009/010/011/012 are completed, every CGAD reference in saga is descriptive.**
**Date:** 2026-07-17
**Related:** ADR-005 (saga-as-cgad-lite-evolution), docs/architecture/cgad-v2-spec.md, GUARDRAILS Signs 001-007

### 009 - Bootstrap-honesty after convergence (ADR-007 retrospective)
**Symptom:** After REQ-008/009/010/011/012/013 merged to saga-mcp dev, an agent or doc claims "saga is now fully CGAD-compliant" or "all CGAD gaps closed." The claim is false — only 6 of the original 7 gaps are closed (gap #5 Constitution is permanently out of scope per ADR-005), and the cgad-spec-lint covers 12 of CGAD's 25 forbidden constructs.
**Cause:** ADR-007 retrospectively records what shipped. Six REQs landed: 4-valued verdict (REQ-008), RiskClass computation (REQ-009), Semantic Conflict Model v1 (REQ-010), Runtime Observation Store (REQ-011), full cgad-spec-lint v1.0 (REQ-012), Pattern B default + R4 (REQ-013). The Roadmap predicted ~85h; the convergence ran in one extended session with effort concentrated in schema and lint. saga-mcp test suite: 83 → 110 green. But "CGAD-compliant" remains false because (a) the Architecture Graph metamodel (24 nodes / 21 edges) is still descriptive, (b) the Wave Scheduler is still the episode stage machine not a separate component, (c) AgentLease lifecycle is still merge-lock-scoped not its own state machine, (d) cgad-spec-lint covers 12 of 25 forbidden constructs, (e) Constitution versioning is permanently out of scope.
**Fix:** After convergence, the qualified claim is: "saga-mcp implements 6 of 7 CGAD gaps from the ADR-005 Roadmap (gap #5 permanently out of scope). cgad-spec-lint v1.0 covers 12 of 25 CGAD §22 forbidden constructs deterministically. The remaining gaps are catalogued in ADR-007 §'What remains descriptive or out of scope'." Do NOT claim full CGAD compliance. Per Sign 008, every CGAD reference must still qualify what-shipped vs what-is-descriptive.
**Date:** 2026-07-17
**Related:** ADR-007 (cgad-convergence-retrospective), ADR-005, ADR-006, GUARDRAILS Signs 001-008, REQ-008 through REQ-013

### 010 - Log silence is not worker death
**Symptom:** Verification tasks are released and re-dispatched while their Claude CLI processes are still running cargo/vitest or reading contracts; late `worker_done` calls fail and the old processes become orphans.
**Cause:** Task status, assignment ownership, log activity, and OS process liveness were treated as one state machine. A short no-output timeout was used as a death detector.
**Fix:** Track each managed process in `worker_executions`, fence mutations with `current_execution_id`, and reconcile local liveness by host/PID/process-birth identity. Logs are progress telemetry only.
**Date:** 2026-07-18
**Related:** ADR-009, `src/worker-executions.ts`, `tracker-view/claude-runner.mjs`

### 011 - Verification ownership must precede evidence
**Symptom:** One verification worker records several neighboring ACs; each passed record creates another `verified_by` edge, so the approval gate later requires unrelated or unreplayable evidence.
**Cause:** Evidence was allowed to create the task-to-AC relationship that the evidence itself was supposed to prove. No canonical target existed.
**Fix:** Every `verification.ac` task stores one accepted `verification_target_artifact_id` from planning provenance. Reject cross-AC records and treat `verified_by` as derived output. Evidence uniqueness includes the fenced execution attempt so a new holder can retry.
**Date:** 2026-07-18
**Related:** ADR-009, `src/tools/lifecycle.ts`, `src/tools/tasks.ts`

### 012 - A rejected completion attempt must remain durable and non-terminal
**Symptom:** A real model calls `worker_done`, the submission validator rejects it, the session exits, and supervision records only a generic lost worker. The next execution receives no validator findings, repeats the same mistake, and exhausts the Workplace attempt budget.
**Cause:** The human-facing artifact representation drifted from the parser, rejected `worker_done` errors existed only in transient MCP output, and “call exactly once” instructions contradicted in-session repair semantics.
**Fix:** Commit an immutable, snapshot-bound rejection before returning the MCP error; retain the owner/fence; materialize the exact rejection for the next execution; define completion as exactly one accepted receipt. Never resume an exhausted preflight incident without a single-use operator authorization, Workplace CAS, and artifact/file hash verification.
**Date:** 2026-08-09
**Related:** ADR-033, `src/lifecycle/submission-validation-rejections.ts`, `src/modules/formalization/application/srs-d2-parser.ts`

### 013 - UI concurrency is not worker admission
**Symptom:** The tracker acknowledges a concurrency change from 5 to 2, but a canonical CLI launch starts a third real model worker.
**Cause:** The launch ticket, tracker control row, model catalogs, and dispatch loop were independent authorities. The runtime used a frozen launch number and the intended durable minimum reader had no caller.
**Fix:** Keep one model-cap catalog; fail closed on missing policy; reread the durable operator/model minimum and count all durable active executions immediately before each assignment. Never kill active workers on a downshift. Move admission into the WorkAssignment transaction before multi-host operation.
**Date:** 2026-08-09
**Related:** ADR-036, REG-10-AC-05, `src/app/dispatch-loop.ts`

### 014 - Dependency edges and effective desk bases are one admission invariant
**Symptom:** A validated Development graph declares `foundation -> persistence -> accessibility`, yet all author workers start from the same original Git base and later integration terminates the factory with deterministic add/add conflicts.
**Cause:** Fan-out materialization admitted every Workplace before the dependency gate; reconciliation rebuilt semantic-key mappings from only currently queued tasks and delete-replaced durable edges after predecessors disappeared; desk provisioning independently forced every author to the DevelopmentCase initial `expectedBaseCommit` instead of the post-dependency integration head.
**Fix:** Materialize the complete fan-out set before admission, validate and persist the exact DAG once, admit only roots, and never recompute edges from transient Kanban states. After dependencies reach final acceptance and integration, persist a CAS-fenced effective desk-base receipt and include it in execution context and Git ReplayKey. A terminal downstream recovery creates an append-only accepted-prefix continuation; it never reopens terminal runs or reruns inherited workshops.
**Date:** 2026-08-09
**Related:** ADR-038, BUG-018, `production-cell-node-executor.ts`, `claude-worker-executor-factory.ts`

### 015 - Legal local states do not prove composed Factory progress
**Symptom:** A worker exits successfully and its durable `WorkerExecution` is terminal, while the Workplace remains legally `verifying`; no CandidateSet, GateRun or next NodeRun appears, and the live orchestrator consumes CPU without advancing.
**Cause:** Reducer, repository and fake-executor tests prove local transition safety but collapse host status, durable execution completion and kernel re-entry into one synchronous event. They do not prove that the canonical production composition schedules every required cross-machine hand-off. Project-scoped/process-local host status can also diverge from the exact durable execution identity.
**Fix:** Keep closed local state machines, but add mandatory temporal conformance over the canonical production composition. Replace only declared worker/check ports, record durable transition traces, and prove that every nonterminal scope has a live owner, runnable command, typed wait or pending transition obligation. Bound internal progress by host cycles; otherwise emit a typed stall. Never infer exact assignment completion solely from project-scoped host status.
**Date:** 2026-08-10
**Related:** ADR-048, `docs/architecture/CONVEYOR-MENTAL-MODEL.md` §23, `src/app/dispatch-loop.ts`

### 016 - A Herdr-spawned worker's MCP identity cannot travel by environment
**Symptom:** With `SAGA_WORKER_PROVIDER=herdr` the worker agent (Mistral Vibe / Pi in a Herdr terminal) connects to the saga MCP server from the OWNER's agent config, shared by every session on the machine; that server has no `SAGA_MANAGED_EXECUTION` / `SAGA_EXECUTION_ID`, so `product_submit` and `artifact_create` refuse with `MANAGED_NODE_SUBMISSION_REQUIRES_MANAGED_EXECUTION` and the gateway cannot enforce the frozen `allowed_saga_tools`.
**Cause:** The claude runner plumbs per-execution identity through a per-execution `--mcp-config` env block into a child IT spawns. A Herdr agent spawns its MCP children itself: Vibe does not pass the terminal environment down (`HC_TERMINAL_ID` never reaches the child) and Pi's `env` block replaces the environment outright. Environment variables are not a per-execution channel across the agent boundary.
**Fix:** Bind identity by process ancestry. The herdr runner stores the Herdr terminal's main pid + OS birth token on `worker_executions` (the same fence a claude child gets) and the terminal name in `metadata.$.herdr_terminal`; the MCP server (`src/index.ts`, `ensureHerdrExecutionBinding`) resolves the active `herdr-agent` execution whose pid is an ancestor of its own process with a matching birth token and then sets the standard managed variables. No binding → unmanaged → fail closed. Never "fix" this by editing the owner's agent MCP config to carry an execution id.
**Date:** 2026-12-31
**Related:** ADR-076, `src/shared/authority/herdr-execution-binding.ts`, `src/infrastructure/workers/herdr-worker-runner.ts`, `herdr/README.md` §A
