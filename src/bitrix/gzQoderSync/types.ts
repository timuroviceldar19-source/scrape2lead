/**
 * Shared types and constants for the Qoder GZ (system_id=1) → Bitrix24 synchronizer.
 */

export const ALMATY_OFFSET_MS = 5 * 3_600_000;
export const GZ_SYSTEM_ID = 1;
export const GZ_PLAN_ORIGINATOR_ID = "scrape2lead-gz-plans";
export const GZ_LOT_ORIGINATOR_ID = "scrape2lead-gz-lots";
export const GZ_LOT_CATEGORY_ID = 43;
export const GZ_LOT_NEW_STAGE_ID = "C43:NEW";
export const GZ_LOT_CANCELLED_STAGE_ID = "C43:UC_305ZC0";
export const GZ_LOT_FAILED_STAGE_ID = "C43:UC_8KK2ZM";
export const GZ_LOT_ARCHIVE_STAGE_ID = "C43:UC_ARCHIVE";

export const LOT_QUEUE_ASSIGNEES = [559, 2417] as const;
export const DEFAULT_PLAN_ASSIGNED_BY_ID = 2301;

export const COMPANY_BIN_FIELD = "UF_CRM_666171B20E9E3";
export const DEAL_BIN_FIELD = "UF_CRM_6627AEBD7C2D2";
export const DEAL_FIXED_TAG_FIELD = "UF_CRM_1780987134";
export const DEAL_FIXED_TAG_VALUES = [1899, 2179, 1653, 29, 1981, 2255, 67] as const;
export const DEAL_DIRECTION_FIELD = "UF_CRM_1705406174976";
export const DEAL_DIRECTION_VALUE = 57;
export const DEAL_INTEREST_FIELD = "UF_CRM_S2L_CUSTOMER_INTEREST";
export const DEAL_INTEREST_VALUE = 765;

export const GOODS_TRU_PREFIXES = [
  "262011.",
  "262013.",
  "262030.",
  "329959.",
  "265152."
] as const;

export const DEFAULT_ALLOWED_LOT_STATUSES = [
  "Опубликован",
  "Опубликован (прием заявок)",
  "Опубликован (дополнение заявок)",
  "Опубликован (прием ценовых предложений)"
] as const;

export interface AlmatyNow {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly isoDate: string;
  readonly isoDateTime: string;
  readonly label: string;
}

export interface PlanWindow {
  readonly year: number;
  readonly months: readonly number[];
}

export interface FailedQueryEntry {
  readonly scope: "plans" | "lots" | "ows" | "detail" | "org" | "archive" | "bitrix";
  readonly key: string;
  readonly reason: string;
}

export interface ZakupOrganizationProfile {
  readonly id: number;
  readonly bin: string | null;
  readonly name: string | null;
  readonly fullName: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly website: string | null;
  readonly address: string | null;
  readonly directorName: string | null;
  readonly reportingAdmin: string | null;
  readonly orgUrl: string;
}

export interface ExistingPlanDeal {
  readonly ID: string;
  readonly CATEGORY_ID?: string | null;
  readonly STAGE_ID?: string | null;
  readonly CLOSED?: string | null;
  readonly ORIGINATOR_ID?: string | null;
  readonly ORIGIN_ID?: string | null;
  readonly OPPORTUNITY?: string | null;
  readonly DATE_CREATE?: string | null;
  readonly UF_CRM_PLAN_ID?: string | null;
  readonly UF_CRM_6A436D5A3614C?: string | null;
  readonly UF_CRM_PLAN_LINK?: string | null;
  readonly UF_CRM_1782386571874_IU_XLS?: string | null;
  readonly UF_CRM_1715597423325?: string | null;
  readonly UF_CRM_MONTH?: string | null;
  readonly UF_CRM_1715597726664?: string | null;
  readonly UF_CRM_1782386433277_IU_XLS?: string | null;
  readonly UF_CRM_6627AEBD7C2D2?: string | null;
  readonly UF_CRM_6A436D5A19612?: string | null;
}

