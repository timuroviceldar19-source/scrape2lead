// Разбор 1С-выгрузки «Отчет о реализации товаров (услуг)» через @e965/xlsx.
// Поддерживает оба разреза:
//   - client-tmc: Контрагент -> Номенклатурная группа -> Номенклатура
//   - tmc-client: Номенклатурная группа -> Номенклатура -> Контрагент
// и отчёт за несколько месяцев: Период месяц -> Контрагент -> Номенклатура (итог за период и каждый месяц).
// Умеет автоматически строить второй разрез, если загружен только один файл.
// В сообщениях об ошибках нет названий компаний, клиентов и сумм (лог Actions публичный).

import * as XLSX from "@e965/xlsx";
import { labelKey } from "./parseReport.js";
import type {
  RealizationKind,
  RealizationMetrics,
  RealizationNode,
  RealizationReport
} from "./realizationTypes.js";

export class RealizationParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RealizationParseError";
  }
}

const UNGROUPED_LABEL = "Без группы";

const MONTHS_NOM_RE = /(январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр)[а-яё]*\s+\d{4}/i;

const MONTH_NAMES = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
/** Начала названий месяцев в строках 1С «янв. 2026», «февр. 2026», «май 2026»; «мар» стоит раньше «ма» (май). */
const MONTH_STEMS = ["янв", "фев", "мар", "апр", "ма", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

/** «февр. 2026» -> { month: "2026-02", label: "Февраль 2026" }. */
function parseMonthRow(name: string): { month: string; label: string } | null {
  const m = cleanText(name).toLowerCase().match(/^([а-яё]+)\.?\s+(\d{4})$/);
  if (!m) return null;
  const idx = MONTH_STEMS.findIndex((stem) => m[1].startsWith(stem));
  if (idx < 0) return null;
  return { month: `${m[2]}-${String(idx + 1).padStart(2, "0")}`, label: `${MONTH_NAMES[idx]} ${m[2]}` };
}

/** «Январь 2026» … «Ноябрь 2026» -> «Январь–Ноябрь 2026». */
function spanLabel(first: string, last: string): string {
  if (first === last) return first;
  const [m1, y1] = first.split(" ");
  const [m2, y2] = last.split(" ");
  return y1 && y1 === y2 ? `${m1}–${m2} ${y1}` : `${first} – ${last}`;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function toNum(v: unknown): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const cleaned = v.replace(/\s+/g, "").replace(",", ".");
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function cleanText(v: unknown): string {
  return String(v ?? "").replace(/\s+/g, " ").trim();
}

function emptyMetrics(hasProfit: boolean): RealizationMetrics {
  return hasProfit
    ? { qtySale: 0, qtyReturn: 0, qtyNet: 0, sumSale: 0, sumReturn: 0, sumNet: 0, excise: 0, vat: 0, sumNoTax: 0, cost: 0, profit: 0 }
    : { qtySale: 0, qtyReturn: 0, qtyNet: 0, sumSale: 0, sumReturn: 0, sumNet: 0, excise: 0, vat: 0, sumNoTax: 0 };
}

function addMetrics(acc: RealizationMetrics, m: RealizationMetrics): RealizationMetrics {
  const next: RealizationMetrics = {
    qtySale: round2(acc.qtySale + m.qtySale),
    qtyReturn: round2(acc.qtyReturn + m.qtyReturn),
    qtyNet: round2(acc.qtyNet + m.qtyNet),
    sumSale: round2(acc.sumSale + m.sumSale),
    sumReturn: round2(acc.sumReturn + m.sumReturn),
    sumNet: round2(acc.sumNet + m.sumNet),
    excise: round2(acc.excise + m.excise),
    vat: round2(acc.vat + m.vat),
    sumNoTax: round2(acc.sumNoTax + m.sumNoTax)
  };
  if (acc.cost !== undefined || m.cost !== undefined) next.cost = round2((acc.cost ?? 0) + (m.cost ?? 0));
  if (acc.profit !== undefined || m.profit !== undefined) next.profit = round2((acc.profit ?? 0) + (m.profit ?? 0));
  return next;
}

interface ColumnMap {
  qtySale: number;
  qtyReturn: number;
  qtyNet: number;
  sumSale: number;
  sumReturn: number;
  sumNet: number;
  excise: number;
  vat: number;
  sumNoTax: number;
  cost: number;
  profit: number;
}

function detectColumns(headerRow: unknown[]): ColumnMap {
  const cols: ColumnMap = {
    qtySale: -1,
    qtyReturn: -1,
    qtyNet: -1,
    sumSale: -1,
    sumReturn: -1,
    sumNet: -1,
    excise: -1,
    vat: -1,
    sumNoTax: -1,
    cost: -1,
    profit: -1
  };

  for (let c = 1; c < headerRow.length; c++) {
    const k = labelKey(cleanText(headerRow[c]));
    if (!k) continue;
    if (k.includes("количество реализации") && k.includes("возврат")) cols.qtyNet = c;
    else if (k.includes("количество реализации")) cols.qtySale = c;
    else if (k.includes("количество возврат")) cols.qtyReturn = c;
    else if (k.includes("сумма реализации") && k.includes("возврат")) cols.sumNet = c;
    else if (k.includes("сумма реализации")) cols.sumSale = c;
    else if (k.includes("сумма возврат")) cols.sumReturn = c;
    else if (k.includes("акциз")) cols.excise = c;
    else if (k.includes("ндс") && k.includes("сумма")) cols.vat = c;
    else if (k.includes("без налогов")) cols.sumNoTax = c;
    else if (k.includes("стоимость")) cols.cost = c;
    else if (k.includes("profit") || k.includes("прибыл")) cols.profit = c;
  }

  return cols;
}

function readMetrics(row: unknown[], cols: ColumnMap, hasProfit: boolean): RealizationMetrics {
  const get = (c: number) => (c >= 0 ? round2(toNum(row[c])) : 0);
  const qtySale = get(cols.qtySale);
  const qtyReturn = get(cols.qtyReturn);
  const qtyNet = cols.qtyNet >= 0 ? get(cols.qtyNet) : round2(qtySale + qtyReturn);
  const sumSale = get(cols.sumSale);
  const sumReturn = get(cols.sumReturn);
  const sumNet = cols.sumNet >= 0 ? get(cols.sumNet) : round2(sumSale + sumReturn);
  const m: RealizationMetrics = {
    qtySale,
    qtyReturn,
    qtyNet,
    sumSale,
    sumReturn,
    sumNet,
    excise: get(cols.excise),
    vat: get(cols.vat),
    sumNoTax: get(cols.sumNoTax)
  };
  if (hasProfit) {
    m.cost = get(cols.cost);
    m.profit = get(cols.profit);
  }
  return m;
}

function extractPeriodLabel(title: string): string | undefined {
  const match = title.match(MONTHS_NOM_RE);
  if (match) return match[0].trim();
  const afterZa = title.match(/\bза\s+(.+?)(?:\s*г\.?)?$/i);
  return afterZa ? afterZa[1].trim() : undefined;
}

function hasAnyValue(m: RealizationMetrics): boolean {
  return (
    Math.abs(m.qtySale) > 0 ||
    Math.abs(m.qtyReturn) > 0 ||
    Math.abs(m.qtyNet) > 0 ||
    Math.abs(m.sumSale) > 0 ||
    Math.abs(m.sumReturn) > 0 ||
    Math.abs(m.sumNet) > 0 ||
    Math.abs(m.sumNoTax) > 0 ||
    Math.abs(m.cost ?? 0) > 0 ||
    Math.abs(m.profit ?? 0) > 0
  );
}

function isNoVgoTotalKey(k: string): boolean {
  return (k.includes("итого") || k.includes("всего")) && k.includes("без вго");
}

function parseCellRefRows(expr: string): number[] {
  const out: number[] = [];
  const rest = expr.replace(/\$?[A-Z]+\$?(\d+)\s*:\s*\$?[A-Z]+\$?(\d+)/gi, (_, a: string, b: string) => {
    const start = Math.min(Number(a), Number(b));
    const end = Math.max(Number(a), Number(b));
    for (let r = start; r <= end; r++) out.push(r - 1);
    return "";
  });
  for (const m of rest.matchAll(/\$?[A-Z]+\$?(\d+)/gi)) {
    out.push(Number(m[1]) - 1);
  }
  return out;
}

/** Извлекает 0-based индексы строк, вычитаемых в формуле строки «Итого без ВГО» (например `B146-B9-B7`, `B146-SUM(B7,B9)`). */
function extractSubtractedRowIndices(formula: string, totalRow0: number): number[] {
  const out = new Set<number>();
  let cleaned = formula.replace(/^=/, "").trim();
  cleaned = cleaned.replace(/-\s*(?:SUM|СУММ)\s*\(([^)]+)\)/gi, (_, inner: string) => {
    for (const r of parseCellRefRows(inner)) out.add(r);
    return "";
  });
  cleaned = cleaned.replace(/-\s*\(([^)]+)\)/g, (_, inner: string) => {
    for (const r of parseCellRefRows(inner)) out.add(r);
    return "";
  });
  for (const m of cleaned.matchAll(/-\s*\$?[A-Z]+\$?(\d+)/gi)) {
    out.add(Number(m[1]) - 1);
  }
  out.delete(totalRow0);
  return [...out].filter((r) => r >= 0);
}

