/**
 * Активные лоты госзакупок (ЭГЗ, system_id=1) из открытого API zakup.gov.kz.
 *
 * С 05.12.2026 HTML-поиск лотов на procurement.gov.kz / old.goszakup.gov.kz перестал
 * пополняться (последнее объявление там 18062796-1), тогда как API zakup.gov.kz и
 * ows.goszakup.gov.kz отдают свежие лоты в реальном времени.
 *
 * Выгрузка сохраняет тот же формат Excel (`writeLotsWorkbook`), что и
 * `exportGoszakupLotsByNstru`, поэтому запись в Bitrix (`bitrix-push-gz-lots.mts`) не меняется.
 */
import {
  filterLotRows,
  writeLotsWorkbook,
  type GoszakupLotsNstruResult,
  type GoszakupLotsNstruRow
} from "./goszakupLotsNstruExporter.js";
import { GzCollectionState, isTransientNetworkError } from "./gzCollection.js";
import { zakupListAll, type ZakupApiOptions } from "./zakupPublicApi.js";
import { zakupAnnouncementUrl, zakupLotSearchUrl, zakupOrganizationUrl } from "./zakupLinks.js";

const DEFAULT_YEAR = 2026;
const DEFAULT_OUT_PATH = "exports/gz-lots-latest.xlsx";
const GZ_SYSTEM_ID = 1;
/** Вид предмета закупки «Товар» в zakup.gov.kz (2 — Работа, 3 — Услуга). */
const GOODS_SUBJECT_ID = 1;
const ALMATY_OFFSET_MS = 5 * 3_600_000;
const NAIVE_DT_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?/;
const TZ_SUFFIX_RE = /(Z|[+-]\d{2}:?\d{2})$/i;

/** Статусы лотов, считающиеся открытыми по умолчанию (если не заданы в конфиге). */
const DEFAULT_OPEN_STATUSES = [
  "Опубликован",
  "Опубликован (прием заявок)",
  "Опубликован (дополнение заявок)",
  "Опубликован (прием ценовых предложений)"
];

export interface ZakupLotListItem {
  id: number;
  external_id?: number | string | null;
  announcement_id?: number | null;
  announcement_external_id?: number | string | null;
  announcement_number?: string | null;
  announcement_name_ru?: string | null;
  lot_number?: string | null;
  name_ru?: string | null;
  organization_name?: string | null;
  quantity?: number | string | null;
  total_price?: number | string | null;
  purchase_method_name?: string | null;
  status_name?: string | null;
  offer_end_date?: string | null;
  enstru_key?: string | null;
  enstrus?: Array<{ code?: string | null; name_ru?: string | null; short_description_ru?: string | null }> | null;
  purchase_subject_id?: number[] | number | null;
  system?: { id?: number | null; name?: string | null } | null;
  customers?: Array<{ id?: number | null; name_ru?: string | null; bin?: string | null }> | null;
}

export interface ZakupGzLotsOptions {
  nstruCodes?: string[];
  keywords?: string[];
  year?: number;
  months?: number[];
  wholeYear?: boolean;
  /** Разрешённые названия статусов (например, из `config/gz-lots-computers.json`). */
  statuses?: string[];
  minAmount?: number;
  excludeKeywords?: string[];
  outPath?: string;
  partialCollection?: boolean;
  maxConsecutiveNetworkFailures?: number;
  pauseMs?: number;
  now?: Date;
  zakup?: ZakupApiOptions;
  onProgress?: (message: string) => void;
}

function planYearIdFromYear(year: number): number {
  // На zakup.gov.kz 2026 год имеет plan_year_id = 12 (2025 -> 11, 2027 -> 13).
  return year - 2014;
}

function isGoodsPurchaseSubject(subjectId: number[] | number | null | undefined): boolean {
  if (subjectId == null) return true;
  if (Array.isArray(subjectId)) {
    return subjectId.length === 0 || subjectId.some((id) => Number(id) === GOODS_SUBJECT_ID);
  }
  return Number(subjectId) === GOODS_SUBJECT_ID;
}

function matchesAnyStatus(status: string, allowed: Set<string>): boolean {
  const normalized = status.trim().toLocaleLowerCase("ru");
  if (!normalized) return false;
  if (allowed.has(normalized)) return true;
  // Защитный fallback для вариантов «Опубликован (...)»
  if (allowed.has("опубликован") && normalized.startsWith("опубликован")) return true;
  return false;
}

