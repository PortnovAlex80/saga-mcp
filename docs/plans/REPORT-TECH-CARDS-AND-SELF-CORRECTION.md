# Отчёт: технические карты и самоисправление

ТЗ: `docs/plans/SAGA-TECHNICAL-CARDS-AND-SELF-CORRECTION.md`. Ветка `feature/saga6-tech-cards`
(worktree `saga-mcp-6-cards`), база слияния с живой веткой — `b7378a12`. Ничего не отправлено
в удалённый репозиторий, живой завод, его БД и `dist` не тронуты, эпик оператора не запускался.

> Статус на коммит `8664480b` (раунд 2 агента B ещё не влит). Разделы, помеченные
> «⏳ B», заполняются после вливания.

## 1. Главный результат

Завод впервые довёл **реальный** OUTCOME_MAP от Formalization до исполненной целостной проверки
Development на сквозном прогоне: Discovery → Formalization → Development от «идеи на салфетке»,
с реальным сертификатом Formalization на входе Development, реальными коммитами и интеграцией,
с journey-командой, которую исполняет сам движок по замороженному дереву. Скриптуется только
вывод воркеров.

Доказано на реальном lifecycle (тесты в `tests/factory-e2e/whole-result-composition.test.mjs`):

| Доказательство | Заказ (ПО) | Маркетинговое исследование |
|---|---|---|
| Корректно интегрированный результат проходит | ✅ `verified` | ✅ `verified` |
| Ревьюер находит пропущенный handoff (синтаксически полная карта) → pass 2 наследует материалы → исправление → `verified` | ✅ | ✅ |
| План без владельца сборки / без поставщика handoff / владелец без зависимости — отказ по имени | ✅ | ✅ |
| Потерянная между цехами карта → остановка по имени, ничего не планируется | ✅ | ✅ |
| Разрозненный результат (компоненты верны по отдельности, journey падает) **завершается** отказом с владельцем | ⏳ B | ⏳ B |
| Возврат к столу Formalization по позднему провалу → ревизия → replay → `verified` | ⏳ B | ⏳ B |

## 2. Реализовано

### 2.1 Контракт состава — `factory.outcome-map.v1` (артефакт цеха Formalization)

`OUTCOME_MAP` создаётся на `model-use-cases` и завершается преемником на
`define-acceptance-contract`: для каждого результата — источник (артефакт + якорь + формулировка),
бенефициар, старт (триггер, авторизованные входы, допущения), шаги (что требует шаг и кто
поставщик: `authorized` или `supplied` от `supplierStepKey`; что производит), финиш (наблюдаемое,
фальсификаторы), целостная проверка (`entry`, `setup`, `criticalHandoffs`, `expectedEnd`) и
атомарные критерии. `validateOutcomeMap` разрешает ссылки и доказывает достижимость (неподвижная
точка; цикл легитимен только при входе). Семантика остаётся за независимым ревьюером.

### 2.2 Professional operations по столам

| Стол | Добавленные операции |
|---|---|
| Discovery (3.1.0) | целостный пример от стартовой позиции пользователя; `clarify` сохраняет вопрос и блокирует зависимые обязательства; readiness сравнивает пример с запросом |
| saga-product (1.1.0) | таблица результатов с источником |
| saga-analyst | обход результата вперёд; UC по intent (не 1-FR→1-UC); происхождение предусловий; handoffs; реконструкция и сравнение; типированная отправка outcome map; карта-преемник на acceptance |
| saga-reconciler | сверка композиции; запрос исправления владельцу |
| requirements / architecture reviewer | реконструкция без утверждения автора; контрпример на результат; решение по каждому результату (`outcome_decisions`: `reconstructable` / `missing-link` + владелец + первый неподкреплённый переход) |
| saga-architect | путь через компоненты; поставщики handoff; поверхность интеграции и её владелец |
| saga-scenario-analyst (1.8.0) | обход принятого целого против дизайна; шаги через несколько UC; `outcomeKey`, `handoffKeys` |
| saga-planner | ответственность за handoff (`suppliesHandoffKeys`), владелец сборки (`assemblesOutcomeKeys`), целостные проверки (`verification.outcome`) |
| saga-planning-reviewer | попытаться достичь каждый результат только предлагаемыми задачами; решение на каждый результат |
| saga-worker / saga-verifier | результат, входы, потребители; фиксация transfers / наблюдений / расхождений |
| Ревизия Formalization (solution-formalization-revision@1.0.0) | вход на самый ранний узел-владелец; warm start от точной принятой ревизии каждого стола суффикса; рекордер findings в ревью; resolve-on-acceptance; ledger-граница на freeze; пять ревизионных трекеров |
| Трекеры (C) | `(workplace, node, role, subject digest)`: ревьюер не наследует трекер автора; смена субъекта не наследует одобрение |

