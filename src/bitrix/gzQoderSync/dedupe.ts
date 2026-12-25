/**
 * Pure deduplication (year-aware for plans, origin/title for lots) and
 * strict C43:NEW-only expiration/status archiving classification.
 */
import { dayOnly, extractDealPlanYear, normalizeBin, parseDealAmount } from "./filters.js";
import {
  GZ_LOT_ARCHIVE_STAGE_ID,
  GZ_LOT_CANCELLED_STAGE_ID,
  GZ_LOT_FAILED_STAGE_ID,
  GZ_LOT_NEW_STAGE_ID,
  GZ_LOT_ORIGINATOR_ID,
  GZ_PLAN_ORIGINATOR_ID,
  type ArchiveAction,
  type ExistingLotDeal,
  type ExistingPlanDeal,
  type LotCandidate,
  type PlanCandidate
} from "./types.js";

const AMOUNT_TOLERANCE_TENGE = 1;
const CANCELLED_STATUS_RE = /^(отменен|отменён|отказ от закупки|закупка отменена)/i;
const FAILED_STATUS_RE = /^закупка не состоялась/i;
const COMPLETED_STATUS_RE = /^(закупка состоялась|договор заключен|договор заключён|договор действует|завершено|завершен|завершён)/i;

export interface PlanDuplicateMatch {
  readonly kind: "existing" | "duplicate";
  readonly deal: ExistingPlanDeal;
  readonly reason: string;
}

/**
 * Checks whether a plan candidate already exists in Bitrix24.
 * Exact ID/link checks apply across all deals; `BIN + amount (±1 ₸)` applies
 * STRICTLY within the same plan year so a 2026 deal (e.g. lost deal 56139)
 * never blocks a 2027 plan (e.g. 89945949).
 */
export function findPlanDuplicate(
  candidate: Pick<PlanCandidate, "externalId" | "zakupId" | "customerBin" | "amount" | "year">,
  existingDeals: readonly ExistingPlanDeal[]
): PlanDuplicateMatch | null {
  const ext = candidate.externalId.trim();
  const expectedOrigin = `gz-plan:${ext}`;
  const zakupIdMarker = `/plan-items/${candidate.zakupId}`;
  const searchMarker = `q=${ext}`;

  for (const deal of existingDeals) {
    if (String(deal.ORIGIN_ID ?? "").trim() === expectedOrigin) {
      return { kind: "existing", deal, reason: "ORIGIN_ID" };
    }
    if (String(deal.UF_CRM_PLAN_ID ?? "").trim() === ext) {
      return { kind: "existing", deal, reason: "UF_CRM_PLAN_ID" };
    }
    if (String(deal.UF_CRM_6A436D5A3614C ?? "").trim() === ext) {
      return { kind: "existing", deal, reason: "UF_CRM_6A436D5A3614C" };
    }
    const links = [deal.UF_CRM_PLAN_LINK, deal.UF_CRM_1782386571874_IU_XLS].map((v) => String(v ?? ""));
    if (links.some((link) => link.includes(zakupIdMarker) || (ext && link.includes(searchMarker)))) {
      return { kind: "existing", deal, reason: "UF_CRM_PLAN_LINK" };
    }
  }

  const candBin = normalizeBin(candidate.customerBin);
  if (candBin && candidate.amount > 0) {
    for (const deal of existingDeals) {
      const dealBin = normalizeBin(deal.UF_CRM_6627AEBD7C2D2);
      if (dealBin !== candBin) continue;

      const dealYear = extractDealPlanYear(deal);
      if (dealYear !== candidate.year) continue;

      const dealAmount = parseDealAmount(deal.UF_CRM_1715597423325) ?? parseDealAmount(deal.OPPORTUNITY);
      if (dealAmount !== null && Math.abs(dealAmount - candidate.amount) <= AMOUNT_TOLERANCE_TENGE) {
        return { kind: "duplicate", deal, reason: `BIN+amount(${candidate.year})` };
      }
    }
  }

  return null;
}

export function buildRevisionCandidates(
  candidate: Pick<PlanCandidate, "customerBin" | "truCode" | "year">,
  existingDeals: readonly ExistingPlanDeal[]
): ExistingPlanDeal[] {
  const candBin = normalizeBin(candidate.customerBin);
  const candTru = String(candidate.truCode ?? "").trim();
  if (!candBin) return [];
  return existingDeals.filter((deal) => {
    if (String(deal.ORIGINATOR_ID ?? "") !== GZ_PLAN_ORIGINATOR_ID) return false;
    if (normalizeBin(deal.UF_CRM_6627AEBD7C2D2) !== candBin) return false;
    const dealYear = extractDealPlanYear(deal);
    if (dealYear !== null && dealYear !== candidate.year) return false;
    if (candTru && deal.UF_CRM_6A436D5A19612 && deal.UF_CRM_6A436D5A19612.trim() !== candTru) return false;
    return true;
  });
}

