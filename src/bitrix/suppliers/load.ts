import type { ReadOnlyBitrixClient } from "../reporting/readOnlyClient.js";
import { detectSupplierIdentity, isNonPricelistFile, parseSupplierWorkbook } from "./parseWorkbook.js";
import {
  SUPPLIER_CATEGORIES,
  type SupplierCategoryId,
  type SupplierFeedSummary,
  type SupplierOffer,
  type SuppliersCatalogPayload,
  type UsdKztRateSource
} from "./types.js";

export const DEFAULT_SUPPLIERS_FOLDER_ID = 83963;
export const DEFAULT_USD_KZT_RATE = 500;
/** Игнорируем устаревшие архивные файлы старше 14 дней от самого свежего прайса в папке. */
export const DEFAULT_MAX_FILE_AGE_DAYS = 14;

export interface DiskFileItem {
  readonly ID: string | number;
  readonly NAME: string;
  readonly TYPE: string;
  readonly CREATE_TIME?: string;
  readonly UPDATE_TIME?: string;
  readonly DOWNLOAD_URL?: string;
  readonly [key: string]: unknown;
}

export interface LoadSuppliersOptions {
  readonly reader: Pick<ReadOnlyBitrixClient, "listAllBatched">;
  readonly folderId?: number | string;
  readonly usdKztRate?: number;
  readonly portal?: string;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => Date;
}

const EXCEL_EXT_RE = /\.(?:xlsx|xls)$/i;

function itemTimestamp(item: DiskFileItem): number {
  const upd = Date.parse(item.UPDATE_TIME ?? "");
  if (!Number.isNaN(upd)) return upd;
  const crt = Date.parse(item.CREATE_TIME ?? "");
  return Number.isNaN(crt) ? 0 : crt;
}

function itemNumericId(item: DiskFileItem): number {
  const num = Number(item.ID);
  return Number.isFinite(num) ? num : 0;
}

/** Выбирает по 1 самому свежему актуальному файлу Excel на каждого поставщика (отсеивая архивные и не-прайсы). */
export function selectLatestSupplierFiles(
  items: readonly DiskFileItem[],
  maxAgeDays = DEFAULT_MAX_FILE_AGE_DAYS
): Array<{
  readonly supplierKey: string;
  readonly supplierName: string;
  readonly file: DiskFileItem;
}> {
  const excelItems = items.filter(
    (item) => item.TYPE === "file" && EXCEL_EXT_RE.test(item.NAME ?? "") && !isNonPricelistFile(item.NAME ?? "")
  );
  const newestTs = excelItems.reduce((max, item) => Math.max(max, itemTimestamp(item)), 0);
  const minAllowedTs = newestTs > 0 && maxAgeDays > 0 ? newestTs - maxAgeDays * 24 * 60 * 60 * 1000 : 0;

  const latestByKey = new Map<string, { supplierKey: string; supplierName: string; file: DiskFileItem }>();

  for (const item of excelItems) {
    const ts = itemTimestamp(item);
    if (minAllowedTs > 0 && ts > 0 && ts < minAllowedTs) continue;

    const identity = detectSupplierIdentity(item.NAME);
    const prev = latestByKey.get(identity.key);
    if (!prev) {
      latestByKey.set(identity.key, { supplierKey: identity.key, supplierName: identity.name, file: item });
      continue;
    }
    const prevTs = itemTimestamp(prev.file);
    if (ts > prevTs || (ts === prevTs && itemNumericId(item) > itemNumericId(prev.file))) {
      latestByKey.set(identity.key, { supplierKey: identity.key, supplierName: identity.name, file: item });
    }
  }

  return [...latestByKey.values()].sort((a, b) => a.supplierName.localeCompare(b.supplierName, "ru"));
}

function toAlmatyDateString(date: Date): string {
  const almaty = new Date(date.getTime() + 5 * 60 * 60 * 1000);
  return almaty.toISOString().slice(0, 10);
}

function buildCategoryCounts(offers: readonly SupplierOffer[]): Record<SupplierCategoryId, number> {
  const counts = Object.fromEntries(SUPPLIER_CATEGORIES.map((c) => [c.id, 0])) as Record<SupplierCategoryId, number>;
  for (const offer of offers) {
    counts[offer.category] += 1;
  }
  return counts;
}

