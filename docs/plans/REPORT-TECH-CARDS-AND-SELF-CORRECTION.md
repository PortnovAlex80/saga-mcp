# Отчёт: технические карты и самоисправление

ТЗ: `docs/plans/SAGA-TECHNICAL-CARDS-AND-SELF-CORRECTION.md`. Ветка интеграции
`feature/saga6-tech-cards` (отправлена в `origin`), HEAD `0f13f7d7`; база ТЗ — `b7378a12`
(слияние с живой веткой). Живой завод, его БД и `dist` не тронуты, эпик оператора не
запускался, модельные вызовы не выполнялись.

Статус документа (финал): раунды A, B, C влиты в `f41ac3c9`; раунд 3 по ревью — агенты
J, K, X (§8.1–8.3) и возврат T06/T07 агента R (§8.4) — влиты к `0f13f7d7`; T06/T07 зелёные
на реальном lifecycle (§4.2); финальные счётчики — §9.1 (прогон лида на `0f13f7d7`).
Утверждения по коду проверены с указанием file:line: раунды A–C — на `f41ac3c9` (база
этой ветки), раунд 3 и возврат R — на `d8682a6c`/`0f13f7d7` (прочитаны через `git show`
из того же репозитория). Счётчики тестов помечены прогоном и коммитом, на которых они
получены (§9).

## 1. Главный результат

Завод впервые довёл **реальный** OUTCOME_MAP от Formalization до исполненной целостной
проверки Development на сквозном прогоне: Discovery → Formalization → Development от
«идеи на салфетке», с реальным сертификатом Formalization на входе Development, реальными
коммитами и интеграцией, с journey-командой, которую исполняет сам движок по замороженному
дереву (`verify-outcomes`, `development-process-module.ts:512`; провайдер
`development-journey-check-provider.ts`). Скриптуется только вывод воркеров.

Принцип оператора «негативная проверка — тоже завершённая проверка» реализован и удержан
в контрактах и маршрутах: три случая проверки целостного результата разведены (§2),
маршрут для каждого — терминальный или именованный отказ, ни один не зацикливается
(доказано e2e, §1.1).

### 1.1 Обязательные доказательства (ревью оператора №2)

| Требование | Статус | Где доказано |
|---|---|---|
| Отключённый (disconnected) результат не может пройти | ✅ e2e | `tests/factory-e2e/whole-result-composition-drive.mjs:140-163` — режимы `disconnected` и `asserted-pass` (заказ и исследование): `run.status='completed'`, `local_outcome='rework-required'`, вердикт `outcome-journey-failed`, владелец по ключу; skip сняты в `f41ac3c9`. Независимый adversarial-ревьюер (X, §8.3) нашёл два дополнительных пути сертификации отключённого результата как `verified` (V1 — классификация entry, V2 — fallback по потерянной карте) — оба закрыты (D1/D2), отказы подтверждены драйвами и пробами; `tests/factory-e2e/adversarial-review.test.mjs` (4 теста) |
| Интегрированный результат проходит | ✅ e2e | там же, режим `connected` (`:122-138`): `verified`, одна пройденная journey-квитанция на результат, observed transfer по каждому handoff |
| Отсутствующий владелец интеграции обнаруживается | ✅ e2e | там же, `:100-104` — режимы `no-assembly-owner` / `no-handoff-supplier` / `owner-ignores-supplier`: отказ по имени до материализации, граф не создаётся (`graph === undefined`) |
| Потерянная карта обнаруживается | ✅ e2e | там же, `:110-119` — режим `lost-map`: остановка `formalization-baseline: outcome map unreadable`, ничего не планируется |
| Ремонт сохраняет материалы | ✅ e2e | режим `review-catches-missing-handoff`: pass 2 наследует previousScenarioMap / previousPlan / reviewProductRef (§4.1); в возврате Formalization прежний sealed-контракт и authority head остаются на месте, finding резолвится против нового кандидата — T06/T07 зелёные на реальном lifecycle (§4.2: order exit 0 в 5 прогонах, research в 2) |
| Не-софтверный пример (маркетинговое исследование) работает | ✅ e2e | фикстура `research` (`composition-handlers.mjs:196-203,357`) — те же цеха, та же карта, тот же критический handoff «чистый датасет → сегментный анализ»; 6 режимов в `whole-result-composition.test.mjs:61-71` |

## 2. Реализовано

### 2.1 Три случая проверки целостного результата (маршруты)

| Случай | Условие | Маршрут | Где в коде |
|---|---|---|---|
| (i) исполнено и пройдено | journey-квитанция `passed` по каждому результату | settlement `verified` | `whole-result-composition-drive.mjs:122-138` |
| (ii) исполнено, продукт не прошёл | ровно одна journey-квитанция `failed` | **завершённая проверка с негативным вердиктом**: readiness passed, гейт готовности failed без ремонта (`repairs = 0`), верификаторы компонент не запускаются, ни автор готовности, ни верификатор не пере-dispatchаются; run terminates `rework-required ['outcome-journey-failed']`, rationale `Executed journey failed against the frozen tree for outcome(s) <keys>; owner: <assembly item key>` | settlement: `development-settlement-policy.ts:885-907`; помощники `assemblyOwnerKey` `:612-619`, `journeyFailedOutcomeKeys` `:623-625`; эскалация из readiness-состояния `sqlite-development-settlement-state.ts:528,539`; ассерты e2e `whole-result-composition-drive.mjs:140-163` |
| (iii) исполнить не удалось (техническая ошибка) | предмет не разрешён / секция malformed / сбой распаковки / программа не найдена | отделён от (ii) контрактом и провайдером 1.1.0 (раунд 3, агент J, влит в `d9348d65`): технический сбой → `error`-квитанция с диагностикой, ремонт — автор манифеста готовности; исполненный ненулевой exit или kill по таймауту → `failed` (случай (ii)) с ключом результата, командой и ограниченной (≤1000 символов) выдержкой stdout+stderr в диагностике `journey-outcome-failed` / `journey-outcome-timeout`. В 1.1.0 программа заранее пробируется через ту же оболочку (`where` на win32 / `command -v` на POSIX; для составных команд и шелл-билтинов — fail-open); not-found от оболочки (exit 126/127 POSIX, 9009 cmd.exe) — вторая линия классификации; `error`-квитанция никогда не реплеится. Settlement принимает «исполненный провал» только при ref `journey:<key>:failed:<sha256>` (`sqlite-development-settlement-state.ts:583` у `d8682a6c`) — legacy-квитанция 1.0.0 с техническими кодами не считается исполненным провалом продукта |