`assistance.ts` обоих пакетов — упорядоченные операции на узел вместо «produce the artifacts».

### 2.3 Механизмы возврата

- Ledger исправлений (`src/app/correction-ledger.ts`, таблицы `factory_correction_*`):
  append-only findings с владельцем (stage + node), резолюции, цепочки по lineage заказа
  (лимит 5 проходов), вопросы человеку (ответ один раз), авторизация по `factory_order_runs`.
- Continuation-ревизия (`src/app/factory-revision-continuation.ts`): префикс принятых стадий,
  авторизация, суффикс со stage override, публикация дочернего запуска один раз.
- Композиция трекера объявляет маршруты: `solution-formalization →
  solution-formalization-revision@1.0.0` (`revisionRequest ← $.continuation.externalBaseline.revision`),
  `solution-development → 1.8.0` (`correctionChain`). Движок читает только объявление.
- CLI: `node scripts/factory.mjs revise` (проверка на копии, ответы на вопросы, hand-off).

### 2.4 Правила состава в Development 1.8.0 (уровень цеха)

- Конкретный источник покрытия: PRD-обязательства (`PRD-<id>:success-<n>`) и UC связываются с
  результатами карты; широкое пересечение больше не закрывает обязательство.
- Сборка результата: ровно один обязательный владелец на результат (его scopes покрывают entry),
  ровно один поставщик на критический handoff, владелец транзитивно зависит от поставщиков,
  ровно одна целостная проверка на результат.
- Settlement: `verified` только при принятом evidence точного кандидата **и** прошедшей исполненной
  journey-квитанции на каждый результат; отсутствие/устаревание → `blocked` с владельцем.

## 3. Исправлено (дефекты из проверки оператора)

| # | Дефект | Исправление |
|---|---|---|
| A | OUTCOME_MAP не доходил: Development читал `bundle.outcomeMap`, Formalization пишет `contract.outcomeMap` → молчаливый legacy-fallback, целостная проверка не появлялась | `readAcceptedCoverage` читает реальный сертификат и JOIN с ProcessRun писавшего модуля; e2e подтверждает путь конец-в-конец (`66ca88d3`) |
| B | Отсутствующая обязательная карта молча отключает целостную проверку | Контракт от formalization ≥ 1.1.0 без карты — именованный отказ baseline; выдуманные формы (bundle-only / reference-only) отклоняются по имени; legacy-толерантность только для < 1.1.0 (T02 +4 теста). ⏳ B: часть B на уровне evidence (transfers) |
| C | Целостная проверка не учитывает каждый обязательный handoff | План: поставщик каждого критического handoff обязателен (e2e `no-handoff-supplier`). ⏳ B: evidence с пустыми transfers не удовлетворяет результат с handoff |
| D | Приоритет `??`/`?:` в `GAP_OWNER_NODE` | Табличный lookup в скобках + регрессионный тест (A, `5f926b13`) |
| E | Рассогласование версий 1.8.0 / 1.9.0 | Только 1.8.0; версии не поднимаются ради отложенных расширений движка |
| F | Сохранность материалов | Принятые артефакты, ревизии, трекеры и локальный ремонт сохранены: pass 2 наследует предыдущую карту, план и точный продукт ревью (e2e `review-catches-missing-handoff`) |
| G | Найдено e2e: упавший journey зацикливал `certify-product-readiness` (91 ремонт за 240 циклов) | ⏳ B: негативный вердикт проверки — успешная проверка; маршрут к владельцу-производителю через `failureOwnership: 'upstream'` → settlement → `rework-required` |
| H | Найдено e2e: решение ревью без обязательного решения по результату — вечный цикл (missing-link в Formalization) | Устранено на уровне фикстуры (скриптованный ревьюер решает по реальным результатам); см. риск 7.3 |