interface TrackedNode {
  rowIdx: number;
  name: string;
  metrics: RealizationMetrics;
  children?: TrackedNode[];
}

function stripTrackedNodes(nodes: TrackedNode[], excludedRows: Set<number>, hasProfit: boolean): RealizationNode[] {
  const result: RealizationNode[] = [];
  for (const n0 of nodes) {
    if (excludedRows.has(n0.rowIdx)) continue;
    if (!n0.children?.length) {
      result.push({ name: n0.name, metrics: n0.metrics });
      continue;
    }
    let l0Changed = false;
    const cleanL1: RealizationNode[] = [];
    for (const n1 of n0.children) {
      if (excludedRows.has(n1.rowIdx)) {
        l0Changed = true;
        continue;
      }
      if (!n1.children?.length) {
        cleanL1.push({ name: n1.name, metrics: n1.metrics });
        continue;
      }
      const keptL2 = n1.children.filter((n2) => !excludedRows.has(n2.rowIdx));
      if (keptL2.length !== n1.children.length) l0Changed = true;
      if (!keptL2.length) continue;
      const l1Metrics = keptL2.length !== n1.children.length
        ? keptL2.reduce((acc, c) => addMetrics(acc, c.metrics), emptyMetrics(hasProfit))
        : n1.metrics;
      cleanL1.push({
        name: n1.name,
        metrics: l1Metrics,
        children: keptL2.map((n2) => ({ name: n2.name, metrics: n2.metrics }))
      });
    }
    if (l0Changed && !cleanL1.length) continue;
    const l0Metrics = l0Changed
      ? cleanL1.reduce((acc, c) => addMetrics(acc, c.metrics), emptyMetrics(hasProfit))
      : n0.metrics;
    result.push({
      name: n0.name,
      metrics: l0Metrics,
      ...(cleanL1.length ? { children: cleanL1 } : {})
    });
  }
  return result;
}