### 2.2 Контракт состава — `factory.outcome-map.v1` (артефакт цеха Formalization)

`OUTCOME_MAP` создаётся на `model-use-cases` и завершается преемником на
`define-acceptance-contract`: для каждого результата — источник (артефакт + якорь +
формулировка), бенефициар, старт (триггер, авторизованные входы, допущения), шаги (что
требует шаг и кто поставщик: `authorized` или `supplied` от `supplierStepKey`; что
производит), финиш (наблюдаемое, фальсификаторы), целостная проверка (`entry`, `setup`,
`criticalHandoffs`, `expectedEnd`) и атомарные критерии. `validateOutcomeMap` разрешает
ссылки и доказывает достижимость (неподвижная точка; цикл легитимен только при входе).
Семантика остаётся за независимым ревьюером. Тип артефакта добавлен в схему
(`schema.ts:334,2802`; `tools/artifacts.ts:43`).

### 2.3 Professional operations по столам

| Стол | Добавленные операции |
|---|---|
| Discovery (3.1.0) | целостный пример от стартовой позиции пользователя; `clarify` сохраняет вопрос и блокирует зависимые обязательства; readiness сравнивает пример с запросом |
| saga-product (1.1.0) | таблица результатов с источником |
| saga-analyst | обход результата вперёд; UC по intent (не 1-FR→1-UC); происхождение предусловий; handoffs; реконструкция и сравнение; типированная отправка outcome map; карта-преемник на acceptance |
| saga-reconciler | сверка композиции; запрос исправления владельцу |
| requirements / architecture reviewer | реконструкция без утверждения автора; контрпример на результат; решение по каждому результату (`outcome_decisions`: `reconstructable` / `missing-link` + владелец + первый неподкреплённый переход; гейт требует решения по каждому принятому результату — `review-verdict-check-provider.ts:288-305`) |
| saga-architect | путь через компоненты; поставщики handoff; поверхность интеграции и её владелец |
| saga-scenario-analyst (1.8.0) | обход принятого целого против дизайна; шаги через несколько UC; `outcomeKey`, `handoffKeys` |
| saga-planner | ответственность за handoff (`suppliesHandoffKeys`), владелец сборки (`assemblesOutcomeKeys`), целостные проверки (`verification.outcome`) |
| saga-planning-reviewer | попытаться достичь каждый результат только предлагаемыми задачами; решение на каждый результат |
| saga-worker / saga-verifier / saga-outcome-verifier | результат, входы, потребители; фиксация transfers / наблюдений / расхождений; исполняемая journey по замороженному дереву |
| Ревизия Formalization (solution-formalization-revision@1.0.0) | вход на самый ранний узел-владелец; warm start от точной принятой ревизии каждого стола суффикса; рекордер findings в ревью; resolve-on-acceptance; ledger-граница на freeze; пять ревизионных трекеров |
| Трекеры (C) | `(workplace, node, role, subject digest)` (`pinned-workspace-materializer.ts`): ревьюер не наследует трекер автора; смена субъекта не наследует одобрение |

`assistance.ts` обоих пакетов — упорядоченные операции на узел вместо «produce the artifacts».

### 2.4 Механизмы возврата (коррекционная цепочка)

- **Ядерный узел `bind-correction-chain`** — вход графа Development 1.8.0
  (`development-process-module.ts:274-277`, переход `:640`): ленивое создание цепочки
  заказа; ревизионное продолжение входит на текущем проходе цепочки; исчерпание —
  именованная остановка `CORRECTION_CHAIN_EXHAUSTED` (строка матрицы `bind-correction-chain`,
  `tests/architecture/fixtures/correction-routing-matrix.mjs`).
- **Ledger исправлений** (`src/app/correction-ledger.ts`): таблицы
  `factory_correction_findings` (`:266`), `_finding_resolutions` (`:302`),
  `_chains` (`:117`), `_passes` (`:119,159`), `_questions` (`:382-409`). Append-only
  findings с владельцем (stage + node), резолюции (авторизация по строке lineage,
  `:295-297`), цепочки по lineage заказа (лимит 5 проходов), вопросы человеку
  (ответ один раз).
- **Запечатывание findings на остановке** `stop-for-architecture-review`:
  `development-installation.ts:486-510` — для каждого дефекта ревью, маршрут которого
  уходит в Formalization, `recordFormalizationFinding` (`development-correction-findings.ts:48-70`)
  отображает префикс `subjectRef` на узел-владельца (`:20-26`: `use-case → model-use-cases`,
  `product → define-product-contract`, `acceptance → define-acceptance-contract`,
  `srs-contract | architecture → define-architecture-contract`), стадия-владелец —
  `solution-formalization` (`:28`). Локальные классы (scenario/plan) находки не создают.
  Запись идемпотентна (детерминированный sourceRef — точное рассмотренное свидетельство).