## 4. Не завершено / не доказано

- ⏳ B: 4 негативных e2e (disconnected / asserted-pass × заказ / исследование) — снимаются skip
  после фикса маршрута; сегодня skip с указанием причины.
- ⏳ B: T06/T07 — сквозной возврат по позднему провалу. Модуль ревизии, маршруты и harness
  (`revision-return-drive.mjs`) готовы; родительский прогон останавливается на
  `clarification-required` «Baseline revision required in Formalization», но findings ещё не
  записывается (рекордер на Development-stop — зона B).
- T11 (согласование доски после материализации) — отложен по коррекции объёма оператора.
- Независимый ревьюер-агент (фаза 5) — не запускался (см. риски).
- `use-case` / `product` владельцы `missing-link` в planning-ревью: ядро маршрутизирует как
  baseline-stop, но общий review-провайдер (`routePlanningDefects`) пропускает к ядру только
  `scenario-map` / `architecture` / `srs-contract` / `requirements` / `acceptance` — несогласованность,
  e2e-сценарий возврата использует владельца `acceptance`. Кандидат на правило уровня цеха.

## 5. Уже сделанные изменения generic engine (не откатываются)

| Файл | +/− | Что |
|---|---|---|
| `src/app/correction-ledger.ts` | +413 | ledger исправлений (новый) |
| `src/app/factory-revision-continuation.ts` | +276 | continuation-ревизия и hand-off (новый) |
| `src/process-modules/application/outcome-map-contract.ts` | +480 | общий контракт состава (доменно-нейтральный; общий для двух цехов) |
| `src/process-modules/application/review-verdict-check-provider.ts` | +184/−12 | необязательные `outcome_decisions` в вердикте; параметры `requireOutcomeDecisions` / `routePlanningDefects` / `routeBaselineDefects`; общие tri-state читатели ключей результатов |
| `src/process-modules/application/pinned-workspace-materializer.ts` | +144/−4 | трекер на `(workplace, node, role, subject digest)` |
| `src/schema.ts` | +119 | таблицы ledger + триггеры неизменности |
| `src/orchestrate-cli.ts` | +65/−1 | hook hand-off после терминального прогона; читает `correction.revisionStageOverrides` |
| `src/process-modules/application/wire-submission-validation.ts` | +38/−22 | списки версий закреплённых модулей |
| `src/process-modules/application/workshop-capability-manifest.ts` | +17 | объявленные capabilities цехов |
| `src/process-modules/lifecycles/product-delivery-module-contracts.ts` | +10/−3 | версии 3.1.0 / 1.1.0 / 1.8.0 |
| `src/tools/artifacts.ts`, `src/app/composition-root.ts` | +2/−1 | тип `OUTCOME_MAP`; точка композиции |

Итого область движка: 12 файлов, +1 748 / −45. Ни один механизм не содержит профессиональной
семантики: ledger и continuation — машина состояния, контракт состава — доменно-нейтрален
(доказан не-софтверным примером).

## 6. Отложенные расширения движка (не сделаны, требуют архитектурного решения)

1. T11 — согласование доски после материализации (change set против родительского sealed graph).
2. `correctionRouting` в определении процесса (таблица §7.1 ТЗ) — сегодня маршруты объявлены в
   композиции (`correction.revisionStageOverrides`) и в конфигурации check-plan цеха.
3. Бюджет ремонта считает **различные** отклонённые candidate sets; candidate sets контентно-адресные,
   поэтому стол, подающий идентичный продукт, остаётся на 1 попытке навсегда — ADR-075 epochs /
   total cap 30 не срабатывают (доказано e2e: 91 ремонт, 0 ROLLOVER, `rejected = 1`).
4. Общий review-провайдер: список владельцев, которых гейт пропускает к ядру маршрутизации,
   задан в движке (`routePlanningDefects`), а не в конфигурации цеха (см. 4).

