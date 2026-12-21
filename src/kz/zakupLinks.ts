/**
 * Valid public SPA routes on zakup.gov.kz (Единая платформа закупок РК),
 * verified against PublicApp router bundles and live portal pages.
 *
 * Nonexistent paths such as `/ru/plans/view/:id`, `/ru/organizations/view/:id`,
 * `/organizations/:id`, `/announcements/:id`, and `/lots/:id` render a 404 page.
 */
import { toCurrentPortalUrl } from "./goszakupOrigin.js";

export const ZAKUP_ORIGIN = "https://zakup.gov.kz";
const GZ_SYSTEM_ID = "1";

const ZAKUP_HOSTS = new Set(["zakup.gov.kz", "www.zakup.gov.kz"]);
const LEGACY_GZ_HOSTS = new Set(["goszakup.gov.kz", "www.goszakup.gov.kz"]);

export function zakupPlanItemUrl(id: string | number): string {
  return `${ZAKUP_ORIGIN}/plan-items/${encodeURIComponent(String(id).trim())}`;
}

export function zakupPlanSearchUrl(planNumber: string | number): string {
  const params = new URLSearchParams({
    q: String(planNumber).trim(),
    system_id__in: GZ_SYSTEM_ID
  });
  return `${ZAKUP_ORIGIN}/home/plan-items?${params.toString()}`;
}

export function zakupOrganizationUrl(organizationId: string | number): string {
  return `${ZAKUP_ORIGIN}/registry/pipp/${encodeURIComponent(String(organizationId).trim())}`;
}

export function zakupAnnouncementUrl(
  announcementId: string | number,
  lotId?: string | number | null
): string {
  const base = `${ZAKUP_ORIGIN}/announcement/${encodeURIComponent(String(announcementId).trim())}`;
  const trimmedLot = lotId == null ? "" : String(lotId).trim();
  return trimmedLot ? `${base}#lot-${encodeURIComponent(trimmedLot)}` : base;
}

export function zakupLotSearchUrl(lotNumber: string): string {
  const params = new URLSearchParams({
    q: lotNumber.trim(),
    system_id__in: GZ_SYSTEM_ID
  });
  return `${ZAKUP_ORIGIN}/home/lots?${params.toString()}`;
}

export interface NormalizePortalUrlOptions {
  planNumber?: string | null;
  lotNumber?: string | null;
}

/**
 * Rewrites known broken zakup.gov.kz / legacy goszakup.gov.kz URL patterns into
 * live public SPA routes and delegates remaining legacy hosts to `toCurrentPortalUrl`.
 */
export function normalizeZakupPortalUrl(
  url: string,
  options: NormalizePortalUrlOptions = {}
): string {
  const raw = url.trim();
  if (!raw) return "";

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return url;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return url;

  const host = parsed.hostname.toLocaleLowerCase("en");
  const planNum = cleanNumeric(options.planNumber);
  const lotNum = options.lotNumber?.trim() || "";

  if (ZAKUP_HOSTS.has(host)) {
    const planView = /^\/(?:ru|kk|kz)\/plans\/view\/(\d+)\/?$/i.exec(parsed.pathname);
    if (planView) {
      return planNum ? zakupPlanSearchUrl(planNum) : zakupPlanItemUrl(planView[1]);
    }
    const orgBroken = /^\/(?:(?:ru|kk|kz)\/)?organizations(?:\/view)?\/(\d+)\/?$/i.exec(parsed.pathname);
    if (orgBroken) {
      return zakupOrganizationUrl(orgBroken[1]);
    }
    const annPlural = /^\/announcements\/(\d+)\/?$/i.exec(parsed.pathname);
    if (annPlural) {
      return zakupAnnouncementUrl(annPlural[1]);
    }
    const lotBroken = /^\/lots\/(\d+)\/?$/i.exec(parsed.pathname);
    if (lotBroken && lotNum) {
      return zakupLotSearchUrl(lotNum);
    }
    return parsed.href;
  }

  if (LEGACY_GZ_HOSTS.has(host) && /^\/(?:ru|kz)\/registry\/plan\/?$/i.test(parsed.pathname)) {
    const queryPlanNum = cleanNumeric(parsed.searchParams.get("filter[plan_number]")) ?? planNum;
    if (queryPlanNum) return zakupPlanSearchUrl(queryPlanNum);
  }

  return toCurrentPortalUrl(raw);
}

function cleanNumeric(value: string | null | undefined): string | null {
  const trimmed = String(value ?? "").trim();
  return /^\d+$/.test(trimmed) ? trimmed : null;
}
