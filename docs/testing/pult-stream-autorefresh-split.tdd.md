# Стабилизация Пульта продаж: автообновление, zero-JS поток и вынос plans/competitors в JSON

Дата: 31.12.2026. База: `origin/main` (`774954b`). Ветка: `fix/pult-stability-stream-split`.

## Симптом и причина

На `f3-pult.pages.dev/#plans-ip/2027-all` пульт открывался, но через некоторое время зависал на пустой оболочке: видны шапка, полоса входа `Вы вошли как … · полный доступ` и статическая `.dateline` с пустыми выпадашками `Месяц` / `Я —`, а весь JS на странице не выполнялся.

Воспроизведение на данных 31.12.2026 в Playwright показало, что полный HTML открывается без ошибок, а обрыв HTML-потока после ~110 КБ воспроизводит скриншот 1 в 1. К этому приводили три фактора:

1. **Бесконечный цикл перезагрузок в скрытой вкладке** (`src/bitrix/salesPult/page/pult.client.js`): `autoRefreshTick` каждые 30 секунд проверял `if (document.hidden) location.reload();` без учёта возраста страницы. После перезагрузки `autoRefreshDone` сбрасывался в `false`, и фоновая вкладка перезагружалась каждые 30–60 секунд бесконечно.
2. **JS `TransformStream` поверх многомегабайтного HTML в Cloudflare Pages Function** (`src/bitrix/salesPult/gate/handler.ts`): `injectAccountBarStream` пропускал каждый чанк оставшихся мегабайт через JS-коллбек `transform(chunk, controller)`, приближаясь к лимиту 10 мс CPU на Free-плане Cloudflare Workers и обрывая поток уже после отправки `200 OK` и первых ~110 КБ.
3. **Раздувшийся `index.html`**: после добавления планов на весь 2027 год и ноутбуков (`ad92f8a`) локальный `index.html` даже без базы конкурентов вырос до 6,47 МБ (`plans` — 5,12 МБ, включая дубль `monthViews.all`), а в CI вместе с `competitors` — до ~10–15+ МБ.

## Решения

- **Безопасное автообновление (`src/bitrix/salesPult/page/pult.client.js`):** запоминается `loadedAt`; в скрытой вкладке перезагрузка не вызывается (нет цикла в фоне) — если с момента загрузки прошло >10 мин, выставляется `refreshOnVisible`, и страница обновляется один раз при возврате пользователя (`visibilitychange`), либо после >10 мин простоя на активной вкладке (если не открыта модалка и нет фокуса в полях).
- **Zero-JS поток после маркера (`src/bitrix/salesPult/gate/handler.ts`, `functions/_middleware.ts`):** `injectAccountBarStream` читает первые ~110 КБ до `<!--__ACCOUNT__-->`, освобождает `reader`/`writer` и передаёт остаток потока через `body.pipeTo(writable)` в нативный `IdentityTransformStream` (с пробросом `context.waitUntil`). Добавлена раздача `/plans.json` и `/competitors.json` по ролям (`tv` — 403 на оба, `manager` — 403 на `/competitors.json`). В `safeJson` (`src/bitrix/salesPult/format.ts`) добавлено экранирование `<!--` → `\u003c!--`.
- **Вынос тяжёлых данных и дедупликация `monthViews.all` (`src/bitrix/salesPult/site.ts`, `scripts/sales-pult.mts`, `scripts/pult-variants.mts`, `variants/{rop,rto}.ts`, `page/{pult,plans,radar}.client.js`, `.github/workflows/sales-pult.yml`):**
  - При сериализации убирается дубль `monthViews.all` без мутации входных данных.
  - `renderPultBundle` / `renderRopBundle` / `renderRtoBundle` выносят `plans` и `competitors` в `./plans.json` и `./competitors.json`, оставляя в `index.html` лёгкие заглушки (`index.html` похудел с 6,47 МБ без конкурентов / ~10–15 МБ в проде до **1,47 МБ**).
  - Клиент лениво подгружает `./plans.json` и `./competitors.json` при открытии вкладок «Планы», «Конкуренты», «Радар» (для подсказок побед) и быстрого поиска, сохраняет выбранный год (`#plans-ip/2027-all`) через асинхронную загрузку и показывает понятную кнопку повтора при сетевом сбое или истечении сессии Access.
  - `renderPultHtml` сохраняет автономный inline-режим для всех существующих тестов; `check_access` в `sales-pult.yml` проверяет `/plans.json` и `/competitors.json` до и после деплоя.

## RED

- `tests/bitrix/salesPultWave1Guards.test.ts` (`W1-F`): `expected 2 to be 1` (подтверждена перезагрузка скрытой вкладки через 60 сек).
- `tests/bitrix/salesPultGate.test.ts`: `/plans.json` вернул `404` вместо `200`; `pipeToCalls` = `0` вместо `1`.
- `tests/bitrix/salesPultExternalPayloads.test.ts`: `renderPultBundle is not a function`; `safeJson` с `\!` не проходил `JSON.parse` (исправлено на `\u003c!--`).

## GREEN

- `npm run lint`, `npm run build`, `npx wrangler pages functions build`: без ошибок.
- `npx vitest run tests/bitrix/salesPult*.test.ts tests/automation/salesPultWorkflow.test.ts`: все тесты зелёные.
