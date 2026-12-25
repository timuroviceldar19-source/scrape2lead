/**
 * Resilient zakup.gov.kz REST + OWS GraphQL fetchers with retries and explicit
 * failedQueries tracking (never silently swallowing errors or aborting a full run).
 */
import { goszakupGraphqlAll } from "../../kz/goszakupGraphql.js";
import { matchesPlanStatus } from "../../kz/goszakupPlanHtmlParser.js";
import { resolvePlanStatusNames } from "../../kz/gzPlansConfig.js";
import {
  zakupAnnouncementUrl,
  zakupLotSearchUrl,
  zakupOrganizationUrl,
  zakupPlanItemUrl,
  zakupPlanSearchUrl
} from "../../kz/zakupLinks.js";
import {
  mapWithConcurrency,
  zakupGet,
  zakupListAll,
  ZakupRecordNotFoundError,
  type ZakupApiOptions
} from "../../kz/zakupPublicApi.js";
import {
  formatMonthWithYear,
  isAlmatyDateTimeExpired,
  normalizeBin,
  parseAlmatyDateTime
} from "./filters.js";
import {
  DEFAULT_ALLOWED_LOT_STATUSES,
  GZ_SYSTEM_ID,
  type AlmatyNow,
  type FailedQueryEntry,
  type LotCandidate,
  type PlanCandidate,
  type PlanWindow,
  type ZakupOrganizationProfile
} from "./types.js";

const OWS_CHUNK_SIZE = 50;
const DETAIL_CONCURRENCY = 4;
const ORG_CACHE_MAX_TRIES = 1;

interface YearDictRow { id: number; year: number }

interface RawPlanListRow {
  id: number;
  external_id?: string | number | null;
  month_id?: number | null;
  month_name?: string | null;
  status_name?: string | null;
  count?: number | null;
  organization_id?: number | null;
  unit_price?: number | null;
  total_price?: number | null;
  purchase_method_name?: string | null;
  organization_name?: string | null;
  purchase_subject_id?: unknown;
  enstru?: { code?: string | null; name_ru?: string | null } | null;
}

interface RawPlanDetail {
  id: number;
  external_id?: string | number | null;
  name_ru?: string | null;
  description_ru?: string | null;
  extra_description_ru?: string | null;
  purchase_subject_id?: unknown;
  organization?: { id?: number | null; iin_bin?: string | null; name_ru?: string | null; name?: string | null } | null;
  enstru?: { code?: string | null; name_ru?: string | null; short_description_ru?: string | null } | null;
  measure?: { name_ru?: string | null; name?: string | null } | null;
  delivery_address?: unknown;
  deliveries?: Array<{ kato_full_name_ru?: string | null; kato_full_name?: string | null }> | null;
}

interface RawLotRow {
  id: number;
  external_id?: string | number | null;
  announcement_id?: number | null;
  announcement_external_id?: number | null;
  announcement_number?: string | null;
  announcement_name_ru?: string | null;
  lot_number?: string | null;
  name_ru?: string | null;
  organization_name?: string | null;
  quantity?: number | string | null;
  total_price?: number | string | null;
  purchase_method_name?: string | null;
  status_name?: string | null;
  offer_start_date?: string | null;
  offer_end_date?: string | null;
  purchase_subject_id?: unknown;
  plan_year_id?: number[] | number | null;
  enstru_key?: string | null;
  enstrus?: Array<{ code?: string | null; name_ru?: string | null }> | null;
  system?: { id?: number | null } | null;
  customers?: Array<{ id?: number | null; name_ru?: string | null; bin?: string | null }> | null;
}

interface RawOrgDetail {
  id: number;
  iin_bin?: string | null;
  name_ru?: string | null;
  name?: string | null;
  full_name_ru?: string | null;
  full_name?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  directors?: Array<{ full_name?: string | null }> | null;
  addresses?: Array<{
    street?: string | null;
    house?: string | null;
    city?: string | null;
    kato?: { full_name_ru?: string | null } | null;
  }> | null;
  report_admin?: Array<{ name_ru?: string | null; full_name_ru?: string | null }> | null;
}

export async function fetchYearDictionary(api: ZakupApiOptions): Promise<Map<number, number>> {
  const rows = await zakupGet<YearDictRow[]>("/dicts/years/", {}, api);
  if (!Array.isArray(rows)) throw new Error("zakup /dicts/years/ returned non-array");
  const map = new Map<number, number>();
  for (const row of rows) {
    if (Number.isInteger(row.year) && Number.isInteger(row.id)) map.set(row.year, row.id);
  }
  return map;
}