function parseRealizationSheet(ws: XLSX.WorkSheet, sheetName: string): RealizationReport {
  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: "" });
  const rowMeta = ws["!rows"] ?? [];

  let organization: string | undefined;
  let periodLabel: string | undefined;
  let headerRowIdx = -1;
  let kind: RealizationKind | null = null;
  let monthFirst = false;

  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const first = cleanText(rows[i]?.[0]);
    const k = labelKey(first);
    if (!first) continue;
    if (k.includes("отчет о реализации")) {
      periodLabel = extractPeriodLabel(first);
      if (i > 0 && !organization) {
        const prev = cleanText(rows[i - 1]?.[0]);
        if (prev && !labelKey(prev).includes("сортировк")) organization = prev;
      }
      continue;
    }
    // Отчёт за несколько месяцев: колонки сумм в строке «Период месяц», под ней уровни «Контрагент» и «Номенклатура».
    if (k.startsWith("период")) {
      headerRowIdx = i;
      kind = "client-tmc";
      monthFirst = true;
      break;
    }
    if (k === "контрагент" || k.startsWith("контрагент ")) {
      headerRowIdx = i;
      kind = "client-tmc";
      break;
    }
    if (k.includes("номенклатурн") && k.includes("групп")) {
      headerRowIdx = i;
      kind = "tmc-client";
      break;
    }
    if (k === "номенклатура" || k.startsWith("номенклатура ")) {
      headerRowIdx = i;
      kind = "tmc-client";
      break;
    }
  }

  if (headerRowIdx < 0 || !kind) {
    throw new RealizationParseError("не найдена шапка отчёта о реализации (Контрагент / Номенклатурная группа)");
  }

  const headerRow = rows[headerRowIdx] ?? [];
  const cols = detectColumns(headerRow);
  if (cols.sumNet < 0 && cols.sumSale < 0 && cols.sumNoTax < 0) {
    throw new RealizationParseError("в шапке отчёта о реализации нет колонки суммы реализации");
  }
  const hasProfit = cols.cost >= 0 || cols.profit >= 0;

  // Подзаголовки уровней 1 и 2 идут сразу под headerRowIdx (например R7, R8) и не имеют числовых значений.
  const levelHeaders: string[] = [cleanText(headerRow[0])];
  let dataStartIdx = headerRowIdx + 1;
  while (dataStartIdx < rows.length && levelHeaders.length < 3) {
    const row = rows[dataStartIdx] ?? [];
    const first = cleanText(row[0]);
    const m = readMetrics(row, cols, hasProfit);
    if (first && !hasAnyValue(m)) {
      levelHeaders.push(first);
      dataStartIdx++;
    } else {
      break;
    }
  }

  const secondHeaderKey = labelKey(levelHeaders[1] ?? "");
  const firstHeaderKey = labelKey(levelHeaders[0] ?? "");
  const clientSecondLevel = levelHeaders.length === 2 && secondHeaderKey.includes("номенклатур") && !secondHeaderKey.includes("групп")
    ? "Номенклатура"
    : "Группа ТМЦ";
  const tmcFirstLevel = firstHeaderKey.includes("номенклатур") && !firstHeaderKey.includes("групп")
    ? "Номенклатура"
    : "Группа ТМЦ";
  const levels: [string, string, string] = monthFirst
    ? ["Клиент", "Номенклатура", "Номенклатура"]
    : kind === "client-tmc"
      ? ["Клиент", clientSecondLevel, "Номенклатура"]
      : [tmcFirstLevel, "Номенклатура", "Клиент"];

  const nodes: TrackedNode[] = [];
  let currentL0: TrackedNode | null = null;
  let currentL1: TrackedNode | null = null;
  let fileTotals: RealizationMetrics | null = null;
  let totalRowIdx = -1;
  let excludesVgo = false;
  const excludedRows = new Set<number>();

  for (let i = dataStartIdx; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const rawName = cleanText(row[0]);
    const nameKey = labelKey(rawName);
    const metrics = readMetrics(row, cols, hasProfit);
    if (!rawName && !hasAnyValue(metrics)) continue;

    const lvl = Number(rowMeta[i]?.level ?? 0);
    if (lvl === 0 && (nameKey === "итого" || nameKey === "всего")) {
      fileTotals = metrics;
      totalRowIdx = i;
      break;
    }

    const displayName = rawName || UNGROUPED_LABEL;
    if (lvl <= 0) {
      currentL0 = { rowIdx: i, name: displayName, metrics, children: [] };
      currentL1 = null;
      nodes.push(currentL0);
    } else if (lvl === 1) {
      if (!currentL0) {
        currentL0 = { rowIdx: -1, name: UNGROUPED_LABEL, metrics: emptyMetrics(hasProfit), children: [] };
        nodes.push(currentL0);
      }
      currentL1 = { rowIdx: i, name: displayName, metrics, children: [] };
      currentL0.children!.push(currentL1);
    } else {
      if (!currentL0) {
        currentL0 = { rowIdx: -1, name: UNGROUPED_LABEL, metrics: emptyMetrics(hasProfit), children: [] };
        nodes.push(currentL0);
      }
      if (!currentL1) {
        currentL1 = { rowIdx: -1, name: UNGROUPED_LABEL, metrics: emptyMetrics(hasProfit), children: [] };
        currentL0.children!.push(currentL1);
      }
      currentL1.children!.push({ rowIdx: i, name: displayName, metrics });
    }
  }

  // Если под «Итого» есть строка «Итого без ВГО», исключаем вычитаемые формулой ВГО-строки и берём её в итоги.
  if (totalRowIdx >= 0) {
    const scanEnd = Math.min(rows.length, totalRowIdx + 5);
    const maxCol = Math.max(headerRow.length, 16);
    for (let j = totalRowIdx + 1; j < scanEnd; j++) {
      const row = rows[j] ?? [];
      const k = labelKey(cleanText(row[0]));
      if (!isNoVgoTotalKey(k)) continue;
      excludesVgo = true;
      for (let c = 1; c < maxCol; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r: j, c })] as { f?: string } | undefined;
        if (typeof cell?.f === "string" && cell.f) {
          for (const idx of extractSubtractedRowIndices(cell.f, totalRowIdx)) {
            excludedRows.add(idx);
          }
        }
      }
      const noVgoMetrics = readMetrics(row, cols, hasProfit);
      fileTotals = hasAnyValue(noVgoMetrics) ? noVgoMetrics : (excludedRows.size > 0 ? null : noVgoMetrics);
      break;
    }
  }

  const cleanNodes = stripTrackedNodes(nodes, excludedRows, hasProfit);

  const computedTotals = cleanNodes.reduce((acc, n) => addMetrics(acc, n.metrics), emptyMetrics(hasProfit));
  const warnings: string[] = [];
  if (fileTotals) {
    if ((cols.sumNet >= 0 || cols.sumSale >= 0) && Math.abs(fileTotals.sumNet - computedTotals.sumNet) > 10) {
      warnings.push("итог реализации в файле расходится с суммой строк");
    }
    if (cols.sumNoTax >= 0 && Math.abs(fileTotals.sumNoTax - computedTotals.sumNoTax) > 10) {
      warnings.push("итог выручки без НДС в файле расходится с суммой строк");
    }
    if (hasProfit && Math.abs((fileTotals.profit ?? 0) - (computedTotals.profit ?? 0)) > 10) {
      warnings.push("итог прибыли в файле расходится с суммой строк");
    }
  }

  const report: RealizationReport = {
    kind,
    sheetName: sheetName.trim(),
    ...(organization ? { organization } : {}),
    ...(periodLabel ? { periodLabel } : {}),
    hasProfit,
    ...(excludesVgo ? { excludesVgo: true } : {}),
    levels,
    nodes: cleanNodes,
    totals: fileTotals ?? computedTotals,
    warnings
  };
  return monthFirst ? splitByMonths(report) : report;
}

