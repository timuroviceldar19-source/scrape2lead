import type ExcelJS from "exceljs";
import { labelKey } from "../salesPult/finance/parseReport.js";
import { normalizeWarehouseKey } from "./config.js";
import type { ExtractedStockRow, ExtractedStockSnapshot, StockSyncConfig } from "./types.js";

type StockSlot = "start" | "in" | "out" | "end";

const STOCK_GROUPS: Readonly<Record<string, StockSlot>> = {
  "начальный остаток": "start",
  "итого приход": "in",
  "итого расход": "out",
  "конечный остаток": "end"
};

type CellValue = number | string | null;

function normalizeCell(raw: unknown): CellValue {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string") {
    const clean = raw.replace(/\s+/g, " ").trim();
    return clean ? clean : null;
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if ("result" in obj || "formula" in obj || "sharedFormula" in obj) return normalizeCell(obj.result);
    if (Array.isArray(obj.richText)) {
      return normalizeCell((obj.richText as Array<{ text?: string }>).map((t) => t.text ?? "").join(""));
    }
    if ("text" in obj) return normalizeCell(obj.text);
  }
  return null;
}

function asText(v: CellValue): string | null {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  return null;
}

function asNum(v: CellValue): number | null {
  return typeof v === "number" ? v : null;
}

interface SheetGrid {
  readonly maxRow: number;
  readonly maxCol: number;
  readonly get: (r: number, c: number) => CellValue;
  readonly key: (r: number, c: number) => string;
}

function buildGrid(ws: ExcelJS.Worksheet): SheetGrid {
  const maxRow = ws.rowCount;
  const maxCol = ws.columnCount;
  const cells: CellValue[][] = [];
  for (let r = 1; r <= maxRow; r++) {
    const row = ws.getRow(r);
    const out: CellValue[] = [];
    for (let c = 1; c <= maxCol; c++) {
      out[c] = normalizeCell(row.getCell(c).value);
    }
    cells[r] = out;
  }
  const get = (r: number, c: number): CellValue => (r < 1 || c < 1 ? null : cells[r]?.[c] ?? null);
  const key = (r: number, c: number): string => labelKey(asText(get(r, c)));
  return { maxRow, maxCol, get, key };
}

function findHeaderCell(g: SheetGrid): { r: number; c: number } | null {
  for (let r = 1; r <= Math.min(20, g.maxRow); r++) {
    for (let c = 1; c <= g.maxCol; c++) {
      if (g.key(r, c) === "номенклатура") return { r, c };
    }
  }
  return null;
}

function findGroupRow(g: SheetGrid, headerRow: number): number | null {
  for (let r = headerRow - 1; r >= 1; r--) {
    let hasStart = false;
    let hasEnd = false;
    for (let c = 1; c <= g.maxCol; c++) {
      const slot = STOCK_GROUPS[g.key(r, c)];
      if (slot === "start") hasStart = true;
      if (slot === "end") hasEnd = true;
    }
    if (hasStart && hasEnd) return r;
  }
  return null;
}

function extractCompanyName(g: SheetGrid, beforeRow: number, fallback: string): string {
  for (let r = 1; r < beforeRow; r++) {
    for (let c = 1; c <= Math.min(g.maxCol, 8); c++) {
      const raw = asText(g.get(r, c))?.replace(/\s+/g, " ").trim();
      if (!raw || labelKey(raw).startsWith("материальная ведомость")) continue;
      const cleaned = raw.replace(/^(тоо|ип|ао)\s+/i, "").replace(/^["«]+|["»]+$/g, "").trim();
      return cleaned || raw;
    }
  }
  return fallback;
}

interface DetectedColumns {
  readonly numCol: number;
  readonly nameCol: number;
  readonly accountCol: number;
  readonly codeCol: number;
  readonly unitCol: number;
  readonly endPriceCol: number;
  readonly endQtyCol: number;
  readonly endSumCol: number;
}

function detectColumns(g: SheetGrid, hr: number, groupRow: number, nameCol: number): DetectedColumns | null {
  let activeSlot: StockSlot | null = null;
  let endPriceCol = 0;
  let endQtyCol = 0;
  let endSumCol = 0;
  let hasStartSum = false;

  for (let c = 1; c <= g.maxCol; c++) {
    const gKey = g.key(groupRow, c);
    if (gKey) activeSlot = STOCK_GROUPS[gKey] ?? null;
    if (!activeSlot) continue;
    const sub = g.key(hr, c);
    if (activeSlot === "start" && sub === "сумма") hasStartSum = true;
    if (activeSlot === "end") {
      if (sub === "учетная цена" && !endPriceCol) endPriceCol = c;
      if (sub === "количество" && !endQtyCol) endQtyCol = c;
      if (sub === "сумма" && !endSumCol) endSumCol = c;
    }
  }
  if (!hasStartSum || !endQtyCol || !endSumCol) return null;

  let numCol = 1;
  let accountCol = 0;
  let codeCol = 0;
  let unitCol = 0;
  for (let c = 1; c <= g.maxCol; c++) {
    const sub = g.key(hr, c);
    if (sub === "№ п/п") numCol = c;
    else if (sub === "счет учета" && !accountCol) accountCol = c;
    else if (sub === "код" && !codeCol) codeCol = c;
    else if (sub === "ед изм" && !unitCol) unitCol = c;
  }

  return { numCol, nameCol, accountCol, codeCol, unitCol, endPriceCol, endQtyCol, endSumCol };
}