export interface PlanSourceConfig {
  readonly sourceConfig: "main" | "pk";
  readonly keywords: readonly string[];
  readonly statuses: readonly string[];
  readonly minAmount: number;
  readonly excludeKeywords: readonly string[];
  readonly includeTruCodePrefixes: readonly string[];
}

export async function fetchRawPlanCandidates(
  sources: readonly PlanSourceConfig[],
  windows: readonly PlanWindow[],
  yearIds: ReadonlyMap<number, number>,
  api: ZakupApiOptions,
  failed: FailedQueryEntry[]
): Promise<Map<string, { row: RawPlanListRow; source: PlanSourceConfig; year: number; keyword: string }>> {
  const byExternalId = new Map<string, { row: RawPlanListRow; source: PlanSourceConfig; year: number; keyword: string }>();

  for (const source of sources) {
    const allowedStatuses = resolvePlanStatusNames([...source.statuses]);
    for (const window of windows) {
      const planYearId = yearIds.get(window.year);
      if (!planYearId) continue;

      for (const keyword of source.keywords) {
        try {
          const rows = await zakupListAll<RawPlanListRow>("/public/plan-items/", {
            q: keyword,
            system_id__in: String(GZ_SYSTEM_ID),
            plan_year_id: planYearId,
            month_id__in: window.months.join("__")
          }, api);

          for (const row of rows) {
            const ext = String(row.external_id ?? "").trim();
            if (!/^\d+$/.test(ext) || !Number.isSafeInteger(row.id)) continue;
            if (!matchesPlanStatus(row.status_name ?? null, allowedStatuses)) continue;
            if (row.month_id != null && !window.months.includes(Number(row.month_id))) continue;
            if (Number(row.total_price ?? 0) < source.minAmount) continue;

            const prev = byExternalId.get(ext);
            if (!prev || row.id > prev.row.id) {
              byExternalId.set(ext, { row, source, year: window.year, keyword });
            }
          }
        } catch (error) {
          failed.push({
            scope: "plans",
            key: `${source.sourceConfig}:${window.year}:${keyword}`,
            reason: error instanceof Error ? error.message : String(error)
          });
        }
      }
    }
  }
  return byExternalId;
}

export async function fetchPlanDetailAndVerifyUrl(
  entry: { row: RawPlanListRow; source: PlanSourceConfig; year: number; keyword: string },
  api: ZakupApiOptions,
  failed: FailedQueryEntry[]
): Promise<PlanCandidate | null> {
  const ext = String(entry.row.external_id ?? "").trim();
  let detail: RawPlanDetail | null = null;
  let verifiedUrl = zakupPlanSearchUrl(ext);

  try {
    detail = await zakupGet<RawPlanDetail>(`/public/plan-items/${entry.row.id}/`, {}, api);
    verifiedUrl = zakupPlanItemUrl(entry.row.id);
  } catch (error) {
    if (!(error instanceof ZakupRecordNotFoundError)) {
      failed.push({
        scope: "detail",
        key: `plan-item:${entry.row.id}(${ext})`,
        reason: error instanceof Error ? error.message : String(error)
      });
    }
    return null;
  }

  const bin = normalizeBin(detail.organization?.iin_bin);
  const orgId = detail.organization?.id ?? entry.row.organization_id ?? null;
  const truCode = cleanStr(detail.enstru?.code) ?? cleanStr(entry.row.enstru?.code);
  const itemName = cleanStr(detail.name_ru) ?? cleanStr(detail.enstru?.name_ru) ?? cleanStr(entry.row.enstru?.name_ru) ?? entry.keyword;
  const addresses = [
    cleanStr(detail.delivery_address),
    ...(detail.deliveries ?? []).map((d) => cleanStr(d.kato_full_name_ru) ?? cleanStr(d.kato_full_name))
  ].filter((v): v is string => Boolean(v));

  return {
    sourceConfig: entry.source.sourceConfig,
    zakupId: entry.row.id,
    externalId: ext,
    year: entry.year,
    monthId: Number(entry.row.month_id ?? 1),
    plannedMonth: formatMonthWithYear(entry.row.month_name, entry.year),
    status: cleanStr(entry.row.status_name) ?? "",
    quantity: entry.row.count != null && Number.isFinite(Number(entry.row.count)) ? Number(entry.row.count) : null,
    unitPrice: entry.row.unit_price != null && Number.isFinite(Number(entry.row.unit_price)) ? Number(entry.row.unit_price) : null,
    amount: Number(entry.row.total_price ?? 0),
    unit: cleanStr(detail.measure?.name_ru) ?? cleanStr(detail.measure?.name),
    purchaseMethod: cleanStr(entry.row.purchase_method_name),
    keyword: entry.keyword,
    truCode,
    itemName,
    shortSpec: cleanStr(detail.description_ru) ?? cleanStr(detail.enstru?.short_description_ru),
    extraDescription: cleanStr(detail.extra_description_ru),
    deliveryPlace: [...new Set(addresses)].join("; ") || null,
    organizationId: orgId,
    customerName: cleanStr(detail.organization?.name_ru) ?? cleanStr(detail.organization?.name) ?? cleanStr(entry.row.organization_name) ?? "",
    customerBin: bin,
    planUrl: verifiedUrl,
    customerUrl: orgId ? zakupOrganizationUrl(orgId) : null,
    purchaseSubjectId: detail.purchase_subject_id ?? entry.row.purchase_subject_id
  };
}