/** Складывает узлы с одинаковым названием (клиентов разных месяцев, а в них — товары). */
function mergeNodesByName(lists: RealizationNode[][], hasProfit: boolean): RealizationNode[] {
  const byName = new Map<string, { metrics: RealizationMetrics; kids: RealizationNode[][] }>();
  for (const list of lists) {
    for (const n of list) {
      const slot = byName.get(n.name) ?? { metrics: emptyMetrics(hasProfit), kids: [] };
      slot.metrics = addMetrics(slot.metrics, n.metrics);
      if (n.children?.length) slot.kids.push(n.children);
      byName.set(n.name, slot);
    }
  }
  return [...byName.entries()].map(([name, slot]) => ({
    name,
    metrics: slot.metrics,
    ...(slot.kids.length ? { children: mergeNodesByName(slot.kids, hasProfit) } : {})
  }));
}

/**
 * Отчёт за несколько месяцев: верхний уровень дерева — месяцы. Превращает его в отчёт «Клиент -> Номенклатура»
 * за весь период (клиенты и товары разных месяцев сложены) и такой же отчёт по каждому месяцу в `periods`.
 */
function splitByMonths(report: RealizationReport): RealizationReport {
  const { nodes: monthNodes, ...base } = report;
  const periods: RealizationReport[] = monthNodes.map((node) => {
    const parsed = parseMonthRow(node.name);
    return {
      ...base,
      ...(parsed ? { month: parsed.month } : {}),
      periodLabel: parsed?.label ?? node.name,
      nodes: node.children ?? [],
      totals: node.metrics,
      warnings: []
    };
  });
  const labels = periods.map((p) => p.periodLabel ?? "");
  return {
    ...base,
    ...(labels.length ? { periodLabel: spanLabel(labels[0], labels[labels.length - 1]) } : {}),
    nodes: mergeNodesByName(monthNodes.map((n) => n.children ?? []), report.hasProfit),
    periods
  };
}