- **Ревизионное продолжение** (`src/app/factory-revision-continuation.ts`,
  `prepareRevisionContinuation` `:86`, результат `kind:'continued'` с `resumeStageId`,
  `ownerNodeId`, `passNumber` `:173-215`): префикс принятых стадий, авторизация, суффикс
  со stage override, публикация дочернего запуска один раз. Подключено к оркестратору:
  `orchestrate-cli.ts:339` вызывает `handOffCorrectionContinuation` после терминального
  прогона; объявление маршрутов читается из композиции (`orchestrate-cli.ts:607-608`).
- **Композиция объявляет маршруты** (`tracker-view/product-delivery-composition.mjs:57-74`):
  `solution-formalization → solution-formalization-revision@1.0.0`
  (`revisionRequest ← $.continuation.externalBaseline.revision`),
  `solution-development → solution-development@1.8.0` (`correctionChain`).
  Движок читает только объявление.
- **Записатель findings на settlement** (`development-installation.ts:960-1010`,
  вызов `:1041`): rework-required с владельцем в Formalization (`outcome-check-failed`,
  `verification-failed`) создаёт finding с `outcomeKey` и первым неподкреплённым переходом.
  Случай `outcome-journey-failed` (владелец локальный) findings **не** создаёт — известный
  пробел (§5, п. 5).
- **CLI**: `node scripts/factory.mjs revise` (проверка на копии, ответы на вопросы,
  hand-off); тесты `tests/app/operator-revise-correction.test.mjs`,
  `tests/app/factory-revision-continuation.test.mjs`.

### 2.5 Правила состава в Development 1.8.0 (уровень цеха)

- Конкретный источник покрытия: PRD-обязательства (`PRD-<id>:success-<n>`) и UC связываются
  с результатами карты; широкое пересечение больше не закрывает обязательство
  (`development-accepted-coverage.ts`; unit `scenario-coverage-specific-source.test.mjs`).
- Сборка результата: ровно один обязательный владелец на результат (его scopes покрывают
  entry), ровно один поставщик на критический handoff, владелец транзитивно зависит от
  поставщиков, ровно одна целостная проверка на результат
  (`task-graph-assembly-owner.test.mjs` + e2e-отказы §1.1).
- Целостная проверка (`verify-outcomes`, `development-process-module.ts:512`, переходы
  `:671,:674,:678`): evidence обязана нести по одному **observed** transfer на каждый
  критический handoff — пустой список transfers не удовлетворяет результату с handoffs
  (`outcome-evidence-handoff.test.mjs:98-124`).
- Settlement: `verified` только при принятом evidence точного кандидата **и** прошедшей
  исполненной journey-квитанции на каждый результат (`development-settlement-policy.ts`,
  ветка journey `:885-907`); отсутствие/устаревание → `blocked` с владельцем.
- Чтение карты: `readAcceptedCoverage` читает реальный сертификат
  (`contract.bundle.outcomeMapArtifactId` / `contract.outcomeMap`,
  `development-accepted-coverage.ts:83-84,152`) с JOIN на ProcessRun писавшего модуля —
  молчаливый legacy-fallback устранён (`66ca88d3`).

## 3. Исправлено (дефекты из проверки оператора)

| # | Дефект | Исправление |
|---|---|---|
| A | OUTCOME_MAP не доходил: Development читал `bundle.outcomeMap`, Formalization пишет `contract.outcomeMap` → молчаливый legacy-fallback, целостная проверка не появлялась | `readAcceptedCoverage` читает реальный сертификат и JOIN с ProcessRun писавшего модуля; e2e подтверждает путь конец-в-конец (`66ca88d3`) |
| B | Отсутствующая обязательная карта молча отключает целостную проверку | Контракт от formalization ≥ 1.1.0 без карты — именованный отказ baseline; выдуманные формы (bundle-only / reference-only) отклоняются по имени; legacy-толерантность только для < 1.1.0 (T02 +4 теста). Часть «evidence»: transfers с пустым списком не удовлетворяют результату с handoffs (`outcome-evidence-handoff.test.mjs`, раунд 2 B) |
| C | Целостная проверка не учитывает каждый обязательный handoff | План: поставщик каждого критического handoff обязателен (e2e `no-handoff-supplier`); evidence: observed transfer на каждый handoff (`outcome-evidence-handoff.test.mjs:98-113`) |
| D | Приоритет `??`/`?:` в `GAP_OWNER_NODE` | Табличный lookup в скобках + регрессионный тест (A, `5f926b13`) |
| E | Рассогласование версий 1.8.0 / 1.9.0 | Только 1.8.0; версии не поднимаются ради отложенных расширений движка |
| F | Сохранность материалов | Принятые артефакты, ревизии, трекеры и локальный ремонт сохранены: pass 2 наследует предыдущую карту, план и точный продукт ревью (e2e `review-catches-missing-handoff`); в ревизии прежний sealed-контракт и authority head остаются (asserts `revision-return-drive.mjs:118-122` на `0f13f7d7`) |
| G | Найдено e2e: упавший journey зацикливал `certify-product-readiness` (91 ремонт за 240 циклов) | Исправлено в `f41ac3c9`: негативный вердикт проверки — завершённая проверка; терминальный `rework-required ['outcome-journey-failed']` с владельцем сборки по ключу (`development-settlement-policy.ts:885-907`); 4 негативных e2e-кейса сняты со skip |
| H | Найдено e2e: решение ревью без обязательного решения по результату — вечный цикл | Устранено на уровне фикстуры (скриптованный ревьюер решает по реальным результатам); синтезированные findings из `missing-link`-решений без префикса класса не маршрутизируются — перенос ключа результата в finding остановки делает R (часть 2, §8.4), список классов гейта — §7.1 |

