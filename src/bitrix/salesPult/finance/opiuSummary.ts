// Сводка ОПиУ по группе компаний:
// - выделение столбца расходов прошлого года (в 2026 — «Расходы 2025 года»);
// - режим «Без внутригрупповых» (ВГО): выравнивание по общему закрытому периоду
//   и автоматическое исключение внутригрупповых оборотов по расшифровкам ОПиУ.
//
// Все названия компаний берутся динамически из отчётов книги — в коде их нет.

import { labelKey } from "./parseReport.js";
import type {
  OpiuBreakdownItem,
  OpiuEliminationItem,
  OpiuGroupSummary,
  OpiuReport,
  OpiuRow,
  OpiuSummaryCompanyRow,
  OpiuSummaryTotals,
  OpiuYearSummary
} from "./opiuTypes.js";

const NON_DEDUCTIBLE_RE = /(?:не\s+идущ|не\s+относим|не\s+принимаем)\S*\s+(?:на|к)\s+вычет/i;
const STATUTE_LIMIT_RE = /исков/i;
const PARTIAL_MONTHS_RE = /(\d{1,2})\s*мес/i;
const LEGAL_PREFIX_RE = /^(?:тоо|ип|ао|ооо|гкп|кгу|ргу|нао|llp)\s+/i;
const LEGAL_SUFFIX_RE = /\s+(?:тоо|ип|ао|ооо|llp)$/i;

function roundMoney(n: number): number {
  const r = Math.round(n);
  return Object.is(r, -0) ? 0 : r;
}

