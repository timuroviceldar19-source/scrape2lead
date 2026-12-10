import * as XLSX from "@e965/xlsx";
import { classifySupplierOffer } from "./classify.js";
import type { SupplierOffer } from "./types.js";

export interface SupplierIdentity {
  readonly key: string;
  readonly name: string;
}

export interface ParseWorkbookMeta {
  readonly fileName: string;
  readonly usdKztRate: number;
  readonly supplierKey?: string;
  readonly supplierName?: string;
}

export interface ParseWorkbookResult {
  readonly supplierKey: string;
  readonly supplierName: string;
  readonly offers: readonly SupplierOffer[];
  readonly skippedRows: number;
  readonly detectedUsdKztRate?: number;
}

const KNOWN_SUPPLIERS: ReadonlyArray<{ pattern: RegExp; key: string; name: string }> = [
  { pattern: /al[\s_-]?style/i, key: "al-style", name: "Al-Style" },
  { pattern: /azert[iy]|azetri/i, key: "azerti", name: "Azerti" },
  { pattern: /marvel/i, key: "marvel", name: "Marvel" },
  { pattern: /comportal/i, key: "comportal", name: "Comportal" },
  { pattern: /vs[\s_-]*t(?:rade|arde|rdae|rede)|vst[\s_-]*trade/i, key: "vs-trade", name: "VS Trade" },
  { pattern: /(?:^|[\s_-])sdc(?:$|[\s_(\d-])/i, key: "sdc", name: "SDC" },
  { pattern: /abris/i, key: "abris", name: "Abris" },
  { pattern: /fd[\s_-]*com/i, key: "fdcom", name: "FDcom" },
  { pattern: /(?:винт|vint|wint)/i, key: "vint", name: "ВИНТ" },
  { pattern: /(?:^|[\s_-])ast(?:$|[\s_(-])/i, key: "ast", name: "AST" },
  { pattern: /(?:^|[\s_-])stn(?:$|[\s_(-])/i, key: "stn", name: "STN" },
  { pattern: /pulser/i, key: "pulser", name: "Pulser" },
  { pattern: /el[cс]o/i, key: "elco", name: "Elco" },
  { pattern: /(?:^|[\s_-])muk(?:$|[\s_(-])/i, key: "muk", name: "MUK" }
];

const NON_PRICELIST_FILE_RE = /(?:сч[её]т[\s-]?фактур|акт\s+выполнен|накладн|сверк[аи]|договор)/i;
const MIN_VALID_PRICE_KZT = 100;

export function isNonPricelistFile(fileName: string): boolean {
  return NON_PRICELIST_FILE_RE.test(fileName);
}

const SKIP_SHEET_RE =
  /(?:уценк|контакт|платных\s+услуг|транзит|gsm|бытов|климат|автоаксессуар|мебел|телефон|планшет|умный\s+дом|проектные\s+вендора|tp[\s-]?link|главная|о\s+компании|условия|гарантийн)/i;

const RATE_REGEX = /usd\s*\/\s*kzt\s*[=:-]?\s*(\d{3}(?:[.,]\d+)?)/i;

export function detectSupplierIdentity(fileName: string): SupplierIdentity {
  for (const item of KNOWN_SUPPLIERS) {
    if (item.pattern.test(fileName)) {
      return { key: item.key, name: item.name };
    }
  }
  const stem = fileName
    .replace(/\.(?:xlsx|xls)$/i, "")
    .replace(/\(\d+\)/g, "")
    .replace(/\b\d{2}[._-]\d{2}(?:[._-]\d{2,4})?\b/g, "")
    .replace(/прайс(?:лист)?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  const cleanName = stem || "Поставщик";
  const key = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/^-+|-+$/g, "") || "supplier";
  return { key, name: cleanName };
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

export function parsePriceNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  const raw = cellText(value);
  if (!raw || /call|запрос|договор|н\/д|n\/a/i.test(raw)) return null;
  const cleaned = raw
    .replace(/[\u00A0\s]/g, "")
    .replace(/(?:тг|kzt|тенге|usd|\$|₸|\.)+$/i, "")
    .replace(",", ".");
  const match = cleaned.match(/^\d+(?:\.\d+)?/);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) && num > 0 ? num : null;
}

interface ParsedStock {
  readonly inStock: boolean;
  readonly qty: number | null;
  readonly label: string;
}

export function parseStockValue(value: unknown, hasStockColumn: boolean): ParsedStock {
  if (!hasStockColumn) {
    return { inStock: true, qty: null, label: "в наличии" };
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return { inStock: false, qty: 0, label: "0" };
    const qty = Math.floor(value);
    return { inStock: true, qty, label: String(qty) };
  }
  const raw = cellText(value);
  if (!raw) return { inStock: false, qty: 0, label: "0" };
  if (/уточн|под\s+заказ|транзит|ожидает|нет\b|отсутств|не\s+в\s+наличии|резерв/i.test(raw)) {
    return { inStock: false, qty: 0, label: "0" };
  }
  const gtMatch = raw.match(/^(?:>|более\s*)(\d+)$/i);
  if (gtMatch) {
    const qty = Number(gtMatch[1]);
    return qty > 0 ? { inStock: true, qty, label: `>${qty}` } : { inStock: false, qty: 0, label: "0" };
  }
  const plusMatch = raw.match(/^(\d+)\+$/);
  if (plusMatch) {
    const qty = Number(plusMatch[1]);
    return qty > 0 ? { inStock: true, qty, label: `${qty}+` } : { inStock: false, qty: 0, label: "0" };
  }
  if (/^(?:в\s+наличии|есть|да|\+|ok|в\s+алматы|на\s+складе)$/i.test(raw)) {
    return { inStock: true, qty: null, label: "в наличии" };
  }
  const numMatch = raw.replace(/[\u00A0\s]/g, "").match(/^(\d+(?:[.,]\d+)?)/);
  if (numMatch) {
    const qty = Math.floor(Number(numMatch[1].replace(",", ".")));
    return qty > 0 ? { inStock: true, qty, label: String(qty) } : { inStock: false, qty: 0, label: "0" };
  }
  return { inStock: false, qty: 0, label: "0" };
}

interface DetectedHeader {
  readonly headerRowIndex: number;
  readonly dataStartRow: number;
  readonly nameCol: number;
  readonly fullNameCol?: number;
  readonly skuCol?: number;
  readonly codeCol?: number;
  readonly priceCol: number;
  readonly priceIsUsd: boolean;
  readonly usdPriceCol?: number;
  readonly currencyCol?: number;
  readonly stockCol?: number;
  readonly statusCol?: number;
  readonly categoryCols: readonly number[];
  readonly vendorCol?: number;
  readonly warrantyCol?: number;
}

function detectHeaderRow(rows: unknown[][]): DetectedHeader | null {
  const maxScan = Math.min(rows.length, 32);
  for (let r = 0; r < maxScan; r++) {
    const row = rows[r] ?? [];
    const nextRow = rows[r + 1] ?? [];
    const cells = row.map((c) => cellText(c).toLowerCase());
    if (cells.filter(Boolean).length < 3) continue;

    let nameCol = -1;
    let fullNameCol: number | undefined;
    let skuCol: number | undefined;
    let codeCol: number | undefined;
    let dealerPriceCol = -1;
    let genericPriceCol = -1;
    let usdPriceCol: number | undefined;
    let currencyCol: number | undefined;
    let stockCol: number | undefined;
    let freeStockCol: number | undefined;
    let statusCol: number | undefined;
    let vendorCol: number | undefined;
    let warrantyCol: number | undefined;
    const categoryCols: number[] = [];
    let hasSubHeader = false;

    for (let c = 0; c < cells.length; c++) {
      const h = cells[c];
      if (!h) continue;

      if (/полное\s+наименование/.test(h)) {
        fullNameCol = c;
        if (nameCol === -1) nameCol = c;
      } else if (/^(?:наименование|описание\s+товара|описание|product\s*name|номенклатура|товар)/.test(h) || /номенклатура/.test(h)) {
        if (nameCol === -1) nameCol = c;
      }

      if (/(?:артикул|part\s*number|articul|p\/n|код\s+производителя)/.test(h)) {
        if (skuCol === undefined) skuCol = c;
      } else if (/^(?:код|id\s+товара)$/.test(h)) {
        if (codeCol === undefined) codeCol = c;
      }

      if (/(?:валюта|currency)/.test(h)) {
        currencyCol = c;
      } else if (/(?:d3\s*\(usd\)|usd|доллар)/.test(h) && !/kzt|тг/.test(h)) {
        usdPriceCol = c;
      } else if (/(?:цена\s*дил|дил\.?\s*тг|dealer\s*price|partner\s*price|премьер[\s-]?партнер|цена\s*оптов|оптов)/.test(h)) {
        dealerPriceCol = c;
      } else if (/^(?:цена|price)/.test(h) && !/(?:розн|ррц|retail)/.test(h)) {
        // Проверка 2-строчной шапки Pulser: Цена -> (Розничная | Оптовая).
        const subCur = cellText(nextRow[c]).toLowerCase();
        const subNext = cellText(nextRow[c + 1]).toLowerCase();
        if (/розн/.test(subCur) && /опт/.test(subNext)) {
          dealerPriceCol = c + 1;
          hasSubHeader = true;
        } else if (genericPriceCol === -1) {
          genericPriceCol = c;
        }
      }

      if (/(?:свободный\s+остаток|свободно|free\s*stock)/.test(h)) {
        // Берём первую колонку «Свободно» (на складе), а не вторую («Свободно в транзите» у Marvel).
        if (freeStockCol === undefined) freeStockCol = c;
      } else if (/(?:остаток|доступность|наличие|количество|stock|qty)/.test(h)) {
        if (stockCol === undefined) stockCol = c;
      }

      if (/^(?:статус|упаковка|состояние)$/.test(h)) statusCol = c;
      if (/^(?:категория|группа|раздел)/.test(h)) categoryCols.push(c);
      if (/^(?:бренд|вендор|производитель|brand|vendor)$/.test(h)) vendorCol = c;
      if (/(?:гаранти|warranty)/.test(h)) warrantyCol = c;
    }

    const effectiveNameCol = fullNameCol ?? nameCol;
    const chosenPriceCol = dealerPriceCol !== -1 ? dealerPriceCol : genericPriceCol !== -1 ? genericPriceCol : (usdPriceCol ?? -1);

    if (effectiveNameCol !== -1 && chosenPriceCol !== -1) {
      return {
        headerRowIndex: r,
        dataStartRow: r + (hasSubHeader ? 2 : 1),
        nameCol: effectiveNameCol,
        fullNameCol,
        skuCol,
        codeCol,
        priceCol: chosenPriceCol,
        priceIsUsd: chosenPriceCol === usdPriceCol,
        usdPriceCol,
        currencyCol,
        stockCol: freeStockCol ?? stockCol,
        statusCol,
        categoryCols,
        vendorCol,
        warrantyCol
      };
    }
  }
  return null;
}

function detectWorkbookUsdRate(wb: XLSX.WorkBook): number | undefined {
  for (const name of wb.SheetNames) {
    if (!/главная|курс|инфо/i.test(name)) continue;
    const sheet = wb.Sheets[name];
    if (!sheet) continue;
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: "" });
    for (let r = 0; r < Math.min(rows.length, 15); r++) {
      for (const cell of rows[r] ?? []) {
        const match = RATE_REGEX.exec(cellText(cell));
        if (match) {
          const parsed = Number(match[1].replace(",", "."));
          if (Number.isFinite(parsed) && parsed >= 300 && parsed <= 1200) return parsed;
        }
      }
    }
  }
  return undefined;
}

function buildOfferKey(supplierKey: string, sku: string, name: string): string {
  const normSku = sku.toLowerCase().replace(/[^a-z0-9а-яё]+/gi, "");
  if (normSku.length >= 3) return `${supplierKey}:${normSku}`;
  const normName = name.toLowerCase().replace(/[^a-z0-9а-яё]+/gi, "").slice(0, 48);
  return `${supplierKey}:n:${normName}`;
}

function trimDisplayName(raw: string): string {
  const singleLine = raw.replace(/\s+/g, " ").trim();
  return singleLine.length > 220 ? `${singleLine.slice(0, 217)}...` : singleLine;
}

export function parseSupplierWorkbook(
  buffer: Buffer | Uint8Array,
  meta: ParseWorkbookMeta
): ParseWorkbookResult {
  const identity = detectSupplierIdentity(meta.fileName);
  const supplierKey = meta.supplierKey ?? identity.key;
  const supplierName = meta.supplierName ?? identity.name;

  const wb = XLSX.read(buffer, { type: "buffer", raw: true });
  const detectedUsdKztRate = detectWorkbookUsdRate(wb);
  const effectiveRate = detectedUsdKztRate ?? meta.usdKztRate;

  const deduped = new Map<string, SupplierOffer>();
  let skippedRows = 0;

  for (const sheetName of wb.SheetNames) {
    if (SKIP_SHEET_RE.test(sheetName)) continue;
    const sheet = wb.Sheets[sheetName];
    if (!sheet) continue;

    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: "" });
    const header = detectHeaderRow(rows);
    if (!header) continue;

    let currentSection = "";

    for (let r = header.dataStartRow; r < rows.length; r++) {
      const row = rows[r] ?? [];
      const rawName = cellText(row[header.nameCol]);
      const col0 = cellText(row[0]);
      const rawPrice = row[header.priceCol];
      const parsedMainPrice = parsePriceNumber(rawPrice);
      const parsedUsdFallback =
        parsedMainPrice === null && header.usdPriceCol !== undefined
          ? parsePriceNumber(row[header.usdPriceCol])
          : null;

      // Строка-заголовок раздела (как в Al-Style, Azerti, Comportal, ВИНТ, Pulser):
      // не должна быть товарной строкой с «Call» или заполненным остатком/статусом.
      if (parsedMainPrice === null && parsedUsdFallback === null) {
        const nonEmptyCount = row.reduce<number>((acc, cell) => acc + (cellText(cell) ? 1 : 0), 0);
        const hasStockCell = header.stockCol !== undefined && cellText(row[header.stockCol]) !== "";
        const hasPriceText = cellText(rawPrice) !== "";
        if (nonEmptyCount <= 2 && !hasStockCell && !hasPriceText) {
          const candidateSection =
            col0 && !/^\d+$/.test(col0) ? col0 : rawName && !cellText(row[header.codeCol ?? -1]) ? rawName : "";
          if (candidateSection && candidateSection.length <= 120) {
            currentSection = candidateSection;
          }
        } else {
          skippedRows++;
        }
        continue;
      }

      if (!rawName) {
        skippedRows++;
        continue;
      }

      // Проверка статуса/упаковки (например, Marvel «из ремонта», «мятая»).
      if (header.statusCol !== undefined) {
        const statusText = cellText(row[header.statusCol]);
        if (/(?:из\s+ремонта|мятая|уцен|брак|поврежд|снят|нет\b|под\s+заказ)/i.test(statusText)) {
          skippedRows++;
          continue;
        }
      }

      const stock = parseStockValue(
        header.stockCol !== undefined ? row[header.stockCol] : undefined,
        header.stockCol !== undefined
      );
      if (!stock.inStock) {
        skippedRows++;
        continue;
      }

      const rowCategories = header.categoryCols.map((c) => cellText(row[c])).filter(Boolean);
      const categoryHint = [...rowCategories, currentSection].filter(Boolean).join(" / ");
      const category = classifySupplierOffer({
        name: rawName,
        categoryHint,
        sheetName
      });
      if (!category) {
        skippedRows++;
        continue;
      }

      const rawCurrency = header.currencyCol !== undefined ? cellText(row[header.currencyCol]).toUpperCase() : "";
      const isUsd =
        parsedMainPrice === null
          ? parsedUsdFallback !== null
          : header.priceIsUsd || rawCurrency === "USD" || rawCurrency === "$";
      const basePrice = parsedMainPrice ?? parsedUsdFallback!;
      const priceKzt = isUsd ? Math.round(basePrice * effectiveRate) : Math.round(basePrice);
      if (priceKzt < MIN_VALID_PRICE_KZT) {
        skippedRows++;
        continue;
      }

      const sku =
        (header.skuCol !== undefined ? cellText(row[header.skuCol]) : "") ||
        (header.codeCol !== undefined ? cellText(row[header.codeCol]) : "");
      const vendor = header.vendorCol !== undefined ? cellText(row[header.vendorCol]) : "";
      const displayName = trimDisplayName(
        vendor && !rawName.toLowerCase().includes(vendor.toLowerCase()) ? `${vendor} ${rawName}` : rawName
      );
      const warranty = header.warrantyCol !== undefined ? cellText(row[header.warrantyCol]) || undefined : undefined;
      const offerKey = buildOfferKey(supplierKey, sku, displayName);

      const offer: SupplierOffer = {
        id: offerKey,
        supplier: supplierName,
        supplierKey,
        category,
        sku,
        name: displayName,
        priceKzt,
        ...(isUsd ? { originalPrice: Math.round(basePrice * 100) / 100, originalCurrency: "USD" as const } : {}),
        stockQty: stock.qty,
        stockLabel: stock.label,
        ...(warranty ? { warranty } : {}),
        ...(categoryHint ? { sourceCategory: categoryHint.slice(0, 120) } : {})
      };

      const existing = deduped.get(offerKey);
      if (!existing || offer.priceKzt < existing.priceKzt) {
        deduped.set(offerKey, offer);
      }
    }
  }

  return {
    supplierKey,
    supplierName,
    offers: [...deduped.values()],
    skippedRows,
    detectedUsdKztRate
  };
}