### 3.1 Маршруты: до и после (по классам дефектов)

«До» — состояние на базе ТЗ `b7378a12` (= строка `phase: 'today'` матрицы),
«после» — на `f41ac3c9`.

| Класс дефекта | Маршрут на b7378a12 | Маршрут сейчас |
|---|---|---|
| Разрозненный результат (компоненты верны, целое не работает) | целостной проверки нет; settlement по readiness → возможно `verified`; при неудаче — вечный ремонт certifier | исполненная journey решает; (ii) → терминальный `rework-required ['outcome-journey-failed']` с ключами результатов и владельцем сборки; (i) → `verified` |
| Технический сбой исполнения проверки | тот же цикл ремонта (маска под дефект продукта) | `error`/`blocked` в контракте (local-runnability `:98,113,176`); journey-провайдер 1.1.0 возвращает `error` для технических сбоев, ремонт — автор манифеста готовности (§8.1, влито) |
| План без владельца сборки / поставщика handoff | граф материализуется, дефект всплывает позднее (или никогда) | именованный отказ до материализации (e2e `no-assembly-owner` / `no-handoff-supplier` / `owner-ignores-supplier`) |
| Карта потеряна между цехами | молчаливый legacy-fallback, целостная проверка исчезает | остановка по имени `formalization-baseline: outcome map unreadable`, ничего не планируется (e2e `lost-map`) |
| Поздний провал с владельцем в Formalization (`use-case/product/acceptance/srs-contract/architecture`) | `stop-for-architecture-review` → `clarification-required`, запрос запечатан в сертификате, ре-входа нет | та же остановка **+** durable finding в ledger (`development-installation.ts:486-510`) **+** engine hand-off → ревизионное продолжение на столе владельца → суффикс → новый baseline (прежний сохранён) → replay Development. Механизм доказан unit/e2e-harness; сквозной прогон T06/T07 — зелёный (§4.2) |
| Вопрос человеку (clarification) | `resumeFromHuman` не переносит ответ | вопрос в `factory_correction_questions`; `revise --answer` возобновляет ту же цепочку |
| Локальный дефект стола (scenario/plan/implementation) | локальный цикл ремонта, 5 planning-проходов | без изменений (`route: 'local'/'loop'` матрицы) |
| Поздний провал с локальным владельцем Development | терминальный rework-required → операторская continuation | терминальный `rework-required` с именем владельца; ledger-finding не создаётся (пробел §5.5), T11 не подключён |
| Доска после материализации | нет (`PRODUCTION_CELL_GRAPH_REPLAY_MISMATCH`) | нет — T11 отложен (§7) |

## 4. Сквозной трасс с реальными ссылками

### 4.1 Ремонт внутри Development (e2e `review-catches-missing-handoff`, заказ)

Ссылки захвачены с одного реального прогона эпохи `8664480b` (mode
`review-catches-missing-handoff`, заказ «order fulfilment»); идентификаторы имманентны
этому прогону, каждый следующий прогон создаёт свои. Материалы Formalization: PRD
`artifact 2` (hash `6c65205bbcaf…`), UC-1 `7`, UC-2 `8`, первая карта `OUTCOME_MAP-1` `9`
(`fb651281d3b9…`), AC-1 `10`, AC-2 `11`, карта-преемник `OUTCOME-MAP-2` `12`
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
`5014a50e83c7…`) запечатаны и переданы в pass 2 как `previousScenarioMap` / `previousPlan`
/ `reviewProductRef`; преемник редактируем — новые продукты pass 2 имеют собственные ссылки.

### 4.2 Возврат в Formalization (T06/T07) — зелёный на реальном lifecycle

`tests/factory-e2e/revision-return-drive.mjs` (автономный drive; обёртка
`tests/factory-e2e/revision-return.test.mjs`) прогоняет: родитель останавливается
`clarification-required` с **ровно одним** durable finding (владелец
`solution-formalization/define-acceptance-contract`, `outcome_key` заполнен, первый
неподкреплённый переход в форме `acceptance:AC-2 → …`) → hand-off той же функцией и
объявлением, что использует движок (`handOffRevisionContinuation`, stage override из
композиции) → `continued` на **проходе 2** (исходный прогон — проход 1) → дочерний
ревизионный прогон `formalized` на столе владельца и только там (warm start от точных
принятых артефактов `AC-1`, `AC-2`, `OUTCOME-MAP-2`; acceptance-workplace ключуется
`formalization-acceptance-contract`) → суффикс `reconcile-what`,
`define-architecture-contract` → новый sealed-контракт (прежний сохранён, authority head
на месте) → finding `resolved` против нового принятого candidate set → цепочка насчитывает
`['1:original','2:revision']` → свежий суффиксный Development-прогон → `verified`.

**Результат (финал):** `node tests/factory-e2e/revision-return-drive.mjs order` — exit 0
(5 прогонов); `… research` — exit 0 (2 прогона). Исправления ожиданий драйва по ходу
(обоснованы): форма ссылки `acceptance:AC-2…`; hand-off на проходе 2; записи цепочки
`['1:original','2:revision']`; ключ acceptance-workplace `formalization-acceptance-contract`.

## 5. Не завершено / не доказано

