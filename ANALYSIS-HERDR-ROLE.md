# ANALYSIS-HERDR-ROLE — какую роль Saga можно переложить на Herdr

Дата: 2026-12-31 · Репозиторий: `saga-mcp-6`, ветка `master`, HEAD `9ff3b760`
Метод: только чтение кода и документации; сопоставление с возможностями Herdr
(`C:\ai\docs\Herdr\README.md`). Выводы — кандидаты на перенос, не выполненные правки.

---

## 1. Роли/компоненты движка Saga и их обязанности

Saga — это два слоя в одном репозитории: **заводской конвейер** (saga4 factory
runtime, ядро) и **агентная надстройка** (governance/tracker-режим: роли,
скиллы, MCP-инструменты). Реестр ролей:

| # | Роль / компонент | Где живёт | Обязанности | Связность с ядром |
|---|---|---|---|---|
| 1 | **Домен конвейера** | `src/process-modules/domain/` (~3 400 строк) | Workplace, CandidateSet, GateRun/GateDecision, WorkplaceProductionRevision, recovery — инварианты без I/O | Ядро, неприкосновенно |
| 2 | **Исполнительное ядро** | `src/process-modules/application/` (~7 800 строк) | ProductionCellNodeExecutor, GenericFlowExecutor, lifecycle-orchestrator, 6 durable-обязательств | Ядро |
| 3 | **Композиция и запуск** | `src/orchestrate-cli.ts`, `src/app/composition-root.ts`, `src/app/factory-start.ts` | Единственная точка спавна (Закон 7), controller-lease, runEpisode ↔ distributeQueuedTasks | Ядро (один gateway, один spawn-point) |
| 4 | **Диспетчер завода** | `src/app/dispatch-loop.ts` | admission = min(operator, model), бюджет конкурентности, durable-минимумы (GUARDRAILS Sign 013) | Ядро, authority-функция |
| 5 | **Спавн воркеров** | `src/infrastructure/workers/claude-worker-executor-factory.ts` (910), launcher, desk-provisioner | Спавн claude-CLI как OS-процесс, provision рабочих столов, spawn-failure-политика | Высокая: PID/birth-token нужны фенсам и supervision |
| 6 | **Supervision / watchman** | `src/worker-executions.ts` (601), `src/infrastructure/work/worker-supervision-service.ts`, `src/lifecycle/stuck-policy.ts` | 30-секундные sweeps, PID-liveness guard, reaping зависших исполнений, CAS-релиз фенса (`atomic-release.ts`), cross-process `supervision_locks` | Очень высокая: слит с worker_executions и фенсами (ADR-009/022, Sign 010) |
| 7 | **MCP-поверхность воркера** | `src/tools/` (66 инструментов), `dispatcher.ts` | worker_next/worker_done, worker_ask_need, worker_merge_*, worker_health, product_submit | Ядро — контракт сдачи материала |
| 8 | **Трекинг / проекции** | `tasks`, `artifacts`, `traces`, `worker_executions`, `tracker-view/` | Доска, board-render, activity — rebuildable projections (Закон 8: не авторитетны) | Слабая поauthority, сильная по данным |
| 9 | **Координация агентного уровня (dispatch-loop оркестратор)** | **`skills/saga-dispatch/SKILL.md`** + `agents/saga-planner.md`, `agents/saga-worker.md` | Цикл «пока очередь не пуста: запусти N saga-worker'ов параллельно → дождись → проверь task_list → новый раунд»; completion-contract (worker_done / worker_ask_need / crash-zombie) | **Слабая**: это prompt-скилл main-context; ядру конвейера не нужен — в factory-режиме ту же работу делает родной `dispatch-loop.ts` |
| 10 | **Наблюдение (patrol)** | `skills/saga-patrol/` | Read-only срез: episode/stage, застрявшие воркеры, экспресс-качество | Слабая, но знания Saga-специфичны (saga.db, engine API) |
| 11 | **Старт/gateway** | `skills/saga-start/`, `scripts/factory.mjs` | 4 режима запуска, единственный gateway (Закон 11) | Ядро |
| 12 | **Governance (CGAD)** | `tools/cgad-spec-lint.mjs`, verification_record и др. | 4-valued verdict, RiskClass, конфликт-ключи | Отдельная ось, не координация |

### Ключевое наблюдение о дублях

Функция «раздача задач воркерам циклом до пустой очереди» существует в репо
**дважды**:

1. **Движковая**: `src/app/dispatch-loop.ts` + `orchestrate-cli.ts` (factory-режим,
   спавнит claude-воркеров сама, держит фенсы) — авторитет, остаётся.
2. **Агентная**: `skills/saga-dispatch/SKILL.md` (tracker/epic-режим) — оркестратор
   в main-context запускает saga-worker-субагентов через Agent-tool, блокирующе
   ждёт раунды, сам же следит за зомби через `worker_health`.

Именно второй экземпляр дублирует **режим координатора Herdr**.

---

## 2. Сопоставление с возможностями Herdr