export interface ExistingLotDeal {
  readonly ID: string;
  readonly TITLE?: string | null;
  readonly CATEGORY_ID?: string | null;
  readonly STAGE_ID?: string | null;
  readonly STAGE_SEMANTIC_ID?: string | null;
  readonly CLOSED?: string | null;
  readonly ASSIGNED_BY_ID?: string | null;
  readonly DATE_CREATE?: string | null;
  readonly BEGINDATE?: string | null;
  readonly CLOSEDATE?: string | null;
  readonly ORIGINATOR_ID?: string | null;
  readonly ORIGIN_ID?: string | null;
  readonly COMPANY_ID?: string | null;
  readonly UF_CRM_6627AEBD85B4D?: string | null;
}

export interface PlanCandidate {
  readonly sourceConfig: "main" | "pk";
  readonly zakupId: number;
  readonly externalId: string;
  readonly year: number;
  readonly monthId: number;
  readonly plannedMonth: string;
  readonly status: string;
  readonly quantity: number | null;
  readonly unitPrice: number | null;
  readonly amount: number;
  readonly unit: string | null;
  readonly purchaseMethod: string | null;
  readonly keyword: string;
  readonly truCode: string | null;
  readonly itemName: string;
  readonly shortSpec: string | null;
  readonly extraDescription: string | null;
  readonly deliveryPlace: string | null;
  readonly organizationId: number | null;
  readonly customerName: string;
  readonly customerBin: string | null;
  readonly planUrl: string;
  readonly customerUrl: string | null;
  readonly purchaseSubjectId: unknown;
}

export interface LotCandidate {
  readonly zakupId: number;
  readonly lotNumber: string;
  readonly announceId: number | null;
  readonly announceNumber: string;
  readonly announceName: string;
  readonly lotName: string;
  readonly truCode: string | null;
  readonly query: string;
  readonly customerName: string;
  readonly customerId: number | null;
  readonly customerBin: string | null;
  readonly quantity: number | null;
  readonly amount: number;
  readonly method: string;
  readonly status: string;
  readonly startAlmaty: string | null;
  readonly endAlmaty: string | null;
  readonly announceUrl: string;
  readonly lotUrl: string;
  readonly customerUrl: string | null;
  readonly purchaseSubjectId: unknown;
  readonly planYearIds: readonly number[];
}

export interface SyncActionPlan {
  readonly dealId?: string;
  readonly externalId?: string;
  readonly lotNumber?: string;
  readonly title: string;
  readonly categoryId: number;
  readonly stageId: string;
  readonly assignedById: number;
  readonly amount: number;
  readonly period?: string;
  readonly reason?: string;
  readonly url?: string;
}

export interface ArchiveAction {
  readonly dealId: string;
  readonly lotNumber: string;
  readonly title: string;
  readonly closeDate: string | null;
  readonly portalStatus: string | null;
  readonly targetStageId: string;
  readonly reason: string;
}

export interface GzQoderSyncReport {
  readonly mode: "dry-run" | "execute";
  readonly checkedAtAlmaty: string;
  readonly planWindows: readonly PlanWindow[];
  readonly lotYears: readonly number[];
  readonly plans: {
    readonly fetchedRaw: number;
    readonly droppedWorkService: number;
    readonly droppedQuantityRule: number;
    readonly droppedStatusOws: number;
    readonly droppedSuperseded: number;
    readonly skippedExisting: number;
    readonly skippedDuplicate: number;
    readonly skippedRevision: number;
    readonly skippedInvalid: number;
    readonly candidates: readonly SyncActionPlan[];
    readonly created: readonly SyncActionPlan[];
    readonly duplicates: readonly { externalId: string; dealId: string; reason: string }[];
  };
  readonly lots: {
    readonly fetchedRaw: number;
    readonly droppedExpired: number;
    readonly droppedWorkService: number;
    readonly droppedQuantityRule: number;
    readonly skippedExisting: number;
    readonly nextAssigneeStart: number;
    readonly candidates: readonly SyncActionPlan[];
    readonly created: readonly SyncActionPlan[];
  };
  readonly archive: {
    readonly scannedNewDeals: number;
    readonly candidates: readonly ArchiveAction[];
    readonly archived: readonly ArchiveAction[];
  };
  readonly failedQueries: readonly FailedQueryEntry[];
}
