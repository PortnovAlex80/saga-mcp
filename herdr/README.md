# herdr/ — роли Saga в дереве агентов Herdr

Дата: 2026-12-31 · База: `ANALYSIS-HERDR-ROLE.md`, `C:/ai/docs/Herdr/README.md`,
`docs/architecture/decisions/076-herdr-worker-provider.md`.

Состав папки (репозиторий — канонический источник; установку копий в
`%APPDATA%\herdr-core\templates\` и `C:/ai/src/herdr-templates/` делает только
владелец):

| Файл | Роль |
|---|---|
| `nano-hard-worker.template.md` | локальный HARD-воркер (Nano) — Mistral Vibe на Nano, `--approval-policy auto-approve` |

Архив (`archived/`): `saga-coordinator.template.md`, `saga-worker-herdr.template.md` —
исторические шаблоны эпохи разработки провайдера; не устанавливаются. Фабричных
«брендированных» воркеров больше нет: шаблон — только команда запуска (тело пустое,
правило оператора 2027-01-02), работу воркеру задаёт контракт стола.

Два разных применения Herdr, которые не надо путать:

- **A. Провайдер воркеров завода** (`SAGA_WORKER_PROVIDER=herdr`) — движок
  saga-mcp-6 сам нанимает воркеров через `hc run`; фенсы, supervision и
  контракт сдачи материала не меняются. Единственный путь LLM-вызова заводом
  при этом переключателе — `hc run`.
- **B. Координатор tracker/epic-режима** (`saga-coordinator`) — роль 9 из
  ANALYSIS, промпт-роль в Herdr; ядро конвейера не трогает.

---

## A. Провайдер воркеров завода (`SAGA_WORKER_PROVIDER=herdr`)

### Что переключается

Завод имеет ровно одну точку спавна (`composition-root` → `WorkerExecutorFactory`).
Переключатель выбирает физический рантайм воркера в этой точке — и больше ничего:

| | `claude` (default) | `herdr` |
|---|---|---|
| Запуск | `spawn(claude -p … --bare --mcp-config <per-execution>)`, промпт на stdin | `hc.exe run --bg --json --outlive-parent --name saga-w-<id> --cwd <desk> <template> "<task>"` |
| Промпт | `buildPrompt` (stdin) | **тот же** `buildPrompt` — в файл `<logRoot>/<run>/task-<id>-<worker>.prompt.md`; в терминал печатается однострочная задача-«паспортина» к файлу |
| Идентичность MCP | env `SAGA_MANAGED_EXECUTION=1 SAGA_EXECUTION_ID…` в `--mcp-config` | **привязка по древу процессов** (см. ниже) |
| Фенс исполнения | pid claude + birth-token | **pid главного процесса терминала Herdr (`sh -c "<template command>"`) + birth-token** |
| «close event» | событие ОС | наблюдение `hc get <name> --json` каждые 3 с |
| Контракт сдачи | `worker_done` / `worker_ask_need` через MCP | тот же |

`'claude'` — прежнее поведение байт-в-байт: кодовые пути claude-раннера не
меняются, переключатель лишь выбирает провайдера в общей точке. Неизвестное
значение — ошибка компоновки `WORKER_PROVIDER_INVALID` (fail closed, без
молчаливого отката на claude: завод, который считает, что не тратит облачный
бюджет, не должен тихо спавнить claude).

Выбор замораживается в `execution_context.executor_kind = 'herdr-agent'` при
claim (тот же механизм, что `claude-cli`): спавн, supervision и провенанс
читают одно значение. Файл маршрутизации (`factory-execution-routes.json`)
по-прежнему отвечает только за provider/model/effort — `herdr-agent` нельзя
записать в политику маршрутов.

### Как включить

```powershell
$env:SAGA_WORKER_PROVIDER = "herdr"      # до запуска движка (factory.mjs / POST /api/factory/start)
$env:SAGA_HERDR_WORKER_TEMPLATE = "nano-hard-worker"   # default (решение владельца 31.12.2026)
```

Настройки (читаются один раз при компоновке, в рантайме env не читается):

| Переключатель | Default | Смысл |
|---|---|---|
| `SAGA_WORKER_PROVIDER` | `claude` | `claude` \| `herdr` |
| `SAGA_HERDR_HC_PATH` | `hc.exe` / `hc` | путь к `hc` |
| `SAGA_HERDR_WORKER_TEMPLATE` | `nano-hard-worker` | шаблон Herdr, запускающий агента |
| `SAGA_HERDR_RUN_FLAGS` | — | доп. флаги `hc run` (напр. `--no-parent --no-notify`) |
| `SAGA_HERDR_WORKER_POLL_MS` | `3000` | период наблюдения `hc get` |
| `SAGA_HERDR_WORKER_PROGRESS_THROTTLE_MS` | `30000` | троттл `progress_at` пока агент `working` |
| `SAGA_HERDR_WORKER_SETTLE_MS` | `20000` | покой после принятого `worker_done` для агента без status-отчёта |
| `SAGA_HERDR_WORKER_BLOCKED_MS` | `600000` | сколько ждать агента, вставшего на permission-промпт |
| `SAGA_HERDR_WORKER_NUDGE_AFTER_MS` | `15000` | когда жать Enter, если задача вставлена, но не отправлена |
| `SAGA_HERDR_WORKER_KEEP_TERMINALS` | `0` | `1` — не закрывать терминалы и после чистого завершения |

### Механика

1. **Резервирование до спавна** — как и раньше: `assignTask` атомарно
   клеймит карточку, ставит фенс и вставляет `worker_executions` (`reserved`)
   с заморожённым контекстом. Воркер никогда не ищет работу сам: в его задаче
   указаны `task_id`, `worker_id`, `execution_id`; `worker_next` запрещён
   контрактом (а серверно отвергается для исполнителя, уже держащего карточку).
2. **Запуск.** `hc run --bg --json --outlive-parent --name saga-w-<short>
   --cwd <desk> <template> "<task>"`. Ошибка `hc` (нет бинарника, шаблон не
   установлен, имя занято) → **`spawn_failed` + пауза для человека** — та же
   политика, что и для неродившегося claude: повтор того же спавна упадёт так же.
   Терминал, умерший до фенца (pre-command шаблона отказал: «Nano NOT raised»),
   — тоже `spawn_failed`, с хвостом транскрипта в причине.
3. **Фенс.** Сразу после `hc run` движок читает `hc get <name> --json`: pid
   главного процесса терминала и его OS birth-token (CIM CreationDate)
   записываются в `worker_executions` (`markRunning`), имя/адрес терминала — в
   `metadata.$.herdr_terminal`. Дальше **весь существующий supervision работает
   без правок**: `process.kill(pid,0)`, сверка birth-token, `taskkill /T`,
   защита от подмены pid, stuck-policy, lease/renew/reaper. Прочность не
   ослаблена: движок никогда не опирался на родство ОС-процессов для
   durability — только на lease и фенс.
4. **Идентичность MCP — по древу процессов, не по env.** MCP-сервер saga
   воркер запускает из **пользовательской конфигурации агента** (Vibe:
   `~/.vibe/config.toml`; Pi: `~/.pi/agent/mcp.json`), общей для всех сессий
   машины; оба агента порождают MCP-детей со своим окружением (проверено:
   `HC_TERMINAL_ID` до ребёнка не доходит, Pi с `env`-блоком вообще заменяет
   окружение). Поэтому сервер `dist/index.js` при первом же запросе, если
   env не задаёт режим, ищет активное исполнение `herdr-agent`, чей pid —
   **предок** процесса сервера, с совпадающим birth-token, и, найдя,
   устанавливает себе те же `SAGA_MANAGED_EXECUTION=1 / SAGA_EXECUTION_ID /
   SAGA_TASK_ID / SAGA_WORKER_ID`, что claude-раннер прописывает своему
   ребёнку. Далее всё без изменений: authority-gateway по
   `allowed_saga_tools`, провенанс `product_submit`/`artifact_create`,
   закрытие материальной власти после `worker_done`. Нет привязки — сервер
   остаётся unmanaged, и `product_submit` падает с существующей ошибкой
   `MANAGED_NODE_SUBMISSION_REQUIRES_MANAGED_EXECUTION` (fail closed).
   Владельческие интерактивные сессии ничего не платят: пока нет активных
   `herdr-agent`-исполнений, ОС не опрашивается вовсе.
5. **Завершение.** Классификация та же, что у close-handler claude: решает
   **долговечный принятый `worker_done`**, а не код выхода агента. Сигналы:
   терминал `finished` (краш агента, отказ pre-command, `stop()`);
   `status.state=done` (ход окончен — Pi и Vibe самоотчитываются через OSC)
   стабильный два опроса; агент без status-отчёта — только после принятого
   `worker_done` и покоя `settleMs`; `blocked` (permission-промпт) — не дольше
   `blockedMs`, затем `lost` с причиной в heartbeat (`BLOCKED`). Без
   `worker_done` → `recoverAssignment({spawnFailure:false})` → `lost`,
   Workplace в repair_wait, бюджет ремонта по ADR-075.
6. **Терминалы.** После чистого завершения (`worker_done` принят /
   changes_requested) терминал закрывается и убирается (`hc kill`, `hc rm`);
   после провала — **остаётся** для осмотра (`hc read saga-w-<id>`,
   `hc get`). Транскрипт дописывается в `<logRoot>/<run>/task-<id>-<worker>.log`.
   `--outlive-parent`: воркер переживает движок; его `worker_done` ляжет
   долговечно, а supervision при рестарте движка разберётся с исполнением по
   lease/pid как с любым другим.

### Precondition

- `hc.exe` доступен (`%LOCALAPPDATA%\Programs\herdr-core\hc.exe`), сервер
  Herdr запущен (`hc ls`).
- Шаблон установлен в `%APPDATA%\herdr-core\templates\` и синхронизирован в
  `C:/ai/src/herdr-templates/`.
- В конфигурации агента зарегистрирован MCP-сервер **`saga`** (`dist/index.js`
  с `DB_PATH`, `SAGA_PRODUCT_LIFECYCLE_COMPOSITION`,
  `SAGA_FACTORY_CHECKPOINT_STORE` — те же значения, что у движка).
- Модель шаблона поднята (Nano — обе GPU; `nano-quiet-turbo.py` только
  проверяет готовность и ничего не поднимает, когда модель уже стоит).

### Шаблон воркера (просто команда запуска; тело шаблона пустое — правило оператора 2027-01-02)

Решение владельца: herdr-провайдер по умолчанию запускает **Mistral Vibe на
Nano** через шаблон `nano-hard-worker`. Проверено в Vibe-сессии (31.12.2026):

- Herdr подаёт задачу первым сообщением
  `<hc from=… reach=…>` + тело шаблона + задача; если агент ещё не готов
  (pre-command шаблона), сообщение вставляется, но не отправляется
  (`first_message.sent=true, started=false`) — движок проверяет это и жмёт
  Enter (`hc keys <t> enter`, до трёх раз);
- Herdr отдаёт статус Vibe: `idle → working → done`, `blocked` с
  `kind=permission`; pid главного процесса — обёртка `sh -c`;
- MCP-инструменты в Vibe лежат в группе `mcp_saga` и вызываются через
  `search_tool_functions` → `run_typescript`
  (`await tools.mcp_saga.worker_done({...})`), а не как `mcp__saga__*`;
  задача-паспортина говорит об этом прямо;
- **`nano-hard-worker` запускает Vibe с политикой `accept-edits`** (default
  конфигурации): первый же bash-вызов встаёт на permission-промпт. Для
  фабричного воркера это значит `blocked` → через `SAGA_HERDR_WORKER_BLOCKED_MS`
  `lost` и повтор до исчерпания бюджета. Поэтому рекомендуется шаблон
  **`saga-worker-nano`** (та же модель/рантайм + `--approval-policy
  auto-approve` + контракт воркера): установите его и поставьте
  `SAGA_HERDR_WORKER_TEMPLATE=glm-regular-worker`, либо добавьте
  `--approval-policy auto-approve` в command самого `nano-hard-worker`.
- `saga-worker-herdr` (Pi на Nano) — альтернатива; там инструменты видны как
  `mcp__saga__*`, привязка идентичности та же (по древу процессов), настройки
  MCP Pi менять не нужно.

### Известные ограничения

- Операторский soft-stop убивает по pid: для herdr-исполнений это `taskkill
  /T` обёртки терминала (закрывает и агента); сам терминал Herdr остаётся в
  списке «finished» до `hc rm`.
- Движок, перезапущенный позже, чем через lease TTL (5 мин), видит
  пережившего воркера как orphan с истёкшим lease и поступает с ним так же,
  как с пережившим claude-процессом (TERMINATE после сверки birth-token):
  карточка вернётся в очередь, а ответ воркера будет отвергнут фенсом.
- Enforcement `allowed_saga_tools` у herdr-воркера — runtime (как у claude)
  только после успешной привязки; непривязавшийся сервер unmanaged и
  `product_submit` отклоняет (fail closed).
- `progress_at` обновляется, пока агент самоотчитывается `working` (у claude —
  по потоку stdout). Агент, зависший внутри инструментального вызова, но
  продолжающий отчитываться `working`, не ловится stuck-policy по тишине — его ограничивают
  собственные таймауты инструментов агента (у Vibe/bash они есть), а не
  `STUCK_SILENCE_MS`. Подделывать «прогресс» по счётчику `turn` нельзя: весь
  фабричный цикл — один turn агента.

---

## B. Координатор tracker/epic-режима (`saga-coordinator`)

Переносимый кандидат — роль 9 из ANALYSIS: «координатор/диспетчер агентного
уровня» (`skills/saga-dispatch` + dispatch-часть `agents/saga-planner.md`).
Дублирует режим координатора Herdr, с ядром конвейера Saga не связана
(prompt-скилл вне factory-рантайма), изъятие не затрагивает ни один закон
завода.

### Что забирает Herdr

- **Цикл координации tracker/epic-режима**: раунды запуска воркеров, ожидание
  завершений, сбор результатов, критерий остановки «очередь пуста», реакция на
  терминальные не-результаты.
- **Механика запуска**: `hc run --bg --parent <координатор>
  --outlive-parent --name dev-{round}-{i} <worker-шаблон> "<границы работы,
  файлы, критерии, GPU-ограничения>"`, затем завершение хода; уведомления —
  herdr-notify (`LEAF_OK` → `[REPORT_PARENT]`), чтение — `hc read`.
  `hc wait` не используется.
- **Эскалация человеку**: координатор сообщает о needs-human/zombie в отчёте
  оператору (политика «не авто-переопределять» сохраняется).

### Что остаётся в Saga (без изменений)

- Всё ядро конвейера: домен, исполнители, lifecycle, 6 обязательств, гейты.
- `composition-root` + `dispatch-loop.ts` + `orchestrate-cli.ts` —
  factory-режим по-прежнему сам нанимает воркеров и держит supervision.
- Supervision/watchman, stuck-policy, atomic-release — durability-слой.
- MCP-поверхность воркера — контракт сдачи материала не меняется; воркеры
  продолжают сдавать работу через `worker_done` / `worker_ask_need`.
- Трекинг/проекции, доска, CGAD, patrol, gateway.

Режимы строго разделены: Herdr-координатор работает только в tracker/epic-режиме;
factory LifecycleRun стартует исключительно через gateway (`factory.mjs`),
Закон 7 (single spawn-point) не затрагивается.

### Установка шаблона (делает только владелец)

1. Скопировать `saga-coordinator.template.md` →
   `%APPDATA%\herdr-core\templates\saga-coordinator.md`;
   `saga-worker-nano.template.md` → `…\templates\saga-worker-nano.md`;
   `saga-worker-herdr.template.md` → `…\templates\saga-worker-herdr.md`.
2. Синхронировать те же копии в `C:/ai/src/herdr-templates/` (исходники
   шаблонов, читаемые лаунчером).
3. Роль на GLM — синхронизировать также копию в `~/.config/herdr-app/
   glm-roles/` (см. `C:/ai/docs/Herdr/README.md` §8).
4. Проверка без тарифа: `hc.exe ls --table`; запуск — через меню Herdr или
   `hc.exe run` с именем шаблона.

Шаблон координатора использует облачную модель GLM (Pi, zai, glm-5.3, thinking
max): локальные GPU и порты движков не занимаются. Обе папки шаблонов Herdr —
продакшн, запись в них только руками владельца.

### Precondition координатора

Worker-шаблон Herdr (`glm-regular-worker`, `nano-hard-worker` или
`glm-regular-worker`) должен иметь доступ к saga MCP-инструментам (`worker_next`,
`worker_done`, `worker_ask_need`, `worker_health`, `task_get`/`task_list` и др.).
Без этого воркер не возьмёт задачу — главный precondition: перенос не начинать.
Конфигурация MCP в шаблоне воркера — задача владельца.

### Пилот на одном эпике

1. Один некритичный epic: координатор — `saga-coordinator` в Herdr, 2–3
   воркера, раунды по алгоритму шаблона.
2. Сверить с эталоном:
   - вердикты `worker_done` фиксируются Saga (проверка `task_get`);
   - zombie ловится `worker_health` (in_progress + stale `assigned_to` > 30
     мин);
   - needs-human паркуется (`worker_ask_need` → `human_request`), цикл
     продолжается по остальным задачам;
   - дублей claim нет — `worker_next` остаётся атомарным, гонок не
     добавляется.
3. Паритет терминальных состояний: crash воркера виден и через `hc ls`
   (закрытый терминал), и через `worker_health`; уведомление herdr-notify
   может прийти на любой ответ — координатор обязан перепроверять очередь, а
   не доверять факту уведомления.
4. После подтверждения паритета — `skills/saga-dispatch/` архивируется или
   удаляется; в `agents/saga-planner.md` остаётся только планирование (без
   dispatch-цикла). Единственный источник правил цикла — шаблон
   `saga-coordinator` в Herdr. Factory-режим не затрагивается.

### Риски

| Риск | Митигация |
|---|---|
| Воркеры Herdr (Pi/Vibe) не видят saga MCP-инструменты | Precondition выше — конфигурация MCP в шаблоне воркера; без неё перенос не начинать |
| Два «диспетчера» в одной системе (движковый и Herdr) | Жёсткое разделение режимов: Herdr-координатор — только tracker/epic; factory LifecycleRun стартует исключительно через gateway (`factory.mjs`), Закон 7 не трогаем |
| Событийная модель Herdr ≠ блокирующее ожидание: пропуск уведомления | Координатор при пробуждении всегда перепроверяет `task_list`/`worker_health`; уведомление — триггер, а не истина |
| Рассинхрон zombie-политики (herdr-терминал умер, а фенс жив) | Authority остаётся `worker_health`/supervision Saga; `hc ls` — только ранний сигнал оператору |
| Дрейф инструкций координатора | Правила цикла держать в шаблоне Herdr, а Saga-скилл не редактировать параллельно (один источник после архивации) |
| Потеря «параллельности одним сообщением» | Несколько `hc run --bg` в одном ходе до завершения хода — параллельность сохраняется; распределение задач — через атомарный `worker_next` |