export async function loadSuppliersCatalog(options: LoadSuppliersOptions): Promise<SuppliersCatalogPayload> {
  const folderId = options.folderId ?? DEFAULT_SUPPLIERS_FOLDER_ID;
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ? options.now() : new Date();
  let effectiveUsdRate = options.usdKztRate ?? DEFAULT_USD_KZT_RATE;
  // Значение курса не меняем — только честно фиксируем, откуда оно взялось и на какую дату файла.
  const rateIsManual = options.usdKztRate !== undefined;
  let usdKztRateSource: UsdKztRateSource = rateIsManual ? "manual" : "default";
  let usdKztRateSourceLabel = rateIsManual ? "задан при сборке" : "значение по умолчанию";
  let usdKztRateAsOf: string | undefined;

  const children = await options.reader.listAllBatched<DiskFileItem>("disk.folder.getchildren", {
    id: Number(folderId)
  });

  const latestFiles = selectLatestSupplierFiles(children);

  // Сначала скачиваем и разбираем VS Trade (если есть), чтобы вытянуть актуальный курс USD/KZT для остальных USD-прайсов.
  const ordered = [
    ...latestFiles.filter((f) => f.supplierKey === "vs-trade"),
    ...latestFiles.filter((f) => f.supplierKey !== "vs-trade")
  ];

  const feeds: SupplierFeedSummary[] = [];
  const allOffers: SupplierOffer[] = [];

  for (const entry of ordered) {
    const updatedAt = entry.file.UPDATE_TIME || entry.file.CREATE_TIME || now.toISOString();
    if (!entry.file.DOWNLOAD_URL) {
      feeds.push({
        supplier: entry.supplierName,
        supplierKey: entry.supplierKey,
        fileName: entry.file.NAME,
        updatedAt,
        offerCount: 0,
        skippedRows: 0,
        status: "error",
        message: "Нет ссылки скачивания файла"
      });
      continue;
    }

    try {
      const response = await fetchFn(entry.file.DOWNLOAD_URL);
      if (!response.ok) {
        feeds.push({
          supplier: entry.supplierName,
          supplierKey: entry.supplierKey,
          fileName: entry.file.NAME,
          updatedAt,
          offerCount: 0,
          skippedRows: 0,
          status: "error",
          message: `Ошибка загрузки (HTTP ${response.status})`
        });
        continue;
      }

      const arrayBuffer = await response.arrayBuffer();
      const parsed = parseSupplierWorkbook(Buffer.from(arrayBuffer), {
        fileName: entry.file.NAME,
        supplierKey: entry.supplierKey,
        supplierName: entry.supplierName,
        usdKztRate: effectiveUsdRate
      });

      if (parsed.detectedUsdKztRate && !options.usdKztRate) {
        effectiveUsdRate = parsed.detectedUsdKztRate;
        usdKztRateSource = "supplier-pricelist";
        usdKztRateSourceLabel = entry.supplierName;
        // Собственной даты у курса в прайсе нет: показываем дату файла-источника на Диске.
        usdKztRateAsOf = updatedAt;
      }

      allOffers.push(...parsed.offers);
      feeds.push({
        supplier: entry.supplierName,
        supplierKey: entry.supplierKey,
        fileName: entry.file.NAME,
        updatedAt,
        offerCount: parsed.offers.length,
        skippedRows: parsed.skippedRows,
        status: parsed.offers.length > 0 ? "ok" : "warning",
        ...(parsed.offers.length === 0 ? { message: "Нет позиций из 6 целевых категорий в наличии" } : {})
      });
    } catch (err) {
      feeds.push({
        supplier: entry.supplierName,
        supplierKey: entry.supplierKey,
        fileName: entry.file.NAME,
        updatedAt,
        offerCount: 0,
        skippedRows: 0,
        status: "error",
        message: `Ошибка разбора файла (${(err as Error).name})`
      });
    }
  }

  const sortedFeeds = [...feeds].sort((a, b) => a.supplier.localeCompare(b.supplier, "ru"));
  const sortedOffers = [...allOffers].sort((a, b) => a.priceKzt - b.priceKzt || a.name.localeCompare(b.name, "ru"));

  return {
    generatedAt: now.toISOString(),
    asOfDate: toAlmatyDateString(now),
    usdKztRate: effectiveUsdRate,
    usdKztRateSource,
    usdKztRateSourceLabel,
    ...(usdKztRateAsOf ? { usdKztRateAsOf } : {}),
    ...(options.portal ? { portal: options.portal } : {}),
    totalOffers: sortedOffers.length,
    countsByCategory: buildCategoryCounts(sortedOffers),
    feeds: sortedFeeds,
    offers: sortedOffers
  };
}
