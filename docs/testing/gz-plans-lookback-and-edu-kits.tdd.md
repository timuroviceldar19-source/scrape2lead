# GZ: скользящий захват прошлого месяца (`lookbackMonths`) и «Комплект учебного оборудования» — журнал TDD

## Откуда задача

При проверке планов в декабре выявились две системные причины пропусков в сборе планов GZ:

1. **Прошлый месяц выпадал 1-го числа.** `computeRollingPeriod` брал только месяцы от текущего (`offset = 0 .. periodMonths - 1`). Планы с плановым месяцем предыдущего месяца, которые проходят камеральный контроль и утверждаются на `zakup.gov.kz` уже в начале следующего месяца, больше не попадали в окно сбора.
2. **Не собирались планы по «Комплект учебного оборудования».** В лотах (`config/gz-lots-computers.json`) ключевое слово `учебного оборудования` уже есть, а в ежедневных планах (`config/gz-plans.json`) фразы `Комплект учебного оборудования` не было.

## Решения

- **Окно сбора (`src/automation/core.ts`, `config.ts`, `types.ts`, `orchestrator.ts`):** добавлен необязательный параметр `lookbackMonths` (по умолчанию `0`, диапазон `0..12`). `computeRollingPeriod(now, count, lookbackMonths)` включает месяцы от `-lookbackMonths` до `count - 1`. В `config/automation.json` и `config/automation.pk.json` выставлено `"lookbackMonths": 1` (F3 остаётся `0`).
- **Планы (`config/gz-plans.json`):** добавлено ключевое слово `"Комплект учебного оборудования"` (в PK-планы `config/gz-plans.pk.json` не добавляется).
- **Правила количества (`config/gz-quantity-rules.json`):** в правило `panels` (без порога по количеству) добавлены код `329959.900.000019` и шаблон `комплект учебн[а-я]* оборудован`, чтобы комплекты проходили без лимита и соответствовали инварианту `collectors and quantity rules agree`.
- **Маршрутизация (`config/bitrix-gz-routing.json`):** не менялась — планы с кодом `329959.900.000019` идут в `default` (`C29:NEW`).

## RED/GREEN

| Поведение | Тест | RED | GREEN |
|---|---|---|---|
| `computeRollingPeriod` включает прошлый месяц при `lookbackMonths: 1`, в том числе на границе года, и отвергает отрицательные значения | `tests/automation/core.test.ts` | ноябрь не попадал в окно декабря | passed |
| `automation.json` и `automation.pk.json` загружают `lookbackMonths: 1` | `tests/automation/config.test.ts` | `undefined` вместо `1` | passed |
| Оркестратор передаёт `lookbackMonths` в `exportPlans` | `tests/automation/orchestrator.test.ts` | — | passed |
| `gz-plans.json` ищет «Комплект учебного оборудования», PK — нет | `tests/kz/gzPlansConfig.test.ts` | слова нет в конфиге | passed |
| «Комплект учебного оборудования» (`329959.900.000019`) в группе `panels` без порога количества | `tests/bitrix/gzQuantityRules.test.ts` | `null` вместо `panels` | passed |
| Маршрутизация `329959.900.000019` ведёт в `C29:NEW` | `tests/bitrix/gzDealRouting.test.ts` | зелёный сразу | passed |