/** Разбирает все видимые листы «Отчета о реализации» в книге 1С (поддерживает несколько компаний в одном файле). */
export function parseRealizationExcelAll(buffer: Buffer | Uint8Array): RealizationReport[] {
  let wb: XLSX.WorkBook;
  try {
    // cellStyles: true — для ws["!rows"][i].level (уровни 1С); cellFormula: true — для формул «Итого без ВГО».
    wb = XLSX.read(buffer, { type: "buffer", cellStyles: true, cellFormula: true });
  } catch {
    throw new RealizationParseError("не удалось открыть книгу отчёта о реализации");
  }

  const visibleSheets = wb.SheetNames.filter((_, idx) => {
    const h = wb.Workbook?.Sheets?.[idx]?.Hidden;
    return h !== 1 && h !== 2;
  });
  if (!visibleSheets.length) throw new RealizationParseError("в книге нет видимого листа");

  const reports: RealizationReport[] = [];
  let firstError: unknown;
  for (const name of visibleSheets) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    try {
      reports.push(parseRealizationSheet(ws, name));
    } catch (err) {
      if (!firstError) firstError = err;
    }
  }
  if (!reports.length) {
    if (firstError instanceof RealizationParseError) throw firstError;
    throw new RealizationParseError("не найдена шапка отчёта о реализации (Контрагент / Номенклатурная группа)");
  }
  return reports;
}