## 7. Тесты и риски

### 7.1 Команды и счётчики (на `8664480b`)

| Набор | Команда | Результат |
|---|---|---|
| Архитектура | `npx tsc && node --test "tests/architecture/*.test.mjs"` | 223 / 223 |
| Модули | `node --test "tests/modules/**/*.test.mjs"` | 126 / 126 |
| Приложение, контракты, тех-карты | `node --test "tests/app/*.test.mjs" "tests/factory-contract/*.test.mjs" "tests/tech-cards/*.test.mjs"` | 167: 165 pass, 2 fail (предсуществующие) |
| process-modules | `node tools/run-process-module-tests.mjs all` | 470: 468 pass, 2 fail (предсуществующие) |
| factory-e2e | `node --test "tests/factory-e2e/*.test.mjs"` | 31: 27 pass, 4 skipped (⏳ B) |
| factory-model | `node --test "tests/factory-model/*.test.mjs"` | 3 / 3 |
| dispatcher-race | `node tests/dispatcher-race/{run,assign-race,isolation}.mjs` | run ✅, isolation ✅, assign-race 1 падение под нагрузкой (DDL-гонка в сетапе теста, `semantic_digest`, не эта ветка), 3/3 при повторе |
| factory-temporal | `node --test --test-concurrency=1 "tests/factory-temporal/*.test.mjs"` | не завершён: CLI-тесты используют тот же устаревший сценарий (см. 7.2) |

### 7.2 Предсуществующие красные (не вызваны этой работой)

- `tests/factory-contract/golden-path.test.mjs`, `parallel-git-desk.test.mjs` — сценарий
  закреплён за `discovery@3.0.2 / formalization@1.0.0 / development@1.6.0`; устарел с коммита
  оператора `ae560cc2` (bump 1.7.0 без обновления сценария). То же для CLI-тестов `factory-temporal`.
- process-modules #91 (managed continuation), #277 (Development output canonical).
- W9-03 author-crash — флейк только под параллельной нагрузкой.

### 7.3 Риски

1. Маршрут упавшего journey (G) — чинится B; без него завод обнаруживает дефект целого, но не
   завершается.
2. Бюджет ремонта (6.3) — движок не менялся; при правильном маршруте перезапусков нет вообще.
3. Ревьюер, детерминированно подающий вердикт без обязательного решения по результату, уходит в
   ремонт ревьюера без завершения (наблюдалось до исправления фикстуры) — тот же класс, что 6.3.
4. `factory_contract`/`factory-temporal` CLI-покрытие (replay-капсулы, переходы) остаётся без
   зелёного прогона до порта сценария на текущие версии.
5. Версии пакетов не поднимались ради отложенных расширений; совместимость старых закреплённых
   заказов не проверялась на живых данных.

## 8. Покрытие T01–T16

| ID | Тест | Статус |
|---|---|---|
| T01, T03 | `tests/process-modules/formalization-outcome-composition.test.mjs`, `outcome-map-contract.test.mjs` | ✅ unit |
| T02 | `tests/modules/development/scenario-coverage-specific-source.test.mjs` (10) | ✅ unit |
| T04 | `tests/process-modules/pinned-workspace-role-tracking.test.mjs` | ✅ unit |
| T05 | `tests/factory-e2e/development-planning.test.mjs` (8 режимов, реальная база Formalization) | ✅ e2e |
| T06, T07 | `tests/factory-e2e/revision-return-drive.mjs` + `tests/app/{factory-revision-continuation,operator-revise-correction}.test.mjs` | ⏳ B (сквозной возврат) / ✅ механизм |
| T08 | `tests/modules/development/task-graph-assembly-owner.test.mjs` + e2e `no-assembly-owner` | ✅ |
| T09 | `tests/process-modules/development-settlement-whole-result.test.mjs` + e2e `connected` | ✅ / ⏳ B (disconnected) |
| T10 | e2e `whole-result-composition` research (4 режима) | ✅ e2e |
| T11 | — | отложено |
| T12 | `tests/app/correction-redelivery.test.mjs` | ✅ |
| T13 | `tests/modules/development/planning-review-route.test.mjs` | ✅ маршрут / ⏳ B (бюджет из цепочки) |
| T14 | `tests/app/correction-target-validation.test.mjs` | ✅ |
| T15 | `tests/architecture/correction-routing-matrix.test.mjs`, `correction-routes-declared.test.mjs` | ✅ |
| T16 | `tests/architecture/package-version-pinning.test.mjs` | ✅ |