export async function verifyPlanStatusesOws(
  externalIds: readonly string[],
  token: string | null,
  failed: FailedQueryEntry[]
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!token?.trim() || externalIds.length === 0) return result;

  const query = `query($ids:[Int]){Plans(filter:{id:$ids},limit:50){id RefPlnPointStatus{nameRu}}}`;
  for (let i = 0; i < externalIds.length; i += OWS_CHUNK_SIZE) {
    const chunk = externalIds.slice(i, i + OWS_CHUNK_SIZE).map((id) => Number(id)).filter((n) => Number.isSafeInteger(n) && n > 0);
    if (chunk.length === 0) continue;
    try {
      const rows = await goszakupGraphqlAll<{ id?: number; RefPlnPointStatus?: { nameRu?: string | null } | null }>(
        query,
        { ids: chunk },
        "Plans",
        { token }
      );
      for (const row of rows) {
        if (row.id && row.RefPlnPointStatus?.nameRu) {
          result.set(String(row.id), row.RefPlnPointStatus.nameRu.trim());
        }
      }
    } catch (error) {
      failed.push({
        scope: "ows",
        key: `plans-chunk-${i}`,
        reason: error instanceof Error ? error.message : String(error)
      });
    }
  }
  return result;
}

export async function hasLaterZakupPlanVersion(
  externalId: string,
  organizationId: number | null,
  api: ZakupApiOptions,
  failed: FailedQueryEntry[]
): Promise<boolean> {
  try {
    const rows = await zakupListAll<RawPlanListRow>("/public/plan-items/", {
      q: externalId,
      system_id__in: String(GZ_SYSTEM_ID)
    }, api);
    return rows.some((row) => {
      const other = String(row.external_id ?? "").trim();
      if (!/^\d+$/.test(other) || Number(other) <= Number(externalId)) return false;
      return organizationId === null || row.organization_id == null || Number(row.organization_id) === organizationId;
    });
  } catch (error) {
    failed.push({
      scope: "plans",
      key: `version-check:${externalId}`,
      reason: error instanceof Error ? error.message : String(error)
    });
    return false;
  }
}

export function createZakupChainLookup(api: ZakupApiOptions): (planNumber: string) => Promise<readonly string[]> {
  const cache = new Map<string, Promise<readonly string[]>>();
  return (planNumber: string) => {
    const key = planNumber.trim();
    const existing = cache.get(key);
    if (existing) return existing;
    const pending = zakupListAll<RawPlanListRow>("/public/plan-items/", {
      q: key,
      system_id__in: String(GZ_SYSTEM_ID)
    }, api)
      .then((rows) => rows.map((r) => String(r.external_id ?? "").trim()).filter((v) => /^\d+$/.test(v)))
      .catch(() => [] as string[]);
    cache.set(key, pending);
    return pending;
  };
}

