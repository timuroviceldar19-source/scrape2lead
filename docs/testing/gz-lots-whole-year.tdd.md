# TDD evidence: GZ automation searches lots by whole year

## The defect

The lots branch of `GZ daily plans and lots` searched `procurement.gov.kz/ru/search/lots` with
`filter[year]` + `filter[month]` for each month of the rolling window (`periodMonths: 6`, starting with the
current month). On the portal `filter[month]` is the **plan month** of the lot. A repeat announcement
(`-ОК2`, `-ЗЦП3`, `-ОИ2`…) is published after that month, so the robot never saw it, and a first
announcement published late was missed the same way.

Seen on 02.12.2026:

- On 01.12 the November plan month left the window: exported lot rows dropped from 80–92 to 1–19.
- A scan of the portal with the robot's 16 queries for plan months January–November 2026, open statuses,
  `minAmount`, stop-list and quantity rules applied: **31 open lots worth 556 million ₸ were not in the lots
  funnel (C43)**. 19 (137 million) have November in the plan and were lost on 01.12; 12 (419 million) have
  September–October and were never seen. The largest is `84641739-ОК2`, 450 PCs for 247.5 million ₸.
  21 of them have an earlier announcement of the same lot in C43, 15 have a plan deal in C9, 6 have nothing.
- Without `filter[month]` the portal returns every month of the year: `компьютер`, year 2026, open
  statuses — 64 records = 51 (January–November) + 13 (December).

Plans are not affected the same way: only one new plan point with a past month appeared after 01.12
(a maintenance service, filtered anyway).

## Decisions

- `exportGoszakupLotsByNstru` gets `wholeYear`. When set, it runs one search per query and year without
  `filter[month]` (`lotSearchMonths` returns `[null]`). `buildLotsNstruSearchUrl` accepts `month: null`.
- Automation (`exportLotsForPeriods`) always passes `wholeYear: true`; the rolling window now only decides
  which years are searched. This also cuts lot requests: 16 per year instead of 16 per month.
- The CLI `kz-export-goszakup-lots-by-nstru.mts` and the contract exporter keep month searches.
- A whole-year search does not know the plan month: the «Месяц» column is empty and the deal comment
  omits «Месяц поставки». A skipped whole-year query carries `months: []` and the Step Summary shows
  «весь год».
- `looksLikeIgnoredEnstruFilter` had to change. It flagged a page with more than 3 distinct lot names.
  A whole-year page of a valid code (262013.000.000011: 44 × «Компьютер» plus free-text names like
  «Согласно технической спецификации») tripped it and 64 lots would have been dropped. Now the filter
  counts as ignored only when there are more than 3 names **and** none covers half of the page
  (an unknown code, 262013.000.000013, gives 43 names on 50 rows, the most common 7 times).
- A whole-year search also finds stale lots: the portal can keep «Опубликован (прием ценовых предложений)»
  for months after the bid window closed (`83062300-ЗЦП1`, window 12–16.02.2026). `bitrix-push-gz-lots.mts`
  no longer creates a **new** deal when the registry window has ended (`isBidWindowClosed`, Almaty time);
  it counts as `filtered`. An unknown end date changes nothing — the deal is created as before. Existing
  deals are updated as before.

## RED/GREEN evidence

| Behaviour | Test | RED | GREEN |
|---|---|---|---|
| URL without `filter[month]` for `month: null` | `tests/kz/goszakupLotsNstruExporter.test.ts` | `filter[month]=null` in URL | passed |
| One whole-year search per query with `wholeYear` | same, `lotSearchMonths` | not exported | passed |
| Valid code with free-text names is not treated as ignored | same | flagged as ignored | passed |
| Unfiltered page with no dominant name is still ignored | same | — | passed |
| Automation asks for whole years, once per year of the window; plans keep months | `tests/automation/gzPartialPeriods.test.ts` | `wholeYear` undefined | passed |
| Skipped whole-year query reads «весь год» in the Summary | `tests/automation/runSummary.test.ts` | «2026: » | passed |
| A new lot deal is not created when the bid window has ended; unknown end date is not guessed | `tests/bitrix/gzLotDates.test.ts` | `isBidWindowClosed` missing | 13/13 passed |

Full suite: 2557 passed, 1 failed (`kgdReport`, needs local `python` with reportlab — known, see AGENTS.md).
`npm run lint` and `npm run build` are clean.

## Live check (02.12.2026, from a Mac)

- Real `exportLots` from this branch on the current window (2026: 12; 2027: 1–5): 32 queries (16 × 2 years),
  0 skipped, **87 rows in 3.4 minutes** (the month-by-month export took 12–25 minutes on GitHub).
  262013.000.000013 is skipped as an unknown code, 262013.000.000011 is collected.
- `bitrix-push-gz-lots.mts` dry-run (`--no-company`) against Bitrix on that export: **38 new lot deals
  worth 673 million ₸**, 30 existing, 17 filtered (quantity rules, plus `83062300-ЗЦП1` with a closed
  window), 0 failed. All 31 open lots from the scan above are among the 38; the rest are new
  announcements found only by ENSTRU code (free-text names such as «Согласно технической спецификации»)
  and three НЦКДА repair works matched by «учебного оборудования».