## 9. Сквозной трасс с реальными ссылками (e2e `review-catches-missing-handoff`, заказ)

Материалы Formalization: PRD `artifact 2` (hash `6c65205bbcaf…`), UC-1 `7`, UC-2 `8`, первая карта
`OUTCOME_MAP-1` `9` (`fb651281d3b9…`), AC-1 `10`, AC-2 `11`, карта-преемник `OUTCOME-MAP-2` `12`
(`9606c2d2e561…`), SRS `13`. Development run 3.

| Шаг | Задача | Workplace | Кандидат / решение |
|---|---|---|---|
| Анализ сценариев, pass 1 (дефект: handoff не объявлен) | 13 | `development-scenario-analysis/pass-1` | author `candidate-set/3/…/pass-1/ef59b8f6ec96…`; гейт final accepted (receipt `810fe5da2521…`) |
| План, pass 1 | 14 | `development-plan-task-graph/pass-1` | author `…/pass-1/0ca003c086d9…` |
| Ревью, pass 1: `missing-link`, владелец `scenario-map` | 15 | то же | reviewer `…/pass-1/ea7e108be891…` subject `…/0ca003c086d9…`; продукт `factory.review-verdict.v1` `5014a50e83c7…`; гейт final accepted (verdict валиден), ядро → scenario-revision |
| Анализ сценариев, pass 2 (получил previousScenarioMap + findings) | 16 | `…/pass-2` | author `…/pass-2/c5f05578e32b…`; карта `eb3c19dbad9f…` |
| План, pass 2 (получил previousPlan + reviewProductRef) | 17 | `…/pass-2` | author `…/pass-2/a416f88eb8cc…` |
| Ревью, pass 2: approved | 18 | `…/pass-2` | reviewer `…/pass-2/16a4b9ea79ea…`; вердикт `99fd5e9ff465…`; граф `development.task-graph` `63fb6a435c86…` |
| Реализация AC-1 / AC-2 | 19 / 20 | `development-implementation/{64e7050f…,e07d39143…}` | results `44820a3c6f42…` / `b4e4091178ec…`; ревью `7d61a47d30bf…` / `6d0993e70400…` |
| Freeze / readiness | 23 | `development-readiness-certification/singleton` | integrated source `8e45a0815677…`; манифест `4f4742e94163…`; квитанции `factory.local-runnability.v1` passed (`a2ac6ecb2e14…:1`), `factory.development-journey.v1` passed (`a2ac6ecb2e14…:2`); кандидат `a9b312535a46…` |
| Целостная проверка | 24 | `development-outcome-verification/7e8a1844d994…` | evidence `60d48b61996d…` (transfer `normalized-order` observed) |
| Проверки критериев | 25 / 26 | `development-verification/{f5a985ea…,73b19ad42…}` | `90007da61923…` / `ddfdbb9cc600…` |
| Settlement | — | — | сертификат `16cb93a78313…` `verified` |

Предыдущий материал остаётся читаемым: продукты pass 1 (`8374d8339425…`, `94be2600b267…`,
`5014a50e83c7…`) запечатаны и переданы в pass 2 как `previousScenarioMap` / `previousPlan` /
`reviewProductRef`; преемник редактируем — новые продукты pass 2 имеют собственные ссылки.

## 10. Данные живого прогона 2 (заказ «Elite», проект 8, lifecycle 5)

`completed / runnable-local` 2027-01-01 16:37 (HEAD `038b749`). Смоук-тест руками: игровой цикл
работает (торговля, полёт, бой, прыжок, стыковка); дефекты баланса, которые не поймал ни один гейт:
смертельная волна через ~25 с, экономика топлива. Эти наблюдения — мотивация T06/T07 (поздний
провал должен возвращаться владельцу), а не следствие этой ветки.
