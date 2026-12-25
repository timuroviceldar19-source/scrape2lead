/**
 * Live link audit and self-healing for zakup.gov.kz URLs stored in Bitrix24 deals.
 *
 * zakup.gov.kz uses internal database row IDs in `/plan-items/<id>`. When a plan
 * item changes status or gets revised/deleted on EGZ, the old internal row ID can
 * disappear (HTTP 404) even while the official plan number (`external_id`) remains
 * reachable under a new live ID or via `/home/plan-items?q=<planNumber>&system_id__in=1`.
 */
import {
  zakupAnnouncementUrl,
  zakupOrganizationUrl,
  zakupPlanItemUrl,
  zakupPlanSearchUrl
} from "../kz/zakupLinks.js";
import { ZAKUP_API_URL } from "../kz/zakupPublicApi.js";

const GZ_SYSTEM_ID = "1";
const REQUEST_TIMEOUT_MS = 15_000;

export type PlanLinkResolutionStatus =
  | "already_ok"
  | "repaired_exact"
  | "repaired_revision"
  | "repaired_search_fallback"
  | "unchanged"
  | "skipped";

export interface PlanLinkResolution {
  status: PlanLinkResolutionStatus;
  newUrl: string | null;
  reason: string;
  resolvedPlanNumber?: string;
}

export interface ResolveLivePlanUrlOptions {
  currentUrl: string;
  customerBin?: string | null;
  fetchFn?: typeof fetch;
}

interface ZakupSearchRow {
  id: number;
  external_id?: string | number | null;
}

interface ZakupDetailResponse {
  id?: number;
  external_id?: string | number | null;
  organization?: { iin_bin?: string | null } | null;
}

export function extractZakupPlanItemId(url: string | null | undefined): string | null {
  const m = /^https?:\/\/(?:www\.)?zakup\.gov\.kz\/plan-items\/(\d+)\/?$/i.exec(String(url ?? "").trim());
  return m ? m[1] : null;
}

export function isSyntacticallyBrokenPlanUrl(url: string | null | undefined): boolean {
  const raw = String(url ?? "").trim();
  if (!raw) return false;
  if (/^https?:\/\/(?:www\.)?zakup\.gov\.kz\/(?:ru|kk|kz)\/plans\/view\/\d+\/?$/i.test(raw)) return true;
  if (/^https?:\/\/(?:www\.)?goszakup\.gov\.kz\/(?:ru|kz)\/registry\/plan\?/i.test(raw)) return true;
  return false;
}

export function isLegacyOldGoszakupPlanUrl(url: string | null | undefined): boolean {
  return /^https?:\/\/(?:(?:old|www)\.)?goszakup\.gov\.kz\/(?:ru|kz)\/registry\/show_plan\//i.test(String(url ?? "").trim());
}

export function isRepairCandidatePlanUrl(url: string | null | undefined): boolean {
  return (
    extractZakupPlanItemId(url) !== null ||
    isSyntacticallyBrokenPlanUrl(url) ||
    isLegacyOldGoszakupPlanUrl(url)
  );
}

export function rewriteBrokenZakupOrgUrl(url: string | null | undefined): string | null {
  const raw = String(url ?? "").trim();
  const m = /^https?:\/\/(?:www\.)?zakup\.gov\.kz\/(?:(?:ru|kk|kz)\/)?organizations(?:\/view)?\/(\d+)\/?$/i.exec(raw);
  return m ? zakupOrganizationUrl(m[1]) : null;
}

export function rewriteBrokenLotCommentUrls(comments: string): { updated: string; replacements: number } {
  let replacements = 0;
  let updated = comments.replace(
    /https?:\/\/(?:www\.)?zakup\.gov\.kz\/(?:(?:ru|kk|kz)\/)?organizations(?:\/view)?\/(\d+)\b/gi,
    (_match, id: string) => {
      replacements += 1;
      return zakupOrganizationUrl(id);
    }
  );
  updated = updated.replace(
    /https?:\/\/(?:www\.)?zakup\.gov\.kz\/announcements\/(\d+)\b/gi,
    (_match, id: string) => {
      replacements += 1;
      return zakupAnnouncementUrl(id);
    }
  );
  return { updated, replacements };
}

