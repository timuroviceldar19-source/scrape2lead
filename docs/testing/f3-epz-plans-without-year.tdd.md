# TDD evidence: F3 collects EPZ plan items without a plan year

## The defect

From 25.11.2026 the F3 funnel received nothing new. Measured against the live EPZ API on 02.12.2026:

- Since about April 2026, new approved Samruk (SKK) items and almost all MITWORK items come with
  `plan_year_id: []` in the listing, and `year`/`month` are `null` in the card. The newest SKK item
  tagged 2026 is id 21334788 (15.04.2026).
- The collector queried only `plan_year_id=<resolved id>` (12 = 2026), so it saw a frozen April snapshot.
- Approved items per keyword (systems 2+3, status 2):

| Keyword | `plan_year_id=12` | `plan_year_id__isnull=true` |
|---|---|---|
| Компьютер | 971 | 3556 |
| Ноутбук | 48 | 304 |
| 262011 | 0 | 76 |
| Доска специальная | 2 | 10 |
| Интерактивная панель | 7 | 30 |
| Панель жидкокристаллическая | 1 | 0 |
| Моноблок | 0 | 0 |

- `plan_year_id__isnull=true` is honoured by the API; `id__gte`/`id__gt` are not, and offset above 10 000
  is refused — the largest year-less keyword is far below that.
- A one-off backfill on 02.12.2026 pushed the missed items: 143 eligible, 65 new deals, the rest duplicates.

A second defect follows from the first. `rollingMonths = 7`, so from January 2027 the window holds only
2027. No approved SKK/MITWORK item carries 2027, the probe cannot resolve it, and the old gate turned that into
`plan-year:2027:unresolved_current_year` plus `plan-year:none_resolved_for:2027` — every daily run would
have been blocked from 1 January.

## Decisions

- The collector runs one more `plan-items` pass per keyword with `plan_year_id__isnull=true`. Year-less
  records have `collectionPlanYear = null`, so the detail cannot report a year conflict; the card's year,
  when present, goes through the usual window check (old 2018–2024 plans re-uploaded without a list year are
  rejected as `year_outside_window`).
- A `plan-items` query never goes out without a year filter: `planYear: null` means "without a year".
- A row with a `plan_year_id` in the year-less pass means the source ignored the filter: the run is marked
  incomplete (`plan-items:no-year:<keyword>:row_has_plan_year`) and the row is skipped.
- `completeness.plansWithoutYear` counts rows of the year-less pass; the workbook shows it as
  `collection:plans_without_year`.
- The year gate moved from the export script into `assessPlanYearResolution` so it can be tested. An
  unresolved current year no longer blocks when the probe is healthy — no probe errors and at least one
  plan-year id recognised as some year (`observedYears`): then there are no items tagged with that year,
  and year-less items are collected anyway (warning `plan-year:<year>:not_in_source`). If the probe
  recognised no year at all, the source format may have changed, and the run still blocks.

## RED/GREEN evidence

| Behaviour | Test | RED | GREEN |
|---|---|---|---|
| Year-less pass queries `plan_year_id__isnull=true`, status 2, systems 2+3, records keep a null year | `tests/kz/procurementCollector.test.ts` | 3 new tests failed | 6/6 passed |
| Year-less pass runs even when no plan year resolved | same | failed | passed |
| A dated row in the year-less pass blocks | same | failed | passed |
| Probe keeps every id it mapped to a year | `tests/kz/procurementPlanYears.test.ts` | `observedYears` undefined | 13/13 passed |
| Current year missing with a healthy probe warns; with a blind probe or probe errors blocks | same | `assessPlanYearResolution` missing | passed |

Full suite: 2546 passed, 1 failed (`kgdReport`, needs local `python` with reportlab — known, see AGENTS.md).

## Live check (02.12.2026, no Bitrix writes)

`kz-export-procurement.mts --config config/procurement-sources.f3.json`: 40 s, 75 pages, complete,
3976 year-less rows, 378 details (0 failed), data 190 (144 without a year + 46 for 2026), review 21,
warnings unchanged (`plan-year:2027:not_open_yet`, cameral control unavailable).
`bitrix-push-procurement.mts` dry-run on that report: create 0, update 104, duplicate 86, failed 0 — the
backfilled deals are recognised, so the next daily run will not duplicate them.
