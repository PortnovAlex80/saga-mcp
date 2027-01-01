# Карта зависимостей saga-mcp-6 (HERDR-DEPMAP)

Источник: `node tools/dep-graph-scanner.mjs` → `deps-map.json` (формат `{sourcePath: [targets]}`).
Подграф циклов: только relative-imports внутри `src/`.

## Сводка

| Метрика | Значение |
|---|---|
| Файлов-узлов всего | 482 (481 в `src/`) |
| Рёбер (импортов) | 1646 |
| Циклических групп (SCC, size>1 или self-loop) | 4 |
| Изолированных файлов (0 входящих и 0 исходящих) | 14 |

## Топ-10 хабов по входящим зависимостям

| # | Файл | Входящих |
|---|---|---|
| 1 | `src/shared/canonical-json.ts` | 106 |
| 2 | `src/process-modules/domain/process-module.ts` | 59 |
| 3 | `src/db.ts` | 52 |
| 4 | `src/process-modules/domain/spi/index.ts` | 41 |
| 5 | `src/process-modules/domain/workplace/workplace-ref.ts` | 33 |
| 6 | `src/types.ts` | 31 |
| 7 | `src/process-modules/domain/spi/contract-ref.ts` | 22 |
| 8 | `src/modules/development/domain/development-schemas.ts` | 21 |
| 9 | `src/helpers/activity-logger.ts` | 20 |
| 10 | `src/process-modules/domain/lifecycle.ts` | 19 |

## Топ-10 по исходящим зависимостям

| # | Файл | Исходящих |
|---|---|---|
| 1 | `src/app/product-lifecycle-runtime.ts` | 79 |
| 2 | `src/index.ts` | 27 |
| 3 | `src/infrastructure/workers/claude-worker-executor-factory.ts` | 24 |
| 4 | `src/app/composition-root.ts` | 23 |
| 5 | `src/process-modules/application/node-executors/production-cell-node-executor.ts` | 22 |
| 6 | `src/modules/development/index.ts` | 20 |
| 7 | `src/modules/module-registration.ts` | 18 |
| 8 | `src/modules/discovery/application/discovery-production-cell-installation.ts` | 17 |
| 9 | `src/factory-e2e/fresh-harness.ts` | 17 |
| 10 | `src/modules/discovery/infrastructure/sqlite-discovery-runtime.ts` | 16 |

## Циклы (SCC по relative-imports в src/)

### SCC-1 — 15 файлов (`src/process-modules/domain/**`, ядро домена)
`src/process-modules/domain/lifecycle.ts`, `process-module.ts`, `recovery.ts`,
`spi/execution-envelope.ts`, `spi/execution-receipt.ts`, `spi/index.ts`,
`spi/manifest-factory.ts`, `spi/module-manifest.ts`, `spi/recovery-definitions.ts`,
`spi/scenario-manifest.ts`, `workplace/candidate-set.ts`, `workplace/gate.ts`,
`workplace/index.ts`, `workplace/production-cell-definition.ts`,
`workplace/recovery-issue-target.ts`

### SCC-2 — 6 файлов (персистентность ⇄ `src/db.ts`)
`src/db.ts`,
`src/process-modules/persistence/sqlite-call-instance-repository.ts`,
`src/process-modules/persistence/sqlite-managed-node-submission-repository.ts`,
`src/process-modules/persistence/sqlite-node-run-repository.ts`,
`src/process-modules/persistence/sqlite-process-run-repository.ts`,
`src/process-modules/persistence/sqlite-protocol-run-repository.ts`

### SCC-3 — 2 файла (tools)
`src/tools/dispatcher.ts` ⇄ `src/tools/tasks.ts`

### SCC-4 — 2 файла (process-modules/application)
`src/process-modules/application/process-execution-workspace.ts` ⇄
`src/process-modules/application/process-workspace-preparation.ts`

## Изолированные подграфы (0 входящих и 0 исходящих)

`src/app/orchestration-idle-state.ts`, `src/application/concurrent-launch-budget.ts`,
`src/application/pretooluse-projection.ts`, `src/helpers/completeness.ts`,
`src/helpers/selfid.ts`, `src/lifecycle/docs-worktree.ts`, `src/lifecycle/outbox.ts`,
`src/lifecycle/repository-lock.ts`, `src/lifecycle/worker-done-receipt.ts`,
`src/modules/discovery/application/ensure-discovery-workspace.ts`,
`src/planner/cascade.ts`, `src/process-modules/application/capability-enforcement.ts`,
`src/runtime/factory-model-profiles.ts`, `src/worker/impact.ts`

## Плотность связей между слоями

Файлов в укрупнённых слоях: `src/app` — 15, `src/infrastructure/**` — 58,
`src/process-modules/**` — 215, `src/tools` — 30, `src/runtime` — 3,
прочее (`src/*` верхний уровень, `src/modules/**`, `src/lifecycle/**` и т.п.) — 160.

Матрица рёбер (строка = источник, столбец = цель):

| из \ в | прочее | process-modules | infrastructure | tools | app | runtime | tracker-view |
|---|---|---|---|---|---|---|---|
| **src/app** | 59 | 65 | 25 | 2 | — | 2 | — |
| **прочее** | — | 162 | 21 | 25 | 6 | 2 | — |
| **src/infrastructure** | 77 | 77 | — | 5 | — | 1 | 1 |
| **src/process-modules** | 100 | — | 14 | — | — | — | — |
| **src/tools** | 115 | 25 | 8 | — | — | — | — |
| **src/runtime** | — | — | — | — | — | — | — |
| **tracker-view** | — | — | — | — | — | — | — |

Крупнейшие межслойные потоки (внутри process-modules): `pm/application → pm/domain` = 84,
`pm/modules → pm/domain` = 47, `pm/application → pm/persistence` = 25,
`pm/persistence → pm/domain` = 30, `installation → pm/domain` = 18.

### Нарушения направления «вниз»

Ожидаемое направление: `app → (infrastructure | process-modules | tools) → домен/прочее`; infrastructure не должна тянуть app. Найдено:

- `src/process-modules/** → src/infrastructure/**` — **14 рёбер** (процессные модули зависят от инфраструктуры, вверх по слою);
- `прочее (modules/lifecycle/...) → src/app` — **6 рёбер** (библиотечный код тянет композиционную верхушку);
- `src/infrastructure/** → src/tools` — **5 рёбер** и `infrastructure → прочее` — 77 (инфраструктура знает о прикладных/модульных слоях);
- `прочее → src/tools` — 25 рёбер (модули напрямую импортируют tools, минуя dispatcher);
- `tracker-view` используется инфраструктурой (`src/infrastructure/workers → tracker-view`, 1 ребро) — вид-слой протекает вниз в workers.

## Файлы

- `deps-map.json` — сырой вывод сканера (корень репо).
- `HERDR-DEPMAP.md` — этот отчёт.