/** Разбирает Excel-файл «Отчет о реализации товаров (услуг)» из 1С (первый подходящий лист). */
export function parseRealizationExcel(buffer: Buffer | Uint8Array): RealizationReport {
  return parseRealizationExcelAll(buffer)[0];
}

interface LeafTuple {
  client: string;
  group: string;
  item: string;
  metrics: RealizationMetrics;
}

function collectLeaves(report: RealizationReport): LeafTuple[] {
  const out: LeafTuple[] = [];
  for (const n0 of report.nodes) {
    if (!n0.children?.length) {
      out.push(
        report.kind === "client-tmc"
          ? { client: n0.name, group: UNGROUPED_LABEL, item: UNGROUPED_LABEL, metrics: n0.metrics }
          : { group: n0.name, item: UNGROUPED_LABEL, client: UNGROUPED_LABEL, metrics: n0.metrics }
      );
      continue;
    }
    for (const n1 of n0.children) {
      if (!n1.children?.length) {
        out.push(
          report.kind === "client-tmc"
            ? { client: n0.name, group: n1.name, item: UNGROUPED_LABEL, metrics: n1.metrics }
            : { group: n0.name, item: n1.name, client: UNGROUPED_LABEL, metrics: n1.metrics }
        );
        continue;
      }
      for (const n2 of n1.children) {
        out.push(
          report.kind === "client-tmc"
            ? { client: n0.name, group: n1.name, item: n2.name, metrics: n2.metrics }
            : { group: n0.name, item: n1.name, client: n2.name, metrics: n2.metrics }
        );
      }
    }
  }
  return out;
}

/**
 * Автоматически строит противоположный разрез (ТМЦ-Клиент из Клиент-ТМЦ или наоборот)
 * по листовым строкам, если финансист загрузил только один из двух файлов.
 */