function isOfferExpired(offerEndDate: string | null | undefined, now: Date): boolean {
  const raw = String(offerEndDate ?? "").trim();
  if (!raw) return false;
  let endAlmaty: string | null = null;
  if (TZ_SUFFIX_RE.test(raw)) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) {
      endAlmaty = new Date(parsed + ALMATY_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");
    }
  } else {
    const match = NAIVE_DT_RE.exec(raw);
    if (match) endAlmaty = `${match[1]} ${match[2]}:${match[3] ?? "00"}`;
  }
  if (!endAlmaty) return false;
  const nowAlmaty = new Date(now.getTime() + ALMATY_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");
  return endAlmaty < nowAlmaty;
}

function mapZakupLotToRow(item: ZakupLotListItem, query: string): GoszakupLotsNstruRow {
  const cust = item.customers?.[0];
  const lotNumber = String(item.lot_number ?? item.external_id ?? item.id).trim();
  const announceUrl = item.announcement_id
    ? zakupAnnouncementUrl(item.announcement_id)
    : lotNumber
      ? zakupLotSearchUrl(lotNumber)
      : "";
  const lotUrl = item.announcement_id
    ? zakupAnnouncementUrl(item.announcement_id, item.id)
    : lotNumber
      ? zakupLotSearchUrl(lotNumber)
      : "";
  const customerUrl = cust?.id ? zakupOrganizationUrl(cust.id) : "";
  const primaryName = String(item.name_ru ?? "").trim();
  const enstruName = String(item.enstrus?.find((entry) => entry?.name_ru?.trim())?.name_ru ?? "").trim();
  const fallbackName = String(item.announcement_name_ru ?? "").trim();

  return {
    nstru_code: query,
    month: "",
    lot_number: lotNumber,
    lot_name: primaryName || enstruName || fallbackName,
    announce_number: String(item.announcement_number ?? "").trim(),
    announce_name: String(item.announcement_name_ru ?? "").trim(),
    customer: String(item.organization_name ?? cust?.name_ru ?? "").trim(),
    quantity: item.quantity != null ? String(item.quantity) : "",
    amount: item.total_price != null ? String(item.total_price) : "",
    method: String(item.purchase_method_name ?? "").trim(),
    status: String(item.status_name ?? "").trim(),
    lot_url: lotUrl,
    announce_url: announceUrl,
    customer_url: customerUrl
  };
}

export async function exportZakupLotsByNstru(
  options: ZakupGzLotsOptions
): Promise<GoszakupLotsNstruResult> {
  const year = options.year ?? DEFAULT_YEAR;
  const planYearId = planYearIdFromYear(year);
  const queries = [...new Set([...(options.nstruCodes ?? []), ...(options.keywords ?? [])].map((q) => q.trim()).filter(Boolean))];
  const allowedStatuses = new Set(
    (options.statuses && options.statuses.length > 0 ? options.statuses : DEFAULT_OPEN_STATUSES)
      .map((s) => s.trim().toLocaleLowerCase("ru"))
      .filter(Boolean)
  );
  const outPath = options.outPath ?? DEFAULT_OUT_PATH;
  const log = options.onProgress ?? ((message: string) => console.log(message));
  const state = new GzCollectionState(options.maxConsecutiveNetworkFailures);
  const byLot = new Map<string, GoszakupLotsNstruRow>();

  for (const query of queries) {
    const queryCtx = { stage: "lots" as const, year, months: options.months ?? [], query };
    if (options.partialCollection && state.skipIfOpen(queryCtx)) continue;
    try {
      const items = await zakupListAll<ZakupLotListItem>(
        "/public/lots/",
        { q: query, plan_year_id: planYearId },
        { ...options.zakup, pauseMs: options.pauseMs ?? 120 }
      );
      let kept = 0;
      const now = options.now ?? new Date();
      for (const item of items) {
        if (item.system?.id != null && item.system.id !== GZ_SYSTEM_ID) continue;
        if (!isGoodsPurchaseSubject(item.purchase_subject_id)) continue;
        const status = String(item.status_name ?? "").trim();
        if (!matchesAnyStatus(status, allowedStatuses)) continue;
        if (isOfferExpired(item.offer_end_date, now)) continue;
        const row = mapZakupLotToRow(item, query);
        if (!row.lot_number) continue;
        if (!byLot.has(row.lot_number)) {
          byLot.set(row.lot_number, row);
          kept += 1;
        }
      }
      state.complete();
      log(`zakup lots: query="${query}" total=${items.length} active_added=${kept}`);
    } catch (error) {
      if (!options.partialCollection || !isTransientNetworkError(error)) throw error;
      state.fail(queryCtx, 1, null, 0, 1, error);
      log(`zakup lots: query="${query}" skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const filtered = filterLotRows(
    [...byLot.values()],
    options.minAmount ?? 0,
    options.excludeKeywords ?? []
  );

  await writeLotsWorkbook(outPath, filtered);
  return {
    xlsxPath: outPath,
    rows: filtered.length,
    codes: queries.length,
    months: options.months ?? [],
    ...state.report()
  };
}