1. **Двойной бюджет коррекционной цепочки**: лимит «пять проходов» соблюдается двумя
   отдельными счётчиками — per hand-off (≤5 chain passes на заказ, ledger
   `factory_correction_passes`) и per run (≤5 локальных planning-проходов на ProcessRun
   Development; `bind-correction-chain` привязывает локальный проход 1 и переносит
   заказной бюджет в `correctionChain`, `development-installation.ts:110-148`). Локальные
   проходы дочернего прогона переиспользуют уже записанные номера проходов цепочки, поэтому
   два счётчика не суммируются: ограничено (≤4 ревизионных продолжений × ≤5 локальных
   проходов), но это не «ровно пять суммарно». (T06/T07 из этого списка исключены —
   выполнены, §4.2/§8.4.)
2. **T11** — согласование уже материализованной доски (retained/changed/withdrawn/new при
   активном lease) — отложено по коррекции объёма оператора; строки матрицы
   `resolve-task-graph` / `complete-*`: «no board revision after this point».
3. **Независимый ревьюер (фаза 5 ТЗ)** — выполнен агентом X (§8.3, отчёт
   `ADVERSARIAL-REVIEW-TECH-CARDS.md`, аддендум по применённым фиксам в `34477367`);
   остаточные пункты (V7, legacy) зафиксированы в его отчёте.
4. **Предсуществующие красные** в `tests/factory-contract` и `factory-temporal` — §9.2.
5. **Durable finding для локального владельца при `outcome-journey-failed`**: терминальный
   сертификат называет владельца сборки, но `recordSettlementFindings`
   (`development-installation.ts:960-1010`) покрывает только `outcome-check-failed` и
   `verification-failed`; Development-локальный rework после материализации (T11) не
   подключён. Добавлять durable local finding нужно вместе с T11 — иначе
   `handOffRevisionContinuation` стартовал бы продолжение по неподключённому пути.
6. **Слепое пятно ledger на корневом прогоне**: `resolveCorrectionFinding`
   (`correction-ledger.ts:295-297`) авторизует резолюцию только через строку
   `factory_order_runs`, а `recordCorrectionFinding` (`:260`) при отсутствии цепочки
   передаёт записывающий прогон как `rootLifecycleRunId`; у корневого прогона строки lineage
   нет до первого продолжения — тот же класс слепого пятна, что исправлен в `resolveOrder`
   (`f41ac3c9`). Сегодня безвредно (резолюции делает ревизионный дочерний прогон, у
   которого lineage есть); существенно для T11.
7. **`use-case` / `product` владельцы в planning-ревью не доходят до маршрутизации** (см.
   также §7, п. 1): planning-гейт пропускает вердикт к ядру маршрутизации только для классов
   `scenario-map | architecture | srs-contract | requirements | acceptance` — regex в общем
   провайдере (`review-verdict-check-provider.ts:329-334`, `(:|$)` допускает и голый класс).
   Finding с владельцем `use-case` или `product` через гейт не проходит → гейт `failed` →
   ремонт получает **планировщик**, который не может исправить дефект Formalization; а при
   идентичной повторной подаче бюджет ремонта не растёт (§7.2) — риск вечного цикла. Ядро
   маршрутизации при этом уже умеет оба класса (`planning-review-route.ts:18` —
   `use-case|product` в regex baseline-классов, стоп даже на последнем проходе). Проблема
   синтезированного finding без префикса закрыта агентом R (§8.4): свободная форма,
   переформулированная решением `missing-link`, обогащается ключом результата и переходом
   решения; решение без пары в замечаниях становится одним маршрутизируемым finding;
   `recordFormalizationFinding` маршрутизирует по ссылке, с fallback на класс subjectRef
   (`development-correction-findings.ts:64-66`). Остался только сам гейт-allowlist — §7.1.
8. Совместимость старых закреплённых заказов с новыми версиями пакетов на живых данных не
   проверялась (механизм закрепления покрыт `package-version-pinning.test.mjs`, T16).

## 6. Уже сделанные изменения generic engine (не откатываются)

| Файл | +/− | Что |
|---|---|---|
| `src/app/correction-ledger.ts` | +413 | ledger исправлений (новый) |
| `src/app/factory-revision-continuation.ts` | +276 | continuation-ревизия и hand-off (новый) |
| `src/process-modules/application/outcome-map-contract.ts` | +480 | общий контракт состава (доменно-нейтральный; общий для двух цехов) |
| `src/process-modules/application/review-verdict-check-provider.ts` | +184/−12 | необязательные `outcome_decisions` в вердикте; параметры `requireOutcomeDecisions` / `routePlanningDefects` / `routeBaselineDefects`; общие tri-state читатели ключей результатов |
| `src/process-modules/application/pinned-workspace-materializer.ts` | +144/−4 | трекер на `(workplace, node, role, subject digest)` |
| `src/schema.ts` | +119/−1 | таблицы ledger + триггеры неизменности; тип `OUTCOME_MAP` |
| `src/orchestrate-cli.ts` | +67/−1 | hook hand-off после терминального прогона; читает `correction.revisionStageOverrides` |
| `src/process-modules/application/wire-submission-validation.ts` | +38/−22 | списки версий закреплённых модулей |
| `src/process-modules/application/workshop-capability-manifest.ts` | +39/−1 | объявленные capabilities цехов |
| `src/process-modules/lifecycles/product-delivery-module-contracts.ts` | +10/−3 | версии 3.1.0 / 1.1.0 / 1.8.0 / 1.0.0 |
| `src/tools/artifacts.ts` | +1/−1 | тип `OUTCOME_MAP` |
| `src/app/composition-root.ts` | +1/−0 | точка композиции |

Итого по общей (не цеховой) области движка: `git diff --stat b7378a12..f41ac3c9` на
перечисленные пути — 12 файлов, +1 772 / −45. Раунд 3 (J/K/X) эту область не менял — его
исправления на уровне модулей Development (§8). Ни один механизм не содержит
профессиональной семантики: ledger и continuation — машина состояния, контракт состава —
доменно-нейтрален (доказан не-софтверным примером). Цеховые изменения
Development/Formalization (`src/modules/**`, `src/process-modules/modules/**`) в этот
список не входят.