function roundQty(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function extractSheetRows(ws: ExcelJS.Worksheet): { company: string; rows: ExtractedStockRow[] } | null {
  const g = buildGrid(ws);
  const nameHead = findHeaderCell(g);
  if (!nameHead || nameHead.r < 2) return null;
  const groupRow = findGroupRow(g, nameHead.r);
  if (!groupRow) return null;

  const cols = detectColumns(g, nameHead.r, groupRow, nameHead.c);
  if (!cols) return null;

  const company = extractCompanyName(g, groupRow, ws.name);
  const rows: ExtractedStockRow[] = [];
  let currentWarehouse = "Без склада";

  for (let r = nameHead.r + 1; r <= g.maxRow; r++) {
    const numCell = g.get(r, cols.numCol);
    const numVal = asNum(numCell);
    const labelStr = typeof numCell === "string" ? numCell : null;

    if (numVal === null && labelStr) {
      if (labelKey(labelStr) === "итого") break;
      currentWarehouse = labelStr.replace(/\s+/g, " ").trim();
      continue;
    }
    if (numVal === null) continue;

    const name = asText(g.get(r, cols.nameCol))?.replace(/\s+/g, " ").trim();
    if (!name) continue;

    const account = cols.accountCol ? (asText(g.get(r, cols.accountCol)) ?? "").trim() : "";
    const code1c = cols.codeCol ? (asText(g.get(r, cols.codeCol)) ?? "").trim() : "";
    const unit = cols.unitCol ? (asText(g.get(r, cols.unitCol)) ?? "").trim() || "шт" : "шт";
    const endQty = roundQty(asNum(g.get(r, cols.endQtyCol)) ?? 0);
    const endSum = Math.round(asNum(g.get(r, cols.endSumCol)) ?? 0);
    const rawUnitCost = cols.endPriceCol ? asNum(g.get(r, cols.endPriceCol)) : null;
    const unitCost = rawUnitCost !== null
      ? Math.round(rawUnitCost * 100) / 100
      : endQty > 0 ? Math.round((endSum / endQty) * 100) / 100 : 0;

    rows.push({
      company,
      warehouse: currentWarehouse,
      name,
      code1c,
      account,
      unit,
      unitCost,
      endQty,
      endSum
    });
  }

  return rows.length > 0 ? { company, rows } : null;
}

export function extractStockSnapshotFromWorkbook(
  workbook: ExcelJS.Workbook,
  config: StockSyncConfig,
  meta: { sourceFileId: string; dataDate: string }
): ExtractedStockSnapshot {
  const allowedWarehouses = new Set(config.allowedWarehouses.map(normalizeWarehouseKey));
  const excludedAccounts = new Set(config.excludedAccounts.map((a) => a.trim()));

  let companiesCount = 0;
  let rawRowCount = 0;
  let skippedByWarehouse = 0;
  let skippedByAccount = 0;
  const filteredRows: ExtractedStockRow[] = [];
  const sheetWarnings: string[] = [];

  for (const ws of workbook.worksheets) {
    if (ws.state === "hidden" || ws.state === "veryHidden") continue;
    if (labelKey(ws.name).startsWith("ежед")) continue;
    try {
      const parsed = extractSheetRows(ws);
      if (!parsed) continue;
      companiesCount++;
      for (const row of parsed.rows) {
        rawRowCount++;
        if (!allowedWarehouses.has(normalizeWarehouseKey(row.warehouse))) {
          skippedByWarehouse++;
          continue;
        }
        if (row.account && excludedAccounts.has(row.account)) {
          skippedByAccount++;
          continue;
        }
        filteredRows.push(row);
      }
    } catch (err) {
      sheetWarnings.push(`stock_sheet_parse_error:${err instanceof Error ? err.name : "Error"}`);
    }
  }

  return {
    sourceFileId: meta.sourceFileId,
    dataDate: meta.dataDate,
    companiesCount,
    rawRowCount,
    filteredRows,
    skippedByWarehouse,
    skippedByAccount,
    sheetWarnings
  };
}