function roundRatio(n: number): number {
  const r = Math.round(n * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
}

function companyId(rep: OpiuReport, idx: number): string {
  return rep.id || `c${idx}`;
}

function companyName(rep: OpiuReport, idx: number): string {
  return rep.organization || rep.sheetName || `Компания ${idx + 1}`;
}

/**
 * Строит регулярное выражение для поиска компании группы в строках контрагентов других компаний.
 * Убирает организационно-правовую форму и допускает пробелы/точки/дефисы между частями названия
 * (например, «ТОО Тест-Бета.kz» матчит «Тест Бета kz», «Тест-Бета.kz», «ТОО Тест-Бета.kz»).
 */
export function buildOrgPattern(org: string): RegExp | null {
  let s = org.replace(/[«»"']/g, " ").replace(/\s+/g, " ").trim();
  s = s.replace(LEGAL_PREFIX_RE, "").replace(LEGAL_SUFFIX_RE, "").trim();
  if (s.length < 2) return null;

  const tokens = s
    .replace(/([a-zа-яё])([A-ZА-ЯЁ])/g, "$1 $2")
    .replace(/([a-zа-яё])(\d)/gi, "$1 $2")
    .replace(/(\d)([a-zа-яё])/gi, "$1 $2")
    .split(/[\s._-]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (!tokens.length) return null;

  const body = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s._-]*");
  return new RegExp(`(?<![a-zа-яё0-9])${body}(?![a-zа-яё0-9])`, "i");
}

function findRow(report: OpiuReport, code: string): OpiuRow | undefined {
  return report.rows.find((r) => r.code === code);
}

function sumMonthsUpTo(months: Record<string, number> | undefined, year: string, cutoffMonth: string): number {
  if (!months) return 0;
  let total = 0;
  const prefix = `${year}-`;
  for (const [ym, v] of Object.entries(months)) {
    if (ym.startsWith(prefix) && ym <= cutoffMonth) total += v;
  }
  return roundMoney(total);
}

function readRowAmount(
  row: OpiuRow | undefined,
  yrIdx: number,
  year: string,
  cutoffMonth: string | null,
  needsSlice: boolean
): number {
  if (!row || yrIdx < 0) return 0;
  if (needsSlice && cutoffMonth) {
    return sumMonthsUpTo(row.months, year, cutoffMonth);
  }
  const v = row.years[yrIdx];
  return v != null ? roundMoney(v) : 0;
}

function readItemAmount(
  item: OpiuBreakdownItem,
  yrIdx: number,
  year: string,
  cutoffMonth: string | null,
  needsSlice: boolean
): number {
  if (yrIdx < 0) return 0;
  if (needsSlice && cutoffMonth) {
    return sumMonthsUpTo(item.months, year, cutoffMonth);
  }
  return roundMoney(item.years[yrIdx] ?? 0);
}

function explicitPriorYearRow(rep: OpiuReport, prevYear: string): OpiuRow | undefined {
  const re = new RegExp(`расход\\S*\\s*(?:за\\s*)?${prevYear}|расход\\S*\\s+прошл`, "i");
  return rep.rows.find((r) => !r.isPercent && re.test(r.label));
}

function nonDeductible025Amount(
  rep: OpiuReport,
  yrIdx: number,
  year: string,
  cutoffMonth: string | null,
  needsSlice: boolean
): number {
  if (year !== "2026" || yrIdx < 0) return 0;
  const bd = rep.breakdowns["025"];
  if (!bd) return 0;
  let sum = 0;
  for (const item of bd.items) {
    if (NON_DEDUCTIBLE_RE.test(item.label) && !STATUTE_LIMIT_RE.test(item.label)) {
      sum += readItemAmount(item, yrIdx, year, cutoffMonth, needsSlice);
    }
  }
  return roundMoney(sum);
}

function leafItems(items: OpiuBreakdownItem[]): OpiuBreakdownItem[] {
  const out: OpiuBreakdownItem[] = [];
  for (const it of items) {
    if (it.children && it.children.length > 0) {
      out.push(...it.children);
    } else {
      out.push(it);
    }
  }
  return out;
}

function sumMatchingBreakdown(
  rep: OpiuReport,
  sectionKeys: string[],
  targetPattern: RegExp,
  yrIdx: number,
  year: string,
  cutoffMonth: string | null,
  needsSlice: boolean
): number {
  let total = 0;
  for (const secKey of sectionKeys) {
    const bd = rep.breakdowns[secKey];
    if (!bd) continue;
    for (const leaf of leafItems(bd.items)) {
      if (targetPattern.test(leaf.label)) {
        total += readItemAmount(leaf, yrIdx, year, cutoffMonth, needsSlice);
      }
    }
  }
  return roundMoney(total);
}

function formatCommonPeriodLabel(year: string, cutoffMonth: string | null, fallbackLabel: string): string {
  if (!cutoffMonth) return fallbackLabel;
  const m = Number(cutoffMonth.slice(5, 7));
  if (!Number.isFinite(m) || m <= 0 || m >= 12) return year;
  return `${m} мес. ${year}`;
}

function computeCompanyRows(
  reports: OpiuReport[],
  year: string,
  cutoffMonth: string | null,
  explicitMode: boolean
): {
  rows: OpiuSummaryCompanyRow[];
  totals: OpiuSummaryTotals;
  needsSliceByIdx: boolean[];
  yrIdxByIdx: number[];
} {
  const prevYear = String(Number(year) - 1);
  const needsSliceByIdx: boolean[] = [];
  const yrIdxByIdx: number[] = [];

  const rows: OpiuSummaryCompanyRow[] = reports.map((rep, idx) => {
    const yrIdx = rep.years.findIndex((y) => y.year === year);
    yrIdxByIdx.push(yrIdx);
    const yrObj = yrIdx >= 0 ? rep.years[yrIdx] : null;
    const lastMonth = yrObj?.months.length ? yrObj.months[yrObj.months.length - 1] : null;
    const needsSlice = Boolean(cutoffMonth && lastMonth && lastMonth > cutoffMonth);
    needsSliceByIdx.push(needsSlice);

    if (yrIdx < 0) {
      return {
        cid: companyId(rep, idx),
        name: companyName(rep, idx),
        period: "—",
        rev: 0,
        gross: 0,
        op: 0,
        priorYearExpenses: 0,
        net: 0,
        margin: null,
        ros: null
      };
    }

    const revRow = findRow(rep, "010");
    const grossRow = findRow(rep, "012");
    const opRow = findRow(rep, "020");
    const netRow = findRow(rep, "300") ?? findRow(rep, "200") ?? findRow(rep, "500");

    const rev = readRowAmount(revRow, yrIdx, year, cutoffMonth, needsSlice);
    const gross = readRowAmount(grossRow, yrIdx, year, cutoffMonth, needsSlice);
    const op = readRowAmount(opRow, yrIdx, year, cutoffMonth, needsSlice);
    const net = readRowAmount(netRow, yrIdx, year, cutoffMonth, needsSlice);

    const priorYearExpenses = explicitMode
      ? Math.abs(readRowAmount(explicitPriorYearRow(rep, prevYear), yrIdx, year, cutoffMonth, needsSlice))
      : nonDeductible025Amount(rep, yrIdx, year, cutoffMonth, needsSlice);

    let margin: number | null = rev ? roundRatio(gross / rev) : null;
    let ros: number | null = rev ? roundRatio(net / rev) : null;
    if (!needsSlice) {
      const marginRow = rep.rows.find((r) => labelKey(r.label) === "маржа");
      const rosRow = rep.rows.find((r) => labelKey(r.label) === "ros");
      if (marginRow && marginRow.years[yrIdx] != null) margin = marginRow.years[yrIdx]!;
      if (rosRow && rosRow.years[yrIdx] != null) ros = rosRow.years[yrIdx]!;
    }

    const period = needsSlice
      ? formatCommonPeriodLabel(year, cutoffMonth, yrObj?.label ?? year)
      : (yrObj?.label ?? "—");

    return {
      cid: companyId(rep, idx),
      name: companyName(rep, idx),
      period,
      rev,
      gross,
      op,
      priorYearExpenses,
      net,
      margin,
      ros
    };
  });

  const sumRev = roundMoney(rows.reduce((s, r) => s + r.rev, 0));
  const sumGross = roundMoney(rows.reduce((s, r) => s + r.gross, 0));
  const sumOp = roundMoney(rows.reduce((s, r) => s + r.op, 0));
  const sumPrior = roundMoney(rows.reduce((s, r) => s + r.priorYearExpenses, 0));
  const sumNet = roundMoney(rows.reduce((s, r) => s + r.net, 0));

  const totals: OpiuSummaryTotals = {
    rev: sumRev,
    gross: sumGross,
    op: sumOp,
    priorYearExpenses: sumPrior,
    net: sumNet,
    margin: sumRev ? roundRatio(sumGross / sumRev) : null,
    opMargin: sumRev ? roundRatio(sumOp / sumRev) : null,
    ros: sumRev ? roundRatio(sumNet / sumRev) : null
  };

  return { rows, totals, needsSliceByIdx, yrIdxByIdx };
}

/**
 * Строит годовую сводку по группе: обычная сумма + режим «Без внутригрупповых» (ВГО)
 * с выравниванием компаний по общему закрытому периоду и расшифровкой исключений.
 */
export function buildOpiuGroupSummary(reports: OpiuReport[]): OpiuGroupSummary {
  const yearSet = new Set<string>();
  for (const rep of reports) {
    for (const y of rep.years) yearSet.add(y.year);
  }
  const years = [...yearSet].sort();
  const latestYear = years.length ? years[years.length - 1] : "";
  const patterns = reports.map((rep, idx) => buildOrgPattern(companyName(rep, idx)));
  const byYear: Record<string, OpiuYearSummary> = {};

  for (const year of years) {
    const prevYear = String(Number(year) - 1);
    const hasExplicitPrior = reports.some((rep) => {
      const yrIdx = rep.years.findIndex((y) => y.year === year);
      const row = explicitPriorYearRow(rep, prevYear);
      return yrIdx >= 0 && row != null && Math.abs(row.years[yrIdx] ?? 0) >= 1;
    });

    const raw = computeCompanyRows(reports, year, null, hasExplicitPrior);
    const hasPrior = raw.totals.priorYearExpenses >= 1;
    const priorYearLabel = hasPrior ? `Расходы ${prevYear} года` : undefined;
    const priorYearSource = hasPrior ? (hasExplicitPrior ? "explicit" : "025") : undefined;

    // Общий закрытый период для ВГО:
    // - для прошлых завершённых лет (year !== latestYear) выравниваем только при явной подписи «N мес.»;
    // - для текущего года сначала смотрим на явную подпись «N мес.» (чтобы неактивная дочка не обрезала группу),
    //   а если явных подписей меньше maxLast нет — берём минимальный последний месяц среди компаний.
    const explicitCutoffs: string[] = [];
    const lastMonths: string[] = [];
    for (const rep of reports) {
      const yrObj = rep.years.find((y) => y.year === year);
      if (!yrObj) continue;
      const mMatch = yrObj.label.match(PARTIAL_MONTHS_RE);
      if (mMatch) {
        const mNum = Number(mMatch[1]);
        if (mNum >= 1 && mNum < 12) {
          explicitCutoffs.push(`${year}-${String(mNum).padStart(2, "0")}`);
        }
      }
      if (yrObj.months.length > 0) {
        lastMonths.push(yrObj.months[yrObj.months.length - 1]);
      }
    }
    const minLast = lastMonths.length ? [...lastMonths].sort()[0] : null;
    const maxLast = lastMonths.length ? [...lastMonths].sort()[lastMonths.length - 1] : null;
    const minExplicit = explicitCutoffs.length ? [...explicitCutoffs].sort()[0] : null;

    let cutoffMonth: string | null = null;
    if (minExplicit && maxLast && minExplicit < maxLast) {
      cutoffMonth = minExplicit;
    } else if (year === latestYear && minLast && maxLast && minLast < maxLast) {
      cutoffMonth = minLast;
    }
    const alignedToCommonPeriod = cutoffMonth !== null;
    const commonPeriodLabel = formatCommonPeriodLabel(year, cutoffMonth, year);

    const common = alignedToCommonPeriod
      ? computeCompanyRows(reports, year, cutoffMonth, hasExplicitPrior)
      : raw;

    // Внутригрупповые исключения (ВГО) по всем парам (продавец → покупатель)
    const eliminations: OpiuEliminationItem[] = [];
    const claimedOtherInc = new Set<string>(); // `${sellerIdx}:${itemIdx}`
    let adjRev = 0;
    let adjGross = 0;
    let adjOp = 0;

    for (let sIdx = 0; sIdx < reports.length; sIdx++) {
      const seller = reports[sIdx];
      const sellerPattern = patterns[sIdx];
      const sYrIdx = common.yrIdxByIdx[sIdx];
      if (!sellerPattern || sYrIdx < 0) continue;

      for (let bIdx = 0; bIdx < reports.length; bIdx++) {
        if (sIdx === bIdx) continue;
        const buyer = reports[bIdx];
        const buyerPattern = patterns[bIdx];
        const bYrIdx = common.yrIdxByIdx[bIdx];
        if (!buyerPattern || bYrIdx < 0) continue;

        const rev010 = sumMatchingBreakdown(
          seller,
          ["010"],
          buyerPattern,
          sYrIdx,
          year,
          cutoffMonth,
          common.needsSliceByIdx[sIdx]
        );
        const opExp = sumMatchingBreakdown(
          buyer,
          ["013", "014"],
          sellerPattern,
          bYrIdx,
          year,
          cutoffMonth,
          common.needsSliceByIdx[bIdx]
        );
        const namedOtherInc = sumMatchingBreakdown(
          seller,
          ["024"],
          buyerPattern,
          sYrIdx,
          year,
          cutoffMonth,
          common.needsSliceByIdx[sIdx]
        );

        let remRev010 = rev010;
        let remOpExp = opExp;

        // 1. Проверяем зеркальную пару «Прочие доходы 024 ↔ Операционные расходы 013/014»
        // (например, аренда транспорта: у покупателя в 014 указан продавец, а у продавца в 024
        // статья без контрагента с точно такой же суммой). Проверяем ДО 010↔014, чтобы не
        // смешать небольшую товарную продажу (010) с арендой (024).
        if (remOpExp >= 1) {
          let matched024 = 0;
          if (namedOtherInc >= 1) {
            matched024 = Math.min(remOpExp, namedOtherInc);
          } else {
            const bd024 = seller.breakdowns["024"];
            if (bd024) {
              const tol = Math.max(100, remOpExp * 0.001);
              const leaves024 = leafItems(bd024.items);
              const hitIdx = leaves024.findIndex((it, i) => {
                if (claimedOtherInc.has(`${sIdx}:${i}`)) return false;
                const amt = readItemAmount(it, sYrIdx, year, cutoffMonth, common.needsSliceByIdx[sIdx]);
                return amt >= 1 && Math.abs(amt - remOpExp) <= tol;
              });
              if (hitIdx >= 0) {
                claimedOtherInc.add(`${sIdx}:${hitIdx}`);
                matched024 = remOpExp;
              }
            }
          }
          if (matched024 >= 1) {
            eliminations.push({
              sellerId: companyId(seller, sIdx),
              sellerName: companyName(seller, sIdx),
              buyerId: companyId(buyer, bIdx),
              buyerName: companyName(buyer, bIdx),
              kind: "other-income",
              detail: "Прочие доходы ↔ расходы (024 ↔ 014)",
              amount: roundMoney(matched024)
            });
            // Исключаем 014 у покупателя (+op) и 024 у продавца (net не меняется)
            adjOp += roundMoney(matched024);
            remOpExp = roundMoney(remOpExp - matched024);
          }
        }

        // 2. Зеркальные услуги/лицензии внутри группы: Выручка 010 ↔ Расходы 013/014
        const matchedServices = Math.min(remRev010, remOpExp);
        if (matchedServices >= 1) {
          eliminations.push({
            sellerId: companyId(seller, sIdx),
            sellerName: companyName(seller, sIdx),
            buyerId: companyId(buyer, bIdx),
            buyerName: companyName(buyer, bIdx),
            kind: "services",
            detail: "Услуги (010 ↔ 013/014)",
            amount: roundMoney(matchedServices)
          });
          // Выручка и валовая прибыль уменьшаются, операционные расходы тоже уменьшаются -> операц. и чист. прибыль не меняются
          adjRev -= roundMoney(matchedServices);
          adjGross -= roundMoney(matchedServices);
          remRev010 = roundMoney(remRev010 - matchedServices);
          remOpExp = roundMoney(remOpExp - matchedServices);
        }

        // 3. Остаток внутригрупповой выручки 010 (перепродажа товаров): Выручка 010 ↔ Себестоимость 011
        if (remRev010 >= 1) {
          eliminations.push({
            sellerId: companyId(seller, sIdx),
            sellerName: companyName(seller, sIdx),
            buyerId: companyId(buyer, bIdx),
            buyerName: companyName(buyer, bIdx),
            kind: "goods",
            detail: "Товары (010 ↔ 011)",
            amount: roundMoney(remRev010)
          });
          // Убираем из выручки и себестоимости поровну -> валовая, операц. и чист. прибыль не меняются
          adjRev -= roundMoney(remRev010);
        }
      }
    }

    eliminations.sort((a, b) => b.amount - a.amount);

    const elimRev = roundMoney(common.totals.rev + adjRev);
    const elimGross = roundMoney(common.totals.gross + adjGross);
    const elimOp = roundMoney(common.totals.op + adjOp);
    const elimNet = common.totals.net;
    const elimTotals: OpiuSummaryTotals = {
      rev: elimRev,
      gross: elimGross,
      op: elimOp,
      priorYearExpenses: common.totals.priorYearExpenses,
      net: elimNet,
      margin: elimRev ? roundRatio(elimGross / elimRev) : null,
      opMargin: elimRev ? roundRatio(elimOp / elimRev) : null,
      ros: elimRev ? roundRatio(elimNet / elimRev) : null
    };

    byYear[year] = {
      year,
      ...(priorYearLabel ? { priorYearLabel, priorYearSource } : {}),
      raw: {
        rows: raw.rows,
        totals: raw.totals
      },
      eliminated: {
        periodLabel: commonPeriodLabel,
        alignedToCommonPeriod,
        rows: common.rows,
        adjustment: {
          rev: roundMoney(adjRev),
          gross: roundMoney(adjGross),
          op: roundMoney(adjOp),
          net: 0
        },
        totals: elimTotals,
        eliminations,
        hasGoodsElimination: eliminations.some((e) => e.kind === "goods")
      }
    };
  }

  return { years, byYear };
}