## 7. Отложенные расширения движка (не сделаны, требуют архитектурного решения)

1. **Однострочное изменение движка, ожидающее решения оператора** (движок заморожен
   оператором, самостоятельно не вносим): добавить `use-case|product` в regex
   planning-гейта (`review-verdict-check-provider.ts:329-334`) — одна строка, после чего
   находки с владельцем `use-case`/`product` проходят к маршрутизации ядра, которое их уже
   обрабатывает (`planning-review-route.ts:18`), вместо ремонта планировщика (см. §5.7).
2. **Бюджет ремонта считает различные отклонённые candidate sets**
   (`countGateRejectedCandidateSets`, `src/infrastructure/workplace/sqlite-production-cell-projection-persistence.ts:983-1012`):
   считаются DISTINCT `candidate_set_ref` с verdict `repair_required` на роль; candidate
   sets контентно-адресные, поэтому стол, подающий идентичный продукт, остаётся на 1 попытке
   навсегда — recovery epochs / total cap 30 (ADR-075) не срабатывают. Наблюдение с живого
   прогона: 91 ремонт, 0 ROLLOVER, `rejected = 1`. Не фиксировалось; при правильных
   маршрутах (§2.1) перезапусков не возникает вообще.
3. **T11** — согласование доски после материализации (change set против родительского
   sealed graph) + durable local finding (§5.5).
4. **`correctionRouting` в определении процесса** (таблица §7.1 ТЗ) — сегодня маршруты
   объявлены в композиции (`correction.revisionStageOverrides`) и в конфигурации check-plan
   цеха; ядро читает только объявление.
5. **Список владельцев, которых planning-гейт пропускает к маршрутизации**, задан в движке
   (`routePlanningDefects`, `review-verdict-check-provider.ts:329-333`), а не в конфигурации
   цеха (см. §5.7); однострочный кандидат — п. 1.

## 8. Раунд 3 — исправления по ревью, влиты

Все позиции раунда 3, включая возврат T06/T07 агента R, влиты в `feature/saga6-tech-cards`;
HEAD интеграционной ветки — `0f13f7d7`. Ссылки проверены на `d8682a6c` (J/K/X) и
`0f13f7d7` (R и follow-up).

1. **Journey-провайдер 1.1.0** (агент J; коммиты `369049e6`, `20be18d2`, `82990f78`,
   влит в `d9348d65`). Технические проблемы — предмет не разрешён, malformed
   journey-секция, сбой git/tar, программа не найдена — дают `error`-квитанцию (случай
   (iii)), ремонт у автора манифеста готовности; исполненный ненулевой exit или kill по
   таймауту — `failed` (случай (ii)) с ключом результата, командой и выдержкой stdout+stderr
   ≤1000 символов в диагностике `journey-outcome-failed` / `journey-outcome-timeout`
   (ранее наблюдение было скрыто за хешем). Программа заранее пробируется той же оболочкой
   (`where` на win32 / `command -v` на POSIX; составные команды и шелл-билтин — fail-open);
   not-found от оболочки (126/127 POSIX, 9009 cmd.exe) — вторая линия классификации
   (`classifyCommandError`, `SHELL_COMMAND_NOT_FOUND_STATUSES`);
   `readFailedReadinessEvidence` требует ref `journey:<key>:failed:<sha>` — legacy-квитанция
   1.0.0 с техническими кодами не считается исполненным провалом
   (`sqlite-development-settlement-state.ts:583`). Версия `candidate-check-contracts.ts:56`;
   unit `tests/modules/development/development-journey-check-provider.test.mjs` (17).
2. **Карточки Development несут три случая проверки** (агент K; коммит `35fcb5af`, влит в
   `6c3e9420`): `saga-readiness-certifier` — ложная фраза «repair the manifest commands»
   при исполненном провале заменена разделом «Three outcomes of the journey» (исполненный
   провал — не твоё; чинишь только could-not-execute); обновлены
   `readiness-certification-checklist`, `saga-outcome-verifier`, `saga-worker`,
   `saga-development-code-reviewer`. Пакет остаётся 1.8.0.
3. **Независимый adversarial-ревьюер, фаза 5** (агент X; коммиты `b613f51f`, `aa0827af`,
   `34477367`, влиты в `d8682a6c`): отчёт
   `docs/plans/ADVERSARIAL-REVIEW-TECH-CARDS.md`. Цель — сертифицировать отключённый
   результат как `verified` в обход двух доказанных негативных кейсов. Найдены и **закрыты**
   два новых пути: **V1** — settlement-классификация entry требовала `entry.includes('/')`,
   тогда как правило уровня плана считало пути корневого уровня путями (собственный
   `test.js` фикстуры заказа) → journey не требовалась; **V2** — `readDeclaredOutcomes`
   глотал любой бросок `readAcceptedCoverage` → null → fallback на items плана с
   `softwareEntry: false` → `verified` с дрейфом карты. Исправления на уровне модуля
   (движок не тронут): **D1** — одно общее правило `isRepositoryEntryPath`
   (`scenario-map.ts:311`), используемое и гейтом плана (`entryCoveredByScopes` через
   `repositoryEntryPath`), и settlement (`sqlite-development-settlement-state.ts:72-73,634`);
   **D2** — `readDeclaredOutcomes` возвращает `{ outcomes, baselineError }`
   (`development-schemas.ts:666`), политика возвращает
   `blocked ['formalization-baseline-unreadable']` с владельцем `formalization-baseline` и
   ошибкой читателя (`development-settlement-policy.ts:1207-1222`), fallback по брошенному
   чтению исключён; подлинный legacy (<1.1.0) не изменён. Заблокированность остальных
   векторов подтверждена драйвами: план без владельца сборки, `journey: []` / частичное
   покрытие, evidence `passed` без transfers, journey с опечаткой в ключе, все возвраты
   `verified`. Риск V7 (зависшая journey-команда) ограничен: 600 с на команду, один раз на
   candidate set (реплей квитанции). Новые тесты: `tests/factory-e2e/adversarial-review.test.mjs`
   (4) + `adversarial-unit-probes.mjs` (11 проб).