export async function fetchOpenLotCandidates(
  queries: readonly string[],
  statuses: readonly string[],
  minAmount: number,
  years: readonly number[],
  yearIds: ReadonlyMap<number, number>,
  nowAlmaty: AlmatyNow,
  token: string | null,
  api: ZakupApiOptions,
  failed: FailedQueryEntry[]
): Promise<{ candidates: LotCandidate[]; fetchedRaw: number; droppedExpired: number }> {
  const allowedStatuses = new Set(
    (statuses.length > 0 ? statuses : DEFAULT_ALLOWED_LOT_STATUSES).map((s) => s.trim().toLocaleLowerCase("ru"))
  );
  const byLot = new Map<string, { item: RawLotRow; query: string }>();
  let fetchedRaw = 0;

  for (const year of years) {
    const planYearId = yearIds.get(year);
    if (!planYearId) continue;

    for (const query of queries) {
      for (const extraFilter of [
        { offer_end_date__gte: nowAlmaty.isoDate },
        { offer_end_date__isnull: true }
      ]) {
        try {
          const rows = await zakupListAll<RawLotRow>("/public/lots/", {
            q: query,
            system_id: GZ_SYSTEM_ID,
            plan_year_id: planYearId,
            ...extraFilter
          }, api);
          fetchedRaw += rows.length;
          for (const item of rows) {
            if (item.system?.id != null && item.system.id !== GZ_SYSTEM_ID) continue;
            const status = cleanStr(item.status_name) ?? "";
            const normStatus = status.toLocaleLowerCase("ru");
            const ok = allowedStatuses.has(normStatus)
              || (allowedStatuses.has("опубликован") && normStatus.startsWith("опубликован"));
            if (!ok) continue;
            if (Number(item.total_price ?? 0) < minAmount) continue;
            const lotNumber = cleanStr(item.lot_number) ?? String(item.external_id ?? item.id);
            if (!lotNumber) continue;
            if (!byLot.has(lotNumber)) byLot.set(lotNumber, { item, query });
          }
        } catch (error) {
          failed.push({
            scope: "lots",
            key: `${year}:${query}:${Object.keys(extraFilter)[0]}`,
            reason: error instanceof Error ? error.message : String(error)
          });
        }
      }
    }
  }

  let droppedExpired = 0;
  const candidates: LotCandidate[] = [];
  const entries = [...byLot.values()];
  const mapped = await mapWithConcurrency(entries, DETAIL_CONCURRENCY, async ({ item, query }) => {
    const lotNumber = (cleanStr(item.lot_number) ?? String(item.external_id ?? item.id)).trim();
    let startAlmaty = parseAlmatyDateTime(item.offer_start_date);
    let endAlmaty = parseAlmatyDateTime(item.offer_end_date);

    if (!endAlmaty && token?.trim()) {
      const gqWindow = await fetchLotWindowFromOws(lotNumber, token, failed);
      if (gqWindow) {
        startAlmaty = startAlmaty ?? parseAlmatyDateTime(gqWindow.startDate);
        endAlmaty = parseAlmatyDateTime(gqWindow.endDate);
      }
    }

    if (endAlmaty && isAlmatyDateTimeExpired(endAlmaty, nowAlmaty)) {
      return { expired: true as const };
    }

    const cust = item.customers?.[0];
    const enstruMatch = item.enstrus?.find((e) => cleanStr(e?.code)) ?? null;
    const lotName = cleanStr(item.name_ru)
      ?? cleanStr(item.enstrus?.find((e) => cleanStr(e?.name_ru))?.name_ru)
      ?? cleanStr(item.announcement_name_ru)
      ?? query;
    const announceUrl = item.announcement_id
      ? zakupAnnouncementUrl(item.announcement_id)
      : zakupLotSearchUrl(lotNumber);
    const lotUrl = item.announcement_id
      ? zakupAnnouncementUrl(item.announcement_id, item.id)
      : zakupLotSearchUrl(lotNumber);
    const yearList = Array.isArray(item.plan_year_id)
      ? item.plan_year_id
      : item.plan_year_id != null
        ? [item.plan_year_id]
        : [];

    const candidate: LotCandidate = {
      zakupId: item.id,
      lotNumber,
      announceId: item.announcement_id ?? null,
      announceNumber: cleanStr(item.announcement_number) ?? "",
      announceName: cleanStr(item.announcement_name_ru) ?? "",
      lotName,
      truCode: cleanStr(item.enstru_key) ?? cleanStr(enstruMatch?.code) ?? (/^\d{6}\./.test(query) ? query : null),
      query,
      customerName: cleanStr(item.organization_name) ?? cleanStr(cust?.name_ru) ?? "",
      customerId: cust?.id ?? null,
      customerBin: normalizeBin(cust?.bin),
      quantity: item.quantity != null && Number.isFinite(Number(item.quantity)) ? Number(item.quantity) : null,
      amount: Number(item.total_price ?? 0),
      method: cleanStr(item.purchase_method_name) ?? "",
      status: cleanStr(item.status_name) ?? "",
      startAlmaty,
      endAlmaty,
      announceUrl,
      lotUrl,
      customerUrl: cust?.id ? zakupOrganizationUrl(cust.id) : null,
      purchaseSubjectId: item.purchase_subject_id,
      planYearIds: yearList
    };
    return { expired: false as const, candidate };
  });

  for (const res of mapped) {
    if (res.expired) droppedExpired += 1;
    else candidates.push(res.candidate);
  }
  return { candidates, fetchedRaw, droppedExpired };
}