export async function resolveLiveZakupPlanUrl(
  planNumber: string,
  options: ResolveLivePlanUrlOptions
): Promise<PlanLinkResolution> {
  const fetchFn = options.fetchFn ?? fetch;
  const currentUrl = options.currentUrl.trim();
  const cleanPlanNum = planNumber.trim();
  const cleanBin = normalizeBin(options.customerBin);

  const existingId = extractZakupPlanItemId(currentUrl);
  const syntacticallyBroken = isSyntacticallyBrokenPlanUrl(currentUrl);
  const legacyOldHost = isLegacyOldGoszakupPlanUrl(currentUrl);

  if (!existingId && !syntacticallyBroken && !legacyOldHost) {
    return { status: "unchanged", newUrl: null, reason: "non-target url" };
  }

  if (existingId) {
    const check = await fetchPlanDetailStatus(existingId, fetchFn);
    if (check.status === 200) {
      return { status: "already_ok", newUrl: null, reason: "live 200" };
    }
    if (check.status !== 404) {
      return { status: "skipped", newUrl: null, reason: `transient detail status ${check.status}` };
    }
  }

  if (!/^\d+$/.test(cleanPlanNum)) {
    return { status: "skipped", newUrl: null, reason: "missing numeric planNumber" };
  }

  const search = await fetchPlanSearchRows(cleanPlanNum, fetchFn);
  if (!search.ok) {
    if (syntacticallyBroken) {
      return {
        status: "repaired_search_fallback",
        newUrl: zakupPlanSearchUrl(cleanPlanNum),
        reason: `syntactically broken url, search status ${search.status}`
      };
    }
    return { status: "skipped", newUrl: null, reason: `transient search status ${search.status}` };
  }

  const exactMatch = await findFirstLiveRow(
    search.rows.filter((row) => String(row.external_id ?? "").trim() === cleanPlanNum),
    null,
    fetchFn
  );
  if (exactMatch) {
    return {
      status: "repaired_exact",
      newUrl: zakupPlanItemUrl(exactMatch.id),
      resolvedPlanNumber: cleanPlanNum,
      reason: "live exact external_id"
    };
  }

  if (cleanBin) {
    const newerCandidates = search.rows
      .filter((row) => {
        const ext = String(row.external_id ?? "").trim();
        return /^\d+$/.test(ext) && Number(ext) > Number(cleanPlanNum);
      })
      .sort((a, b) => Number(b.external_id) - Number(a.external_id));

    const revisionMatch = await findFirstLiveRow(newerCandidates, cleanBin, fetchFn);
    if (revisionMatch) {
      return {
        status: "repaired_revision",
        newUrl: zakupPlanItemUrl(revisionMatch.id),
        resolvedPlanNumber: String(revisionMatch.external_id),
        reason: "live newer revision with matching customer BIN"
      };
    }
  }

  if (legacyOldHost && search.rows.length === 0) {
    return { status: "unchanged", newUrl: null, reason: "legacy plan not indexed on zakup.gov.kz" };
  }

  return {
    status: "repaired_search_fallback",
    newUrl: zakupPlanSearchUrl(cleanPlanNum),
    reason: search.rows.length > 0 ? "search row exists, detail 404" : "deleted on zakup, fallback to search"
  };
}

export interface PlanDealLinkFields {
  UF_CRM_PLAN_LINK?: string | null;
  UF_CRM_1782386571874_IU_XLS?: string | null;
  UF_CRM_1782386080157_IU_XLS?: string | null;
  UF_CRM_1782274598760?: string | null;
  UF_CRM_6A436D5A5700E?: string | null;
}

export function buildPlanLinkUpdateFields(
  deal: PlanDealLinkFields,
  newPlanUrl: string | null
): Record<string, string> {
  const updates: Record<string, string> = {};
  const oldPrimary = cleanUrl(deal.UF_CRM_PLAN_LINK);

  if (newPlanUrl) {
    if (oldPrimary !== newPlanUrl) {
      updates.UF_CRM_PLAN_LINK = newPlanUrl;
    }
    const xlsPlan = cleanUrl(deal.UF_CRM_1782386571874_IU_XLS);
    if (xlsPlan && xlsPlan !== newPlanUrl && (xlsPlan === oldPrimary || isRepairCandidatePlanUrl(xlsPlan))) {
      updates.UF_CRM_1782386571874_IU_XLS = newPlanUrl;
    }
    const xlsItem = cleanUrl(deal.UF_CRM_1782386080157_IU_XLS);
    if (xlsItem && xlsItem !== newPlanUrl && (xlsItem === oldPrimary || isRepairCandidatePlanUrl(xlsItem))) {
      updates.UF_CRM_1782386080157_IU_XLS = newPlanUrl;
    }
  }

  for (const field of ["UF_CRM_1782274598760", "UF_CRM_6A436D5A5700E"] as const) {
    const fixedOrg = rewriteBrokenZakupOrgUrl(deal[field]);
    if (fixedOrg && fixedOrg !== cleanUrl(deal[field])) {
      updates[field] = fixedOrg;
    }
  }

  return updates;
}

async function findFirstLiveRow(
  rows: ZakupSearchRow[],
  requiredBin: string | null,
  fetchFn: typeof fetch
): Promise<ZakupSearchRow | null> {
  const seen = new Set<number>();
  for (const row of rows) {
    if (!Number.isSafeInteger(row.id) || seen.has(row.id)) continue;
    seen.add(row.id);
    const detail = await fetchPlanDetailStatus(String(row.id), fetchFn);
    if (detail.status !== 200) continue;
    if (requiredBin) {
      const detailBin = normalizeBin(detail.body?.organization?.iin_bin);
      if (detailBin !== requiredBin) continue;
    }
    return row;
  }
  return null;
}

async function fetchPlanDetailStatus(
  id: string,
  fetchFn: typeof fetch
): Promise<{ status: number; body?: ZakupDetailResponse }> {
  try {
    const res = await fetchFn(`${ZAKUP_API_URL}/public/plan-items/${encodeURIComponent(id)}/`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (res.status === 200) {
      const body = (await res.json()) as ZakupDetailResponse;
      return { status: 200, body };
    }
    return { status: res.status };
  } catch {
    return { status: 0 };
  }
}

async function fetchPlanSearchRows(
  planNumber: string,
  fetchFn: typeof fetch
): Promise<{ ok: boolean; status: number; rows: ZakupSearchRow[] }> {
  const params = new URLSearchParams({
    limit: "10",
    system_id__in: GZ_SYSTEM_ID,
    q: planNumber
  });
  try {
    const res = await fetchFn(`${ZAKUP_API_URL}/public/plan-items/?${params.toString()}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (res.status !== 200) return { ok: false, status: res.status, rows: [] };
    const body = (await res.json()) as { results?: ZakupSearchRow[] };
    return { ok: true, status: 200, rows: Array.isArray(body.results) ? body.results : [] };
  } catch {
    return { ok: false, status: 0, rows: [] };
  }
}

function cleanUrl(value: string | null | undefined): string {
  return String(value ?? "").trim();
}

function normalizeBin(value: string | null | undefined): string | null {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length === 12 ? digits : null;
}