4. **Возврат T06/T07** (агент R; коммиты `6dbe1c97`, `b137c6f0`, влит в `dd908f75`;
   follow-up `0f13f7d7`). Что изменилось, чтобы сквозной возврат стал зелёным:
   маршрутизатор обогащает свободную форму finding, переформулированную решением
   `missing-link`, ключом результата и переходом решения, а решение без пары в замечаниях
   становится одним маршрутизируемым finding (проза-ссылка → `<owner>: <link>`);
   `recordFormalizationFinding` маршрутизирует по ссылке с fallback на класс subjectRef
   (`development-correction-findings.ts:64-66`); `bind-correction-chain` привязывает
   локальный planning-проход 1 и переносит заказной бюджет в `correctionChain`
   (`development-installation.ts:110-148`); эскалация local-runnability →
   `local-runnability-failed` с именами владельцев сборки
   (`development-settlement-policy.ts:928`); ревизионный модуль при dispatch/accept
   разрешал Workplaces по flow-node id, тогда как они ключуются по id базового
   production-cell (`FORMALIZATION_REVISION_SUBJECT_MISSING`) — разрешение от
   определения установленного базового модуля; валидаторы ревизии видят
   унаследованный контракт (child ∪ parent managed artifacts,
   `src/modules/formalization/application/revision-contract-scope.ts`); outcome-map гейт
   берёт предшественника, на которого ссылается преемник (N-звенные цепочки); lifecycle
   SolutionContract resolver принимает ref ревизионного модуля; авторские узлы ревизии
   наследуют базовые submission-политики; harness `fresh-harness.ts` зеркалирует семантику
   resume из orchestrate-cli для запусков `mode='resume'` (`fresh-harness.ts:417,509`;
   тестовая инфраструктура — без него ни один drive не может запустить
   continuation-потомка). Новые тесты: `tests/factory-e2e/revision-return.test.mjs` (1),
   `tests/modules/development/planning-review-findings.test.mjs` (12),
   `local-runnability-escalation.test.mjs` (2). Follow-up `0f13f7d7` (лид): conformance-тест
   A `tests/modules/formalization/formalization-revision.test.mjs` сеял Workplaces по
   flow-node id — фикстура переведена в пространство id базовых ячеек, ассерты без
   изменений (13/13 по сообщению лида; прогон этой стороной не выполнялся). Итог прогона —
   §4.2.

## 9. Тесты и риски

### 9.1 Команды и счётчики

Промежуточный прогон агента S на `f41ac3c9` (до влития J/K/X/R; наборы запускал агент S,
не этот агент) — сохранён как история анализа флейков:

| Набор | Команда | Результат |
|---|---|---|
| factory-e2e | `node --test "tests/factory-e2e/*.test.mjs"` | 28 / 31 под параллельной нагрузкой; 31 / 31 изолированно (3 флейка — §9.2) |

**Финальный прогон на HEAD `0f13f7d7`** (прогон лида, одиночный поток):

| Набор | Команда | Результат |
|---|---|---|
| Компиляция | `npx tsc -p .` | exit 0 |
| Архитектура | `node --test "tests/architecture/*.test.mjs"` | 223 / 223 |
| Модули + приложение | объединённый прогон `tests/modules/**` и `tests/app/**` | 255 / 255 |
| process-modules | `npm run test:process-modules` | 470: 468 pass, 2 fail — предсуществующие на базе `b7378a12` (см. §9.2) |
| factory-e2e | `node --test --test-concurrency=1 "tests/factory-e2e/*.test.mjs"` | 36 / 36, 0 skipped (whole-result-composition 14, adversarial-review 4, revision-return 1, development-planning 8, наборы w9) |
| factory-temporal | — | **не гейт**: `candidate-gate.test.mjs` 1 падение из 2 изолированно («a workplace entering verifying eventually has a sealed CandidateSet + GateDecision — observed DURING execution»; workplace остаётся repair_wait/nextRole=author до ревизии 18; классификация против базы не проводилась); `dispatch-concurrency.test.mjs` не запускался (известное зависание на устаревшем CLI-сценарии); остальные файлы не были дойдены — прогоны остановлены по просьбе оператора (каждый файл ждёт реальный recovery backoff, минуты) |
| factory-contract | `node --test "tests/factory-contract/*.test.mjs"` | в финальном прогоне не перезапускался (известные предсуществующие красные — §9.2) |
| T06/T07 возврат | `node tests/factory-e2e/revision-return-drive.mjs order` / `research` | order exit 0 (5 прогонов), research exit 0 (2 прогона) — §4.2 |

### 9.2 Предсуществующие красные и флейки (не вызваны этой работой)

- process-modules, 2 предсуществующих падения (воспроизводятся на базе `b7378a12`):
  `tests/process-modules/development-managed-continuation.test.mjs:39` («one repair item
  and fresh verification for every AC») — инлайн-таблица теста не содержит
  `source_process_run_id`; `tests/process-modules/product-lifecycle-persistence.test.mjs:70`
  («Development output is canonical…») — тест закрепляет `solution-development@1.6.0`
  (`:75`), устарел с bump 1.8.0.