| Возможность Saga (роль 9) | Чем закрывается в Herdr |
|---|---|
| `spawn Agent(subagent_type:"saga-worker", worker_id, prompt)` | `hc.exe run --bg --parent <координатор> --outlive-parent --name dev-{round}-{i} glm-regular-worker "ЗАДАЧА"` — дерево агентов, воркер переживает родителя |
| Блокирующее ожидание раунда (`run_in_background=false`) | Запрещённый `hc wait` не нужен: расширение `herdr-notify` (`~/.pi/agent/extensions/herdr-notify.ts`) автоматически уведомляет Pi-родителя о завершении ребёнка; финальный маркер `[REPORT_PARENT]` для эскалации |
| Сбор результатов раунда (возврат Agent-tool) | `hc.exe read <worker>` + проверка артефактов координатором |
| Повторный раунд / реакция на замечания | Режим координатора: делегировал → завершил ход → получил уведомление → вернул замечания одним сообщением → снова завершил ход |
| Учёт живых воркеров, имя-префикс `dev-{round}-{i}` | `hc.exe ls --table` — реальные имена и живые процессы |
| Zombie-detection (crash без worker_done, >30 мин) | Частично: `hc ls` видит мёртвый терминал; **authority остаётся `worker_health`** в Saga (фенсы/worker_executions) |
| Передача границ работы, критериев приёмки, ограничений | Prompt координатора в шаблоне Herdr (напр. новый `saga-coordinator` рядом с `glm-regular-worker`) |

Чего Herdr **не** даёт (и потому не кандидат): durable-фенсы, CAS-релиз,
PID/birth-token идентичность процесса, admission-бюджеты, gate-решения.

---

## 3. Выбор кандидата

**Кандидат: роль 9 — «координатор/диспетчер агентного уровня»
(`skills/saga-dispatch`).**

Уточнение при переносе (ветка saga6): `agents/saga-planner.md` проверен и
оказался чистым — это чисто планировочная роль без dispatch-цикла; переносимая
роль целиком живёт в скилле `skills/saga-dispatch/`.

По критериям:

1. **Дублирование с Herdr — прямое.** Весь цикл saga-dispatch (запустить N
   воркеров → дождаться → проверить очередь → новый раунд; терминальные
   non-results; «не ждать воркера, который ушёл в worker_ask_need») — это
   дословно режим координатора Herdr с деревом агентов и herdr-notify.
2. **Связность с ядром Saga — слабая.** Это SKILL.md (prompt), не код. Ядро
   конвейера его не импортирует; в factory-режиме диспетчеризацию выполняет
   собственный `dispatch-loop.ts`. Воркеры продолжают сдавать материал через
   неизменные MCP-примитивы (`worker_done`, `worker_ask_need`), т.е. контракт
   сдачи не трогается вовсе.
3. **Риск регрессии — низкий.** Удаление/архивация скилла не задевает ни один
   из 13 законов завода, ни ADR-053, ни фенсы. Все инвариантные тесты
   (архитектурные, acceptance) не знают о существовании скилла.

**Отклонённые кандидаты (почему нет):**

- **Supervision/watchman (роль 6)** — слит с durable-фенсами, CAS и
  worker_executions; Herdr не имеет аналога на уровне durability. Риск высокий.
- **Спавн воркеров (роль 5)** — композиция-root держит single spawn-point
  (Закон 7); фенсам нужна OS-идентичность процесса, которой Herdr не даёт.
- **saga-patrol (роль 10)** — вроде «наблюдение ≈ hc read», но источник правды
  patrol — saga.db и engine API; Herdr ничего не знает о заводском состоянии.
  Не дублирование, а другой уровень.
- **Роль worker (saga-worker)** — сам воркер должен остаться Saga-MCP-клиентом:
  он держит фенс и сдаёт материал. Меняется только то, **кто его запустил**.

---

## 4. Разделение ответственности после переноса

### Остаётся в Saga (без изменений)

- Всё ядро конвейера: домен, исполнители, lifecycle, 6 обязательств, гейты.
- `composition-root` + `dispatch-loop.ts` + `orchestrate-cli.ts` — factory-режим
  по-прежнему сам спавнит воркеров и держит supervision.
- Supervision/watchman, stuck-policy, atomic-release — durability-слой.
- MCP-поверхность воркера (66 инструментов) — контракт сдачи не меняется.
- Трекинг/проекции, доска, CGAD, patrol, gateway.

### Забирает Herdr

- **Цикл координации tracker/epic-режима**: раунды запуска воркеров,
  ожидание завершений, сбор результатов, критерий остановки «очередь пуста»,
  реакция на терминальные non-results — всё это становится поведением
  координатора в дереве Herdr.
- Механика запуска: `hc run --bg --parent <coord> --outlive-parent --name
  dev-{round}-{i} <worker-шаблон> "<границы работы, файлы, критерии, GPU-ограничения>"`,
  затем завершить ход; уведомления — через herdr-notify (`LEAF_OK` →
  `[REPORT_PARENT]`), чтение — `hc read`.