async function fetchLotWindowFromOws(
  lotNumber: string,
  token: string,
  failed: FailedQueryEntry[]
): Promise<{ startDate: string | null; endDate: string | null } | null> {
  const query = `query($lot:String){Lots(filter:{lotNumber:$lot},limit:5){lotNumber TrdBuy{startDate endDate}}}`;
  try {
    const rows = await goszakupGraphqlAll<{ TrdBuy?: { startDate?: string | null; endDate?: string | null } | null }>(
      query,
      { lot: lotNumber },
      "Lots",
      { token }
    );
    const tb = rows[0]?.TrdBuy;
    if (!tb) return null;
    return { startDate: tb.startDate ?? null, endDate: tb.endDate ?? null };
  } catch (error) {
    failed.push({
      scope: "ows",
      key: `lot-window:${lotNumber}`,
      reason: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}

export async function fetchLotPortalStatus(
  lotNumber: string,
  api: ZakupApiOptions,
  failed: FailedQueryEntry[]
): Promise<string | null> {
  if (!lotNumber.trim()) return null;
  try {
    const rows = await zakupListAll<RawLotRow>("/public/lots/", {
      lot_number: lotNumber.trim(),
      system_id: GZ_SYSTEM_ID
    }, api);
    const exact = rows.find((r) => cleanStr(r.lot_number) === lotNumber.trim()) ?? rows[0];
    return cleanStr(exact?.status_name) ?? null;
  } catch (error) {
    failed.push({
      scope: "archive",
      key: `lot-status:${lotNumber}`,
      reason: error instanceof Error ? error.message : String(error)
    });
    return null;
  }
}

export function createOrganizationFetcher(api: ZakupApiOptions, failed: FailedQueryEntry[]) {
  const cache = new Map<number, ZakupOrganizationProfile | null>();
  return async (orgId: number | null): Promise<ZakupOrganizationProfile | null> => {
    if (!orgId || !Number.isSafeInteger(orgId) || orgId <= 0) return null;
    if (cache.has(orgId)) return cache.get(orgId) ?? null;

    let profile: ZakupOrganizationProfile | null = null;
    try {
      const org = await zakupGet<RawOrgDetail>(`/public/organizations/${orgId}/`, {}, {
        ...api,
        maxRetries: api.maxRetries ?? ORG_CACHE_MAX_TRIES
      });
      const addrObj = org.addresses?.[0];
      const addrParts = [addrObj?.kato?.full_name_ru ?? addrObj?.city, addrObj?.street, addrObj?.house].filter(Boolean);
      const adminObj = org.report_admin?.[0];
      profile = {
        id: org.id,
        bin: normalizeBin(org.iin_bin),
        name: cleanStr(org.name_ru) ?? cleanStr(org.name),
        fullName: cleanStr(org.full_name_ru) ?? cleanStr(org.full_name),
        phone: cleanStr(org.phone),
        email: cleanStr(org.email),
        website: cleanStr(org.website),
        address: addrParts.length ? addrParts.join(", ") : null,
        directorName: cleanStr(org.directors?.[0]?.full_name),
        reportingAdmin: cleanStr(adminObj?.name_ru) ?? cleanStr(adminObj?.full_name_ru),
        orgUrl: zakupOrganizationUrl(org.id)
      };
    } catch (error) {
      failed.push({
        scope: "org",
        key: `org:${orgId}`,
        reason: error instanceof Error ? error.message : String(error)
      });
    }
    cache.set(orgId, profile);
    return profile;
  };
}

function cleanStr(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed || null;
}