export function deriveOppositeRealization(source: RealizationReport): RealizationReport {
  const targetKind: RealizationKind = source.kind === "client-tmc" ? "tmc-client" : "client-tmc";
  const leaves = collectLeaves(source);
  // Если в исходной выгрузке только 2 уровня (без детализации до конкретной номенклатуры),
  // строим 2-уровневый обратный разрез (Группа ТМЦ -> Клиент), без пустой прослойки «Без группы».
  const hasThirdLevel = source.nodes.some((n0) => n0.children?.some((n1) => Boolean(n1.children?.length)));

  let nodes: RealizationNode[];
  if (!hasThirdLevel && source.kind === "client-tmc") {
    const l0Map = new Map<string, Map<string, RealizationMetrics>>();
    for (const leaf of leaves) {
      let l1Map = l0Map.get(leaf.group);
      if (!l1Map) {
        l1Map = new Map();
        l0Map.set(leaf.group, l1Map);
      }
      const prev = l1Map.get(leaf.client);
      l1Map.set(leaf.client, prev ? addMetrics(prev, leaf.metrics) : leaf.metrics);
    }
    nodes = [];
    for (const [k0, l1Map] of l0Map.entries()) {
      const l1Nodes: RealizationNode[] = [];
      let l0Metrics = emptyMetrics(source.hasProfit);
      for (const [k1, m] of l1Map.entries()) {
        l1Nodes.push({ name: k1, metrics: m });
        l0Metrics = addMetrics(l0Metrics, m);
      }
      nodes.push({ name: k0, metrics: l0Metrics, children: l1Nodes });
    }
  } else {
    const l0Map = new Map<string, Map<string, Map<string, RealizationMetrics>>>();
    for (const leaf of leaves) {
      const [k0, k1, k2] = targetKind === "client-tmc"
        ? [leaf.client, leaf.group, leaf.item]
        : [leaf.group, leaf.item, leaf.client];

      let l1Map = l0Map.get(k0);
      if (!l1Map) {
        l1Map = new Map();
        l0Map.set(k0, l1Map);
      }
      let l2Map = l1Map.get(k1);
      if (!l2Map) {
        l2Map = new Map();
        l1Map.set(k1, l2Map);
      }
      const prev = l2Map.get(k2);
      l2Map.set(k2, prev ? addMetrics(prev, leaf.metrics) : leaf.metrics);
    }

    nodes = [];
    for (const [k0, l1Map] of l0Map.entries()) {
      const l1Nodes: RealizationNode[] = [];
      let l0Metrics = emptyMetrics(source.hasProfit);
      for (const [k1, l2Map] of l1Map.entries()) {
        const l2Nodes: RealizationNode[] = [];
        let l1Metrics = emptyMetrics(source.hasProfit);
        for (const [k2, m] of l2Map.entries()) {
          l2Nodes.push({ name: k2, metrics: m });
          l1Metrics = addMetrics(l1Metrics, m);
        }
        l1Nodes.push({ name: k1, metrics: l1Metrics, children: l2Nodes });
        l0Metrics = addMetrics(l0Metrics, l1Metrics);
      }
      nodes.push({ name: k0, metrics: l0Metrics, children: l1Nodes });
    }
  }

  const derivedFirstLevel = !hasThirdLevel && source.kind === "client-tmc" ? source.levels[1] : "Группа ТМЦ";
  return {
    kind: targetKind,
    ...(source.sheetName ? { sheetName: source.sheetName } : {}),
    ...(source.organization ? { organization: source.organization } : {}),
    ...(source.periodLabel ? { periodLabel: source.periodLabel } : {}),
    hasProfit: source.hasProfit,
    ...(source.excludesVgo ? { excludesVgo: true } : {}),
    levels: targetKind === "client-tmc"
      ? ["Клиент", "Группа ТМЦ", "Номенклатура"]
      : [derivedFirstLevel, "Номенклатура", "Клиент"],
    nodes,
    totals: source.totals,
    derived: true,
    warnings: [],
    ...(source.month ? { month: source.month } : {}),
    ...(source.periods?.length ? { periods: source.periods.map(deriveOppositeRealization) } : {})
  };
}