function normalizeTitle(value: string | null | undefined): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().toLocaleLowerCase("ru");
}

export function buildLotTitleText(lot: Pick<LotCandidate, "lotNumber" | "announceNumber" | "customerName" | "lotName">): string {
  const header = lot.announceNumber.trim()
    ? `[GZ лот ${lot.lotNumber.trim()} | ${lot.announceNumber.trim()}]`
    : `[GZ лот ${lot.lotNumber.trim()}]`;
  return `${header} ${lot.customerName.trim()} — ${lot.lotName.trim()}`.slice(0, 250);
}

export function findLotDuplicate(
  candidate: Pick<LotCandidate, "lotNumber" | "announceNumber" | "customerName" | "lotName">,
  existingDeals: readonly ExistingLotDeal[]
): ExistingLotDeal | null {
  const expectedOrigin = `gz-lot:${candidate.lotNumber.trim()}`;
  const expectedTitle = normalizeTitle(buildLotTitleText(candidate));

  for (const deal of existingDeals) {
    if (String(deal.ORIGIN_ID ?? "").trim() === expectedOrigin) return deal;
    if (expectedTitle && normalizeTitle(deal.TITLE) === expectedTitle) return deal;
  }
  return null;
}

export function extractLotNumberFromDeal(deal: Pick<ExistingLotDeal, "ORIGIN_ID" | "TITLE">): string | null {
  const origin = String(deal.ORIGIN_ID ?? "").trim();
  if (origin.startsWith("gz-lot:")) {
    const num = origin.slice("gz-lot:".length).trim();
    return num || null;
  }
  const titleMatch = /\[GZ\s+лот\s+([^\]|]+)/i.exec(String(deal.TITLE ?? ""));
  return titleMatch?.[1]?.trim() || null;
}

/**
 * Classifies whether a cat=43 deal should be archived.
 * CRITICAL: strictly ignores ANY deal not on stage `C43:NEW` or already closed.
 *
 * Live DEAL_STAGE_43 semantics verified on Bitrix24:
 * - C43:UC_305ZC0 = «Закупка отменена»
 * - C43:UC_8KK2ZM = «Закупка не состоялась»
 * - C43:UC_ARCHIVE = «Архив (срок истёк)»
 */
export function classifyLotArchiveAction(
  deal: ExistingLotDeal,
  todayAlmaty: string,
  portalStatus: string | null
): ArchiveAction | null {
  if (deal.CLOSED === "Y") return null;
  if (deal.STAGE_ID !== GZ_LOT_NEW_STAGE_ID) return null;

  const status = String(portalStatus ?? deal.UF_CRM_6627AEBD85B4D ?? "").trim();
  const closeDay = dayOnly(deal.CLOSEDATE);
  const isExpired = Boolean(closeDay) && closeDay < todayAlmaty;
  const lotNumber = extractLotNumberFromDeal(deal) ?? "";

  if (status && CANCELLED_STATUS_RE.test(status)) {
    return {
      dealId: deal.ID,
      lotNumber,
      title: String(deal.TITLE ?? ""),
      closeDate: closeDay || null,
      portalStatus: status,
      targetStageId: GZ_LOT_CANCELLED_STAGE_ID,
      reason: `portal_status:${status}`
    };
  }
  if (status && FAILED_STATUS_RE.test(status)) {
    return {
      dealId: deal.ID,
      lotNumber,
      title: String(deal.TITLE ?? ""),
      closeDate: closeDay || null,
      portalStatus: status,
      targetStageId: GZ_LOT_FAILED_STAGE_ID,
      reason: `portal_status:${status}`
    };
  }
  if (status && COMPLETED_STATUS_RE.test(status)) {
    return {
      dealId: deal.ID,
      lotNumber,
      title: String(deal.TITLE ?? ""),
      closeDate: closeDay || null,
      portalStatus: status,
      targetStageId: GZ_LOT_ARCHIVE_STAGE_ID,
      reason: `portal_status:${status}`
    };
  }
  if (isExpired) {
    return {
      dealId: deal.ID,
      lotNumber,
      title: String(deal.TITLE ?? ""),
      closeDate: closeDay,
      portalStatus: status || null,
      targetStageId: GZ_LOT_ARCHIVE_STAGE_ID,
      reason: `closedate_expired:${closeDay}<${todayAlmaty}`
    };
  }
  return null;
}

export function isGzLotOrigin(deal: Pick<ExistingLotDeal, "ORIGINATOR_ID" | "ORIGIN_ID">): boolean {
  return deal.ORIGINATOR_ID === GZ_LOT_ORIGINATOR_ID || String(deal.ORIGIN_ID ?? "").startsWith("gz-lot:");
}
