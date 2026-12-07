// Разбор бухгалтерского баланса (листы «Баланс_*» и «Расш. Баланса_*») из книги финансовой отчётности.
//
// Как устроена книга:
// - Лист «Баланс_<суффикс>»: форма № 1-Б («Активы», «Обязательство и капитал») со столбцами дат среза
//   (например 31.12.2023 … 30.11.2026). Активные строки ссылаются формулой на 1–3 блока на «Расш. Баланса_<суффикс>».
// - Лист «Расш. Баланса_<суффикс>»: блоки расшифровок по счетам («Счет 1000 …», «Счет 1210 …», …)
//   со строкой «Итого» и детализацией (1 уровень — субсчета/контрагенты; 2 уровня — жирные субсчета -> контрагенты/сотрудники),
//   а также одиночные строки счетов (2400, 5000, 5600, 5700 + незакрытые счета классов 6 и 7).
//
// В сообщениях об ошибках и предупреждениях нет сумм и названий компаний/контрагентов (лог Actions публичный).

import type ExcelJS from "exceljs";
import { labelKey } from "./parseReport.js";
import type {
  BalanceBreakdownItem,
  BalanceBreakdownSection,
  BalanceDateColumn,
  BalanceReport,
  BalanceRow,
  BalanceRowKind
} from "./balanceTypes.js";

const DAY_MS = 86_400_000;
const BALANCE_SHEET_RE = /^баланс(?:_(.+))?$/i;
const RASH_BALANCE_REF_RE = /['"]?Расш\.?\s*Баланс[а-яё]*(?:_[^'"!]+)?['"]?!\$?[A-Z]+\$?(\d+)/gi;
const ROMAN_SUBSECTION_RE = /^(?:[IVX]+)\.\s+/;

function isBalanceSheetName(name: string): boolean {
  const trimmed = name.trim();
  if (/конс/i.test(trimmed)) return false;
  return BALANCE_SHEET_RE.test(trimmed);
}

function sheetIdFromBalanceName(name: string): string {
  const m = name.trim().match(BALANCE_SHEET_RE);
  const suffix = m?.[1]?.trim();
  if (!suffix) return "main";
  return suffix.toLowerCase().replace(/[^a-zа-яё0-9]+/gi, "-").replace(/^-|-$/g, "") || "company";
}

function isoDayFromValue(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    const rounded = new Date(Math.round(v.getTime() / DAY_MS) * DAY_MS);
    const y = rounded.getUTCFullYear();
    if (y >= 2000 && y <= 2100) return rounded.toISOString().slice(0, 10);
    return null;
  }
  if (typeof v === "string") {
    const m = v.trim().match(/^(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("result" in o) return isoDayFromValue(o.result);
  }
  return null;
}

function formatDateLabel(iso: string): string {
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "string") return v.replace(/\s+/g, " ").trim();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("result" in o) return cellText(o.result);
    if (Array.isArray(o.richText)) {
      return (o.richText as Array<{ text?: string }>).map((t) => t.text ?? "").join("").replace(/\s+/g, " ").trim();
    }
    if (typeof o.text === "string") return o.text.replace(/\s+/g, " ").trim();
  }
  return "";
}

function cellNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("result" in o) {
      return typeof o.result === "number" && Number.isFinite(o.result) ? o.result : null;
    }
  }
  return null;
}

function cellFormula(v: unknown): string {
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.formula === "string") return o.formula;
  }
  return "";
}

function roundMoney(n: number): number {
  const r = Math.round(n);
  return Object.is(r, -0) ? 0 : r;
}