- Эскалация человеку: координатор сообщает о needs-human/zombie в своём отчёте
  родителю/оператору (та же политика «не авто-переопределять»).

### План переноса

1. **Подготовка исполнителей.** Убедиться, что worker-шаблон Herdr
   (`glm-regular-worker` или выделенный `saga-worker-herdr`) имеет доступ к saga
   MCP-серверу (mcp__saga__worker_next/worker_done/…). Без этого воркер не
   возьмёт задачу — это главный precondition.
2. **Шаблон координатора.** Новый шаблон `saga-coordinator`: prompt = алгоритм
   saga-dispatch без Agent-tool-механики (проверка `task_list` → hc run N
   воркеров → завершить ход → по уведомлению `hc read` + `task_get`/`worker_health`
   → вернувшим вернуть замечания → новый раунд; стоп при 0 задач в
   todo/review). Запрет `hc wait` и авто-переопределения — текстом шаблона.
3. **Пилот.** Один не kritичный epic: координатор в Herdr, 2–3 воркера,
   сверить с эталоном: worker_done вердикты фиксируются Saga, zombie ловится
   `worker_health`, needs-human паркуется, дублей claim нет (`worker_next`
   остаётся атомарным — гонок не добавляется).
4. **Паритет терминальных состояний.** Проверить: crash воркера виден и через
   `hc ls` (терминал закрыт) и через `worker_health`; уведомление herdr-notify
   может прийти на любой ответ — координатор обязан перепроверять очередь, а не
   доверять факту уведомления (README Herdr §7: доставка не гарантирована во
   всех состояниях).
5. **Вывод скилла.** После подтверждения паритета — `skills/saga-dispatch/`
   архивируется/удаляется; в `agents/saga-planner.md` остаётся только
   планирование (без dispatch-цикла). Factory-режим не затрагивается.

### Риски

| Риск | Митигация |
|---|---|
| Уворкеры Herdr (Pi/GLM) не видят saga MCP-инструменты | Пункт 1 плана — конфигурация MCP в шаблоне; без неё перенос не начинать |
| Два «диспетчера» в одной системе (движковый и Herdr) | Жёсткое разделение режимов: Herdr-координатор — только tracker/epic-режим; factory LifecycleRun стартует исключительно через gateway (`factory.mjs`), Закон 7 не трогаем |
| Событийная модель Herdr ≠ блокирующее ожидание: пропуск уведомления | Координатор при пробуждении всегда перепроверяет `task_list`/`worker_health`; уведомление — триггер, а не истина |
| Рассинхрон zombie-политики (herdr-терминал умер, а фенс жив) | Authority остаётся `worker_health`/supervision Saga; `hc ls` — только ранний сигнал оператору |
| Дрейф инструкций координатора | Правила цикла держать в шаблоне Herdr, а Saga-скилл не редактировать параллельно (один источник после архивации) |
| Потеря «параллельности одним сообщением» | `hc run --bg` нескольких детей до завершения хода — параллельность сохраняется, распределение задач по-прежнему через атомарный `worker_next` |

---

## 5. Статус переноса (ветка `saga6`)

Перенос выполняется в ветке `saga6` (от `master`, HEAD `9ff3b760`):

1. ✅ Ветка создана; `skills/saga-dispatch/` перемещён в
   `skills-archived/saga-dispatch/` (git mv, история сохранена).
2. `herdr/saga-coordinator.template.md` — role-промпт координатора Herdr
   (алгоритм скилла без Agent-механики: `hc run --bg --parent`, herdr-notify,
   `hc read`, перепроверка `task_list`/`worker_health` при каждом пробуждении).
3. `herdr/README.md` — инструкция по установке шаблона, precondition
   (saga-MCP у worker-шаблона), план пилота, риски.
4. README.md / README.ru.md — пометки архивации вместо активных упоминаний.
5. Factory-код, MCP-поверхность, supervision — не затронуты (проверяется
   diff'ом ветки: только `skills-archived/`, `herdr/`, README, ANALYSIS).

Установку шаблона в `%APPDATA%\herdr-core\templates` и
`C:\ai\src\herdr-templates` выполняет владелец вручную после приёмки ветки
(репозиторий — канонический источник).

## 6. Резюме

**Кандидат на перенос в Herdr — роль «координатор/диспетчер агентного уровня»
(`skills/saga-dispatch`, в ветке saga6 — `skills-archived/saga-dispatch`).**

Это единственная роль, у которой все три критерия выполнены одновременно:
она дублирует готовый режим координатора Herdr (дерево агентов `hc run/send/read`,
`--parent/--outlive-parent`, herdr-notify вместо блокирующих ожиданий), она не
связана с ядром конвейера (prompt-скилл вне factory-рантайма, чей собственный
`dispatch-loop.ts` остаётся авторитетом), и её изъятие не затрагивает ни одного
закона завода — контракт сдачи материала (worker_done/product_submit), фенсы и
supervision остаются в Saga нетронутыми. Supervision, спавн factory-воркеров и
patrol отклонены: первые два слиты с durability-ядром, третий знает Saga-специфику,
которой у Herdr нет.