- `tests/factory-contract/golden-path.test.mjs`, `parallel-git-desk.test.mjs` — сценарий
  закреплён за `product-discovery@3.0.2` (`golden-path-scenarios.mjs:11`) /
  `solution-formalization@1.0.0` (`golden-path.test.mjs:23`) /
  `solution-development@1.6.0` (`golden-path.test.mjs:340`); устарел с коммита оператора
  `ae560cc2` (bump 1.7.0 без обновления сценария).
- Флейк тестовой инфраструктуры под параллельной нагрузкой: EPERM rename в общем
  worktree-root `.saga\package-store` — TOCTOU в `FilesystemModulePackageStore.store`
  (`src/process-modules/installation/adapters/filesystem-package-store.ts`, `store()`
  `:206`, rename `:251,:278`); изолированно не воспроизводится; файл движка не менялся
  этой работой (diff `b7378a12..d8682a6c` по файлу пуст). Источник 3 флейков factory-e2e
  в прогоне §9.1.
- W9-03 author-crash — флейк только под параллельной нагрузкой.

### 9.3 Риски

1. Случай (iii) — закрыт раундом 3: journey-провайдер 1.1.0 отделяет could-not-execute
   (`error`, чинит автор манифеста) от исполненного провала продукта (`failed`, §8.1).
   Остаточный риск — legacy-квитанции провайдера 1.0.0, классифицировавшего всё как
   `failed`: settlement принимает их как исполненный провал только при наличии ref
   `journey:<key>:failed:<sha>` (`sqlite-development-settlement-state.ts:583`).
2. Бюджет ремонта (§7.2) — движок не менялся; при правильных маршрутах перезапусков нет.
3. `use-case`/`product` findings в planning-ревью не проходят гейт → ремонт планировщика,
   который не может чинить Formalization; при идентичной подаче бюджет не растёт → риск
   цикла (§5.7). Однострочный движковый фикс — §7.1, ждёт решения оператора.
4. `factory_contract`/`factory-temporal` CLI-покрытие (replay-капсулы, переходы) остаётся
   без зелёного прогона до порта сценария на текущие версии.
5. Версии пакетов не поднимались ради отложенных расширений; совместимость старых
   закреплённых заказов не проверялась на живых данных.

## 10. Покрытие T01–T16

Статусы — по покрытию тестами; фактические результаты финального прогона — §9.1
(`0f13f7d7`, прогон лида).

| ID | Тест | Статус |
|---|---|---|
| T01, T03 | `tests/process-modules/formalization-outcome-composition.test.mjs`, `outcome-map-contract.test.mjs` | ✅ unit |
| T02 | `tests/modules/development/scenario-coverage-specific-source.test.mjs` (10) | ✅ unit |
| T04 | `tests/process-modules/pinned-workspace-role-tracking.test.mjs` | ✅ unit |
| T05 | `tests/factory-e2e/development-planning.test.mjs` (8 режимов, реальная база Formalization) | ✅ e2e |
| T06, T07 | `tests/factory-e2e/revision-return.test.mjs` + drive (order exit 0 в 5 прогонах, research в 2 — §4.2) + `tests/app/{factory-revision-continuation,operator-revise-correction}.test.mjs`, `tests/modules/development/{correction-chain-round2,planning-review-findings}.test.mjs` | ✅ e2e (реальный lifecycle) + unit |
| T08 | `tests/modules/development/task-graph-assembly-owner.test.mjs` + e2e `no-assembly-owner` | ✅ |
| T09 | `tests/process-modules/development-settlement-whole-result.test.mjs` + e2e `connected` / `disconnected` / `asserted-pass` (заказ) | ✅ (негативные кейсы сняты со skip в `f41ac3c9`) |
| T10 | e2e `whole-result-composition` research (6 режимов) | ✅ e2e |
| T11 | — | отложено (§5.2) |
| T12 | `tests/app/correction-redelivery.test.mjs` | ✅ |
| T13 | `tests/modules/development/planning-review-route.test.mjs` (маршрут) + `correction-chain-round2.test.mjs` («нет шестого прохода», бюджет из цепочки) | ✅ |
| T14 | `tests/app/correction-target-validation.test.mjs` | ✅ |
| T15 | `tests/architecture/correction-routing-matrix.test.mjs`, `correction-routes-declared.test.mjs` | ✅ (входят в architecture 223/223 на `0f13f7d7`, §9.1) |
| T16 | `tests/architecture/package-version-pinning.test.mjs` | ✅ |

## 11. Версии модулей

| Модуль | Версия | Где зафиксирована |
|---|---|---|
| product-discovery | 3.1.0 | `product-delivery-module-contracts.ts:36` |
| solution-formalization | 1.1.0 | там же `:44` |
| solution-development | 1.8.0 | там же `:49` |
| delivery-release | 1.0.0 | там же `:54` |
| solution-formalization-revision | 1.0.0 | `tracker-view/product-delivery-composition.mjs:67` |
| journey check provider | 1.1.0 | `candidate-check-contracts.ts:56` (на `d8682a6c`) |

## 12. Данные живого прогона 2 (заказ «Elite», проект 8, lifecycle 5)

`completed / runnable-local` 2027-01-01 16:37 (HEAD `038b749`). Смоук-тест руками: игровой
цикл работает (торговля, полёт, бой, прыжок, стыковка); дефекты баланса, которые не поймал
ни один гейт: смертельная волна через ~25 с, экономика топлива. Эти наблюдения — мотивация
T06/T07 (поздний провал должен возвращаться владельцу) и иллюстрация ограничения бюджета
ремонта (91 ремонт, 0 ROLLOVER), а не следствие этой ветки.