function roundRatio(n: number): number {
  const r = Math.round(n * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
}

function findOrganization(ws: ExcelJS.Worksheet, headerRow: number): string | undefined {
  for (let r = 1; r < headerRow; r++) {
    const row = ws.getRow(r);
    for (let c = 1; c <= Math.min(ws.columnCount, 15); c++) {
      const raw = cellText(row.getCell(c).value);
      if (labelKey(raw).includes("наименование организации")) {
        const inline = raw.match(/наименование\s+организации\s*[:：\-–—]\s*(.+)$/i);
        if (inline?.[1]?.trim()) return inline[1].trim();
        for (let k = c + 1; k <= Math.min(ws.columnCount, c + 10); k++) {
          const val = cellText(row.getCell(k).value);
          if (val && !labelKey(val).includes("наименование организации")) return val;
        }
      }
    }
  }
  return undefined;
}

function findPairedRashBalanceSheet(
  sheets: ExcelJS.Worksheet[],
  balanceSheetName: string
): ExcelJS.Worksheet | undefined {
  const m = balanceSheetName.trim().match(BALANCE_SHEET_RE);
  const suffix = m?.[1]?.trim();
  const suffixKey = suffix ? labelKey(suffix) : "";

  if (suffixKey) {
    return sheets.find((ws) => {
      const sm = ws.name.trim().match(/^расш\.?\s*баланс[а-яё]*_(.+)$/i);
      return Boolean(sm && labelKey(sm[1]) === suffixKey);
    });
  }
  return sheets.find((ws) => /^расш\.?\s*баланс[а-яё]*$/i.test(ws.name.trim()));
}

interface DateColMeta {
  col: number;
  date: string;
  label: string;
}

function findBalanceHeader(ws: ExcelJS.Worksheet): {
  headerRow: number;
  labelCol: number;
  codeCol: number;
  dateCols: DateColMeta[];
} | null {
  const maxScan = Math.min(ws.rowCount, 35);
  for (let r = 1; r <= maxScan; r++) {
    const row = ws.getRow(r);
    let codeCol = -1;
    let labelCol = -1;
    for (let c = 1; c <= Math.min(ws.columnCount, 15); c++) {
      const k = labelKey(cellText(row.getCell(c).value));
      if (!k) continue;
      if (k === "код строки") {
        codeCol = c;
        break;
      }
      if (labelCol < 0 && (k === "активы" || k === "наименование показателя" || k === "наименование показателей")) {
        labelCol = c;
      }
    }
    if (codeCol < 0) continue;
    if (labelCol < 0) labelCol = 2;

    const dateCols: DateColMeta[] = [];
    const seen = new Set<string>();
    for (let c = codeCol + 1; c <= ws.columnCount; c++) {
      const iso = isoDayFromValue(row.getCell(c).value);
      if (iso && !seen.has(iso)) {
        seen.add(iso);
        dateCols.push({ col: c, date: iso, label: formatDateLabel(iso) });
      }
    }
    if (dateCols.length) {
      dateCols.sort((a, b) => a.date.localeCompare(b.date));
      return { headerRow: r, labelCol, codeCol, dateCols };
    }
  }
  return null;
}

function findRashDateCols(ws: ExcelJS.Worksheet, targetDates: DateColMeta[]): {
  nameCol: number;
  cols: number[];
} | null {
  const maxScan = Math.min(ws.rowCount, 15);
  for (let r = 1; r <= maxScan; r++) {
    const row = ws.getRow(r);
    const byDate = new Map<string, number>();
    let firstDateCol = -1;
    for (let c = 1; c <= Math.min(ws.columnCount, 15); c++) {
      const iso = isoDayFromValue(row.getCell(c).value);
      if (iso && !byDate.has(iso)) {
        byDate.set(iso, c);
        if (firstDateCol < 0) firstDateCol = c;
      }
    }
    if (firstDateCol > 1 && targetDates.every((d) => byDate.has(d.date))) {
      return {
        nameCol: firstDateCol - 1,
        cols: targetDates.map((d) => byDate.get(d.date)!)
      };
    }
  }
  return null;
}

interface ParsedBalanceBlock {
  title: string;
  values: number[];
  items: BalanceBreakdownItem[];
  hasGroups: boolean;
}

function readValues(row: ExcelJS.Row, cols: number[]): number[] {
  return cols.map((c) => {
    const n = cellNumber(row.getCell(c).value);
    return n !== null ? roundMoney(n) : 0;
  });
}

function hasNonZero(vals: number[]): boolean {
  return vals.some((v) => v !== 0);
}

function parseRefBlock(
  rashWs: ExcelJS.Worksheet,
  refRow: number,
  nameCol: number,
  dateCols: number[]
): ParsedBalanceBlock | null {
  if (refRow < 1 || refRow > rashWs.rowCount) return null;
  const row = rashWs.getRow(refRow);
  const curLabel = cellText(row.getCell(nameCol).value);
  if (!curLabel) return null;
  const curValues = readValues(row, dateCols);
  const curKey = labelKey(curLabel);

  // Вариант A: строка «Итого» блока счёта (заголовок счёта строкой выше, детализация ниже).
  if (curKey === "итого") {
    const prevLabel = refRow > 1 ? cellText(rashWs.getRow(refRow - 1).getCell(nameCol).value) : "";
    const title = prevLabel || curLabel;

    const rawDetails: Array<{ label: string; isBold: boolean; values: number[] }> = [];
    for (let r = refRow + 1; r <= rashWs.rowCount; r++) {
      const dr = rashWs.getRow(r);
      if (isoDayFromValue(dr.getCell(dateCols[0]).value)) break;
      const lbl = cellText(dr.getCell(nameCol).value);
      const vals = readValues(dr, dateCols);
      if (!lbl && !hasNonZero(vals)) break;
      if (!lbl) continue;
      if (/^(?:всего|разница)(?=\s|[(:.,;]|$)/i.test(lbl)) break;
      rawDetails.push({
        label: lbl,
        isBold: Boolean(dr.getCell(nameCol).font?.bold),
        values: vals
      });
    }

    const hasBold = rawDetails.some((d) => d.isBold);
    const hasRegular = rawDetails.some((d) => !d.isBold);

    if (hasBold && hasRegular) {
      const items: BalanceBreakdownItem[] = [];
      let currentGroup: BalanceBreakdownItem | null = null;
      for (const d of rawDetails) {
        if (d.isBold) {
          currentGroup = { label: d.label, values: d.values, children: [] };
          items.push(currentGroup);
        } else if (hasNonZero(d.values)) {
          if (currentGroup) {
            currentGroup.children!.push({ label: d.label, values: d.values });
          } else {
            items.push({ label: d.label, values: d.values });
          }
        }
      }
      const cleaned = items
        .map((g) => ({
          label: g.label,
          values: g.values,
          ...(g.children?.length ? { children: g.children } : {})
        }))
        .filter((g) => hasNonZero(g.values) || Boolean(g.children?.length));
      return {
        title,
        values: curValues,
        items: cleaned,
        hasGroups: cleaned.some((g) => Boolean(g.children?.length))
      };
    }

    const flat = rawDetails
      .filter((d) => hasNonZero(d.values))
      .map((d) => ({ label: d.label, values: d.values }));
    return {
      title,
      values: curValues,
      items: flat,
      hasGroups: false
    };
  }

  // Вариант B: одиночная строка счёта (2400, 5000, 5600, 5700).
  // Для 5700 проверяем, ссылается ли формула на строку сразу ниже (незакрытые счета классов 6 и 7).
  const nextRowIdx = refRow + 1;
  const refsNextRow = dateCols.some((c) => {
    const f = cellFormula(row.getCell(c).value);
    return Boolean(f && new RegExp(`[A-Z]\\$?${nextRowIdx}(?!\\d)`, "i").test(f));
  });

  if (refsNextRow && nextRowIdx <= rashWs.rowCount) {
    const nextRow = rashWs.getRow(nextRowIdx);
    const nextLabel = cellText(nextRow.getCell(nameCol).value);
    const nextValues = readValues(nextRow, dateCols);
    const subItems: BalanceBreakdownItem[] = [];
    for (let r = nextRowIdx + 1; r <= rashWs.rowCount; r++) {
      const dr = rashWs.getRow(r);
      const lbl = cellText(dr.getCell(nameCol).value);
      const vals = readValues(dr, dateCols);
      if (!lbl && !hasNonZero(vals)) break;
      if (!lbl || dr.getCell(nameCol).font?.bold || /^(?:всего|разница)(?=\s|[(:.,;]|$)/i.test(lbl)) break;
      if (hasNonZero(vals)) subItems.push({ label: lbl, values: vals });
    }
    const items: BalanceBreakdownItem[] = [];
    const closedValues = curValues.map((v, i) => roundMoney(v - nextValues[i]));
    if (hasNonZero(closedValues)) {
      const acctMatch = curLabel.match(/^(\d{4})\b/);
      const closedLabel = acctMatch ? `Закрытый результат на счёте ${acctMatch[1]}` : "Закрытый результат";
      items.push({ label: closedLabel, values: closedValues });
    }
    if (nextLabel && (hasNonZero(nextValues) || subItems.length > 0)) {
      items.push({
        label: nextLabel,
        values: nextValues,
        ...(subItems.length ? { children: subItems } : {})
      });
    }
    return {
      title: curLabel,
      values: curValues,
      items,
      hasGroups: items.some((x) => Boolean(x.children?.length))
    };
  }

  return {
    title: curLabel,
    values: curValues,
    items: [],
    hasGroups: false
  };
}

function extractRashRefs(row: ExcelJS.Row, dateCols: DateColMeta[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const dc of dateCols) {
    const f = cellFormula(row.getCell(dc.col).value);
    if (!f) continue;
    for (const m of f.matchAll(RASH_BALANCE_REF_RE)) {
      const r = Number(m[1]);
      if (r > 0 && !seen.has(r)) {
        seen.add(r);
        out.push(r);
      }
    }
    if (out.length) break;
  }
  return out;
}

function parseSingleBalanceSheet(
  balanceWs: ExcelJS.Worksheet,
  rashWs: ExcelJS.Worksheet | undefined
): BalanceReport | null {
  const header = findBalanceHeader(balanceWs);
  if (!header) return null;

  const { headerRow, labelCol, codeCol, dateCols } = header;
  const organization = findOrganization(balanceWs, headerRow);
  const dates: BalanceDateColumn[] = dateCols.map((d) => ({ date: d.date, label: d.label }));
  const lastIdx = dates.length - 1;

  const rows: BalanceRow[] = [];
  const refsByRowIdx = new Map<number, number[]>();
  const nullVals = () => dates.map(() => null);

  rows.push({
    code: "SEC_ASSETS",
    label: "Активы",
    kind: "section",
    values: nullVals()
  });

  let seenPassivSection = false;
  let totalRowsCount = 0;

  for (let r = headerRow + 1; r <= balanceWs.rowCount; r++) {
    const row = balanceWs.getRow(r);
    const label = cellText(row.getCell(labelCol).value);
    const codeRaw = cellText(row.getCell(codeCol).value);
    const k = labelKey(label);

    if (k.startsWith("статус проверки") || k.startsWith("руководитель") || k.startsWith("главный бухгалтер")) {
      break;
    }
    if (!label) continue;

    // Заголовок второй половины баланса («Обязательство и капитал»)
    if (k.includes("обязательств") && k.includes("капитал") && labelKey(codeRaw) === "код строки") {
      seenPassivSection = true;
      rows.push({
        code: "SEC_LIAB_EQ",
        label: "Обязательства и капитал",
        kind: "section",
        values: nullVals()
      });
      continue;
    }

    // Подразделы I..V
    if (ROMAN_SUBSECTION_RE.test(label) && !codeRaw) {
      rows.push({
        code: `SUB_${rows.length}`,
        label,
        kind: "subsection",
        values: nullVals()
      });
      continue;
    }

    const values: Array<number | null> = dateCols.map((dc) => {
      const n = cellNumber(row.getCell(dc.col).value);
      return n !== null ? roundMoney(n) : 0;
    });
    const anyNonZero = values.some((v) => v !== null && v !== 0);
    const isBold = Boolean(row.getCell(labelCol).font?.bold);

    // Итоговые строки «БАЛАНС (...)»
    if (/^баланс(?=\s|[(:.,;]|$)/i.test(label)) {
      totalRowsCount++;
      const isAssetsTotal = !seenPassivSection && totalRowsCount === 1;
      rows.push({
        code: isAssetsTotal ? "ASSETS" : "LIAB_EQ",
        label: isAssetsTotal ? "БАЛАНС (Активы)" : "БАЛАНС (Обязательства и капитал)",
        kind: "total",
        values
      });
      continue;
    }

    // Пропускаем вспомогательную пустую строку «Итоговая прибыль/ итоговый убыток» без кода перед БАЛАНС
    if (!codeRaw && !anyNonZero) continue;

    let kind: BalanceRowKind = "item";
    if (isBold && (/^(?:итого|всего)(?=\s|[(:.,;]|$)/i.test(label) || ["100", "200", "300", "400", "420", "500"].includes(codeRaw))) {
      kind = "subtotal";
    }

    const code = /^\d{3}$/.test(codeRaw) ? codeRaw : `R${r}`;
    const isEmpty = kind === "item" && !anyNonZero;
    const rowIdx = rows.length;
    rows.push({
      code,
      label,
      kind,
      values,
      ...(isEmpty ? { isEmpty: true } : {})
    });

    if (kind === "item") {
      const refs = extractRashRefs(row, dateCols);
      if (refs.length) refsByRowIdx.set(rowIdx, refs);
    }
  }

  const assetsRow = rows.find((r) => r.code === "ASSETS");
  const liabEqRow = rows.find((r) => r.code === "LIAB_EQ");
  const assetsLast = assetsRow?.values[lastIdx] ?? 0;

  // Заполняем долю % от валюты баланса на последнюю дату
  if (Math.abs(assetsLast) >= 1) {
    for (const row of rows) {
      if (row.kind === "section" || row.kind === "subsection") continue;
      const v = row.values[lastIdx];
      row.share = v !== null ? roundRatio(v / assetsLast) : null;
    }
  }

  const warnings: string[] = [];
  let isBalanced = true;
  if (assetsRow && liabEqRow) {
    for (let i = 0; i < dates.length; i++) {
      const a = assetsRow.values[i] ?? 0;
      const p = liabEqRow.values[i] ?? 0;
      if (Math.abs(a - p) > 10) {
        isBalanced = false;
        warnings.push(`баланс (${dates[i].label}): активы не сходятся с пассивами`);
      }
    }
  }

  // Привязываем расшифровки из «Расш. Баланса_*»
  const breakdowns: Record<string, BalanceBreakdownSection> = {};
  if (rashWs) {
    const rashCols = findRashDateCols(rashWs, dateCols);
    if (rashCols) {
      for (const [rowIdx, refs] of refsByRowIdx.entries()) {
        const row = rows[rowIdx];
        const blocks = refs
          .map((rr) => parseRefBlock(rashWs, rr, rashCols.nameCol, rashCols.cols))
          .filter((b): b is ParsedBalanceBlock => b !== null);
        if (!blocks.length) continue;

        const sumValues = dates.map((_, i) => roundMoney(blocks.reduce((s, b) => s + (b.values[i] ?? 0), 0)));
        for (let i = 0; i < dates.length; i++) {
          const rv = row.values[i] ?? 0;
          if (Math.abs(rv - sumValues[i]) > 100) {
            warnings.push(`строка ${row.code} (${dates[i].label}): итог расшифровки отличается от баланса`);
          }
        }

        let items: BalanceBreakdownItem[];
        let hasGroups: boolean;
        if (blocks.length === 1) {
          items = blocks[0].items;
          hasGroups = blocks[0].hasGroups;
        } else {
          items = blocks
            .filter((b) => hasNonZero(b.values) || b.items.length > 0)
            .map((b) => ({
              label: b.title,
              values: b.values,
              ...(b.items.length ? { children: b.items } : {})
            }));
          hasGroups = items.some((x) => Boolean(x.children?.length));
        }

        if (items.length > 0) {
          const key = row.code;
          row.breakdownKey = key;
          breakdowns[key] = {
            key,
            title: blocks.length === 1 ? blocks[0].title : row.label,
            values: sumValues,
            hasGroups,
            items
          };
        }
      }
    }
  }

  return {
    id: sheetIdFromBalanceName(balanceWs.name),
    sheetName: balanceWs.name.trim(),
    ...(organization ? { organization } : {}),
    unitLabel: "тенге",
    asOfLabel: dates[lastIdx].label,
    dates,
    rows,
    breakdowns,
    isBalanced,
    warnings
  };
}

/**
 * Разбирает все листы «Баланс_*» (индивидуальные компании, без консолидированного)
 * вместе с парными «Расш. Баланса_*». Возвращает пустой массив, если в книге нет листов баланса.
 */
export function parseBalanceWorkbookAll(workbook: ExcelJS.Workbook): BalanceReport[] {
  const readableSheets = workbook.worksheets.filter((ws) => ws.state !== "veryHidden");
  const matched = readableSheets.filter((ws) => isBalanceSheetName(ws.name));
  if (!matched.length) return [];

  const seenIds = new Set<string>();
  const reports: BalanceReport[] = [];
  for (const sheet of matched) {
    const rash = findPairedRashBalanceSheet(readableSheets, sheet.name);
    const report = parseSingleBalanceSheet(sheet, rash);
    if (!report) continue;
    let id = report.id || "company";
    if (seenIds.has(id)) {
      let n = 2;
      while (seenIds.has(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    seenIds.add(id);
    reports.push({ ...report, id });
  }
  return reports;
}
