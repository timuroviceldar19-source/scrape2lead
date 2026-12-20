import fs from "node:fs";
import { acquireRunLock, releaseRunLock } from "../automation/core.js";
import { bidWindowComment, bidWindowFields, isPlaceholderWindow, type LotDateDeal } from "./gzLotDates.js";
import {
  addAnnounceNumberToTitle,
  LOT_CONTEST_NUMBER_FIELD,
  LOT_TENDER_NUMBER_FIELD,
  LOT_TENDER_URL_FIELD
} from "./gzLotFields.js";
import { fetchLotBidWindow, zakupDateToAlmaty, type LotBidWindow, type LotWindowOptions } from "../kz/goszakupLotWindow.js";
import { zakupListAll } from "../kz/zakupPublicApi.js";
import { goszakupGraphqlAll, goszakupGraphqlPage } from "../kz/goszakupGraphql.js";
import { withGzSourceFallback } from "../kz/zakupGzRegistry.js";
import type { GzItemFamilies } from "./gzDealOutcome.js";
import {
  buildPlanIndex,
  buildPlanLotTimelineComment,
  buildSafeDealLinkUpdate,
  FORBIDDEN_DEAL_UPDATE_FIELDS,
  hasExistingLotComment,
  isTerminalLotStatus,
  LINKED_LOTS_FIELD,
  LINKED_PLANS_FIELD,
  LOT_ORIGINATOR_ID as LINK_LOT_ORIGINATOR_ID,
  parseCrmDealRef,
  PLAN_ORIGINATOR_ID,
  resolvePlanLotMatches,
  type LotLinkDeal,
  type OwsLotPointLookup,
  type OwsPlanLookup,
  type PlanLinkDeal,
  type PlanLotMatchResult
} from "./gzPlanLotLink.js";
import type { ReadOnlyBitrixClient } from "./reporting/readOnlyClient.js";

export const LOT_ORIGINATOR_ID = "scrape2lead-gz-lots";
export const LOT_CATEGORY_ID = 43;

export const LOT_EXISTING_DEAL_FIELDS = [
  "ID",
  "TITLE",
  "ORIGIN_ID",
  "COMPANY_ID",
  "STAGE_SEMANTIC_ID",
  "CLOSED",
  "DATE_CREATE",
  "BEGINDATE",
  "CLOSEDATE",
  "COMMENTS",
  "UF_CRM_6627AEBD85B4D",
  LOT_TENDER_NUMBER_FIELD,
  LOT_CONTEST_NUMBER_FIELD,
  LOT_TENDER_URL_FIELD
] as const;

export interface ExistingLotDeal extends LotDateDeal {
  ID: string;
  TITLE?: string | null;
  COMPANY_ID: string | null;
  STAGE_SEMANTIC_ID?: string | null;
  CLOSED?: string | null;
  DATE_CREATE?: string | null;
  BEGINDATE?: string | null;
  CLOSEDATE?: string | null;
  COMMENTS?: string | null;
  UF_CRM_6627AEBD85B4D?: string | null;
  UF_CRM_1780635868018?: string | null;
  UF_CRM_1721625409804?: string | null;
  UF_CRM_1780635978250?: string | null;
}

export interface GzLotUpdateRow {
  lotNumber: string;
  lotName?: string;
  announceNumber?: string;
  announceName?: string;
  customer?: string;
  quantity?: string;
  amount?: string;
  method?: string;
  status: string;
  month?: string;
  query?: string;
  lotUrl?: string;
  announceUrl?: string;
  customerUrl?: string;
}

export interface LotDealUpdateEvaluation {
  action: "update" | "link_company" | "existing";
  updateFields: Record<string, unknown> | null;
  reasons: string[];
}

export interface LotStatusAndWindow {
  lotNumber: string;
  status: string | null;
  startDate: string | null;
  endDate: string | null;
}

const REGISTRY_DATE = /^(\d{4}-\d{2}-\d{2})/;

function dayOf(value: string | null | undefined): string {
  return REGISTRY_DATE.exec(String(value ?? "").trim())?.[1] ?? "";
}

export function hasBidWindowInComment(comments: string | null | undefined): boolean {
  return Boolean(comments && /Приём заявок:\s*\d{4}-\d{2}-\d{2}/.test(comments));
}

export function updateLotComments(
  existingComments: string | null | undefined,
  row: { lotNumber: string; status: string },
  bidWindow: LotBidWindow | null
): string {
  const windowComment = bidWindowComment(bidWindow);
  const statusLine = `Статус: ${row.status}`;

  if (!existingComments || !existingComments.trim()) {
    return [
      `GZ лот: ${row.lotNumber}`,
      windowComment,
      statusLine
    ].filter(Boolean).join("\n");
  }

  const lines = existingComments.split(/\r?\n/);
  let replacedWindow = false;
  let replacedStatus = false;

  const newLines = lines.map((line) => {
    if (/^Приём заявок:/i.test(line.trim())) {
      replacedWindow = true;
      return windowComment ?? "";
    }
    if (/^Статус:/i.test(line.trim())) {
      replacedStatus = true;
      return statusLine;
    }
    return line;
  }).filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""));

  if (!replacedWindow && windowComment) {
    // Insert after the first line ("GZ лот: ...")
    if (newLines.length > 0) {
      newLines.splice(1, 0, windowComment);
    } else {
      newLines.push(windowComment);
    }
  }

  if (!replacedStatus && statusLine) {
    newLines.push(statusLine);
  }

  return newLines.filter(Boolean).join("\n");
}

const TERMINAL_LOT_STATUS_RE = /^(закупка состоялась|закупка не состоялась|отменен|отменён|отказ от закупки|договор заключен|договор заключён|договор действует|завершено|завершен|завершён)/i;
const PUBLISHED_LOT_STATUS_RE = /^опубликован/i;

function isStatusRegression(currentStatus: string, newStatus: string): boolean {
  return TERMINAL_LOT_STATUS_RE.test(currentStatus) && PUBLISHED_LOT_STATUS_RE.test(newStatus);
}

export function evaluateLotDealUpdate(
  deal: ExistingLotDeal,
  row: GzLotUpdateRow,
  bidWindow: LotBidWindow | null,
  companyId: string | null
): LotDealUpdateEvaluation {
  const isOpen = deal.STAGE_SEMANTIC_ID !== "S" && deal.STAGE_SEMANTIC_ID !== "F" && deal.CLOSED !== "Y";
  if (!isOpen) {
    return { action: "existing", updateFields: null, reasons: ["deal_closed"] };
  }

  const currentStatus = (deal.UF_CRM_6627AEBD85B4D || "").trim();
  const newStatus = (row.status || "").trim();
  const statusChanged = Boolean(newStatus && currentStatus !== newStatus && !isStatusRegression(currentStatus, newStatus));
  const datesPlaceholder = isPlaceholderWindow(deal);
  const commentMissingDates = !hasBidWindowInComment(deal.COMMENTS);
  const datesNeedUpdate = datesPlaceholder || commentMissingDates;

  const announceNumber = (row.announceNumber || "").trim();
  const announceUrl = (row.announceUrl || "").trim();
  const nextTitle = deal.TITLE ? addAnnounceNumberToTitle(deal.TITLE, announceNumber) : null;
  const needsTenderNumber = Boolean(
    announceNumber && LOT_TENDER_NUMBER_FIELD in deal && !(deal[LOT_TENDER_NUMBER_FIELD] || "").trim()
  );
  const needsContestNumber = Boolean(
    announceNumber && LOT_CONTEST_NUMBER_FIELD in deal && !(deal[LOT_CONTEST_NUMBER_FIELD] || "").trim()
  );
  const needsTenderUrl = Boolean(
    announceUrl && LOT_TENDER_URL_FIELD in deal && !(deal[LOT_TENDER_URL_FIELD] || "").trim()
  );
  const searchFieldsNeedUpdate = Boolean(nextTitle || needsTenderNumber || needsContestNumber || needsTenderUrl);

  if (statusChanged || datesNeedUpdate || searchFieldsNeedUpdate) {
    const updateFields: Record<string, unknown> = {};
    const reasons: string[] = [];

    if (nextTitle) {
      updateFields.TITLE = nextTitle;
      reasons.push(`title_announce_added: ${announceNumber}`);
    }
    if (needsTenderNumber) {
      updateFields[LOT_TENDER_NUMBER_FIELD] = announceNumber;
      reasons.push(`tender_number_filled: ${announceNumber}`);
    }
    if (needsContestNumber) {
      updateFields[LOT_CONTEST_NUMBER_FIELD] = announceNumber;
      reasons.push(`contest_number_filled: ${announceNumber}`);
    }
    if (needsTenderUrl) {
      updateFields[LOT_TENDER_URL_FIELD] = announceUrl;
      reasons.push("tender_url_filled");
    }

    if (statusChanged) {
      updateFields.UF_CRM_6627AEBD85B4D = newStatus;
      reasons.push(`status_changed: ${currentStatus || "-"} -> ${newStatus}`);
    }

    const wf = bidWindowFields(bidWindow);
    if (wf.BEGINDATE && wf.BEGINDATE !== dayOf(deal.BEGINDATE)) {
      updateFields.BEGINDATE = wf.BEGINDATE;
      reasons.push(`begindate_updated: ${wf.BEGINDATE}`);
    }
    if (wf.CLOSEDATE && wf.CLOSEDATE !== dayOf(deal.CLOSEDATE)) {
      updateFields.CLOSEDATE = wf.CLOSEDATE;
      reasons.push(`closedate_updated: ${wf.CLOSEDATE}`);
    }

    if (statusChanged || datesNeedUpdate) {
      const updatedComments = updateLotComments(deal.COMMENTS, row, bidWindow);
      if (updatedComments && updatedComments !== (deal.COMMENTS || "").trim()) {
        updateFields.COMMENTS = updatedComments;
        reasons.push("comments_updated");
      }
    }

    if (companyId && !deal.COMPANY_ID) {
      updateFields.COMPANY_ID = companyId;
      reasons.push(`company_linked: ${companyId}`);
    }

    if (Object.keys(updateFields).length > 0) {
      return { action: "update", updateFields, reasons };
    }
  }

  if (companyId && !deal.COMPANY_ID) {
    return {
      action: "link_company",
      updateFields: { COMPANY_ID: companyId },
      reasons: [`company_linked: ${companyId}`]
    };
  }

  return { action: "existing", updateFields: null, reasons: [] };
}

const LOT_STATUS_GRAPHQL = `query($lot: String) {
  Lots(filter: { lotNumber: $lot }, limit: 1) {
    lotNumber
    RefLotsStatus { nameRu }
    TrdBuy { startDate endDate }
  }
}`;

export async function fetchLotStatusAndWindow(
  lotNumber: string,
  options: LotWindowOptions = {}
): Promise<LotStatusAndWindow | null> {
  return withGzSourceFallback(
    async () => {
      const rows = await zakupListAll<{
        lot_number?: string;
        status?: { name?: string };
        status_name?: string;
        offer_start_date?: string | null;
        offer_end_date?: string | null;
      }>("/public/lots/", { lot_number: lotNumber, system_id: 1 }, options);

      const exact = rows.find((r) => r.lot_number === lotNumber) || rows[0];
      if (!exact) return null;

      const status = exact.status?.name || exact.status_name || null;
      const startDate = zakupDateToAlmaty(exact.offer_start_date);
      const endDate = zakupDateToAlmaty(exact.offer_end_date);

      return {
        lotNumber,
        status,
        startDate,
        endDate
      };
    },
    async () => {
      const lots = await goszakupGraphqlAll<{
        RefLotsStatus?: { nameRu?: string } | null;
        TrdBuy?: { startDate?: unknown; endDate?: unknown } | null;
      }>(
        LOT_STATUS_GRAPHQL,
        { lot: lotNumber },
        "Lots",
        { ...options, token: options.token! }
      );

      const first = lots[0];
      if (!first) return null;

      const cleanStr = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
      return {
        lotNumber,
        status: cleanStr(first.RefLotsStatus?.nameRu),
        startDate: cleanStr(first.TrdBuy?.startDate),
        endDate: cleanStr(first.TrdBuy?.endDate)
      };
    },
    options.token
  );
}

export interface SyncOpenLotsOptions {
  token?: string | null;
  execute?: boolean;
  todayAlmaty?: string;
  knownLotNumbers?: Set<string>;
  linkPlans?: boolean;
}

export interface SyncOpenLotsStats {
  total: number;
  checked: number;
  updated: number;
  unchanged: number;
  failed: number;
}

export interface DealSyncClient {
  listAllBatched<T extends Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>
  ): Promise<T[]>;
  updateDeal?(id: string, fields: Record<string, unknown>): Promise<void>;
  call?(method: string, body?: unknown): Promise<unknown>;
}

export async function syncOpenLotDeals(
  client: DealSyncClient,
  options: SyncOpenLotsOptions = {}
): Promise<SyncOpenLotsStats> {
  const stats: SyncOpenLotsStats = { total: 0, checked: 0, updated: 0, unchanged: 0, failed: 0 };
  const filter: Record<string, unknown> = {
    CATEGORY_ID: LOT_CATEGORY_ID,
    ORIGINATOR_ID: LOT_ORIGINATOR_ID,
    STAGE_SEMANTIC_ID: "P"
  };

  const deals = await client.listAllBatched<Record<string, unknown>>("crm.deal.list", {
    filter,
    select: [...LOT_EXISTING_DEAL_FIELDS]
  });

  stats.total = deals.length;
  console.log(`[sync-open] открытых сделок воронки ${LOT_CATEGORY_ID}: ${deals.length}`);

  for (const raw of deals) {
    const origin = String(raw.ORIGIN_ID || "");
    const lotNumber = origin.startsWith("gz-lot:") ? origin.slice(7) : "";
    if (!lotNumber) continue;

    // If deal was already processed in today's active rows and close date is in future, we can skip
    // unless linkPlans is explicitly enabled (fixes H4: future-close lots must still be considered).
    const closeDay = dayOf(raw.CLOSEDATE as string);
    if (!options.linkPlans && options.knownLotNumbers?.has(lotNumber) && options.todayAlmaty && closeDay > options.todayAlmaty) {
      stats.unchanged += 1;
      continue;
    }

    stats.checked += 1;
    try {
      const portalLot = await fetchLotStatusAndWindow(lotNumber, { token: options.token });
      if (!portalLot || !portalLot.status) {
        stats.unchanged += 1;
        continue;
      }

      const existingDeal: ExistingLotDeal = {
        ID: String(raw.ID),
        COMPANY_ID: raw.COMPANY_ID ? String(raw.COMPANY_ID) : null,
        STAGE_SEMANTIC_ID: raw.STAGE_SEMANTIC_ID ? String(raw.STAGE_SEMANTIC_ID) : null,
        CLOSED: raw.CLOSED ? String(raw.CLOSED) : null,
        DATE_CREATE: raw.DATE_CREATE ? String(raw.DATE_CREATE) : null,
        BEGINDATE: raw.BEGINDATE ? String(raw.BEGINDATE) : null,
        CLOSEDATE: raw.CLOSEDATE ? String(raw.CLOSEDATE) : null,
        COMMENTS: raw.COMMENTS ? String(raw.COMMENTS) : null,
        UF_CRM_6627AEBD85B4D: raw.UF_CRM_6627AEBD85B4D ? String(raw.UF_CRM_6627AEBD85B4D) : null
      };

      const bidWindow: LotBidWindow | null = portalLot.startDate || portalLot.endDate
        ? { startDate: portalLot.startDate, endDate: portalLot.endDate }
        : null;

      const evalResult = evaluateLotDealUpdate(
        existingDeal,
        { lotNumber, status: portalLot.status },
        bidWindow,
        existingDeal.COMPANY_ID
      );

      if (evalResult.action === "update" && evalResult.updateFields) {
        if (options.execute) {
          if (client.updateDeal) {
            await client.updateDeal(existingDeal.ID, evalResult.updateFields);
          } else if (client.call) {
            await client.call("crm.deal.update", { id: existingDeal.ID, fields: evalResult.updateFields });
          }
          stats.updated += 1;
          console.log(`[sync-updated] deal ${existingDeal.ID} (lot ${lotNumber}): ${evalResult.reasons.join(", ")}`);
        } else {
          stats.updated += 1;
          console.log(`[dry-run] sync update deal ${existingDeal.ID} (lot ${lotNumber}): ${JSON.stringify(evalResult.updateFields)}`);
        }
      } else {
        stats.unchanged += 1;
      }
    } catch (err) {
      stats.failed += 1;
      console.warn(`[sync-failed] deal ${raw.ID} lot ${lotNumber}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return stats;
}

// ---------------------------------------------------------------------------
// Plan ↔ Lot Linking Orchestration (shared by backfill CLI & incremental push)
// ---------------------------------------------------------------------------

export const PLAN_LOT_LOCK_PATH = "runs/f3/plan-lot-link.lock";
export const DEFAULT_PLAN_LOT_LOCK_STALE_MINUTES = 60;
export const PLAN_LOT_LINK_ENABLED_ENV = "S2L_PLAN_LOT_LINK_ENABLED";
export const DEFAULT_GZ_OUTCOMES_CONFIG_PATH = "config/gz-deal-outcomes.json";

const BITRIX_CURSOR_PAGE_SIZE = 50;
const OWS_BATCH_CHUNK_SIZE = 50;
const TIMELINE_PAGE_SIZE = 50;
const TIMELINE_MAX_PAGES = 20;

export const PLAN_LINK_DEAL_SELECT = [
  "ID",
  "TITLE",
  "CATEGORY_ID",
  "STAGE_ID",
  "STAGE_SEMANTIC_ID",
  "CLOSED",
  "ORIGINATOR_ID",
  "ORIGIN_ID",
  "ASSIGNED_BY_ID",
  "COMPANY_ID",
  "OPPORTUNITY",
  "DATE_CREATE",
  "UF_CRM_PLAN_ID",
  "UF_CRM_1782386293000_IU_XLS",
  "UF_CRM_6A436D5A3614C",
  "UF_CRM_PLAN_LINK",
  "UF_CRM_1782386571874_IU_XLS",
  "UF_CRM_1782386080157_IU_XLS",
  "UF_CRM_6A436D5A19612",
  "UF_CRM_REF_ENSTRU_CODE",
  "UF_CRM_S2L_GZ_TRU",
  "UF_CRM_6627AEBD54B8D",
  "UF_CRM_ENSTRU_NAME",
  "UF_CRM_1715597423325",
  "UF_CRM_S2L_GZ_OUTCOME",
  LINKED_LOTS_FIELD
] as const;

export const LOT_LINK_DEAL_SELECT = [
  "ID",
  "TITLE",
  "CATEGORY_ID",
  "STAGE_ID",
  "STAGE_SEMANTIC_ID",
  "CLOSED",
  "ORIGINATOR_ID",
  "ORIGIN_ID",
  "ASSIGNED_BY_ID",
  "COMPANY_ID",
  "OPPORTUNITY",
  "DATE_CREATE",
  "CLOSEDATE",
  "COMMENTS",
  "UF_CRM_6627AEBD54B8D",
  "UF_CRM_6627AEBD85B4D",
  "UF_CRM_6A436D5A19612",
  "UF_CRM_REF_ENSTRU_CODE",
  "UF_CRM_PLAN_ID",
  "UF_CRM_PLAN_LINK",
  LINKED_PLANS_FIELD
] as const;

export interface PlanLotBitrixClient {
  call(method: string, body?: unknown): Promise<unknown>;
}

export interface PlanLotLockOptions {
  lockPath?: string;
  runId?: string;
  now?: Date;
  staleMinutes?: number;
}

export interface SafeMergeDealLinkOptions {
  targetField: typeof LINKED_LOTS_FIELD | typeof LINKED_PLANS_FIELD;
  isLot: boolean;
  linkedPlanIds?: readonly string[];
  planIdValue?: string | number | null;
  planLinkValue?: string | null;
  maxVerifyRetries?: number;
}

export interface SafeMergeDealLinkResult {
  action: "updated" | "skipped" | "verify_failed";
  dealId: string;
  addedIds: string[];
  finalIds: string[];
  wroteScalarPlanFields: boolean;
  retried: boolean;
  error?: string;
}

export interface OwsBatchOptions {
  token: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  chunkSize?: number;
  onWarn?: (message: string) => void;
}

export interface StatusDriftEntry {
  lotId: string;
  lotNumber: string;
  bitrixStatus: string;
  owsStatus: string;
}

export interface PlanLotSyncTotals {
  plansLoaded: number;
  plansCanonical: number;
  duplicateGroups: number;
  excludedLotDealsInPlans: number;
  lotsLoaded: number;
  lotsProcessed: number;
  tier1: number;
  tier2: number;
  tier3: number;
  tier4Advisory: number;
  tier4Written: number;
  unmatched: number;
  plansToUpdate: number;
  plansUpdated: number;
  lotsToUpdate: number;
  lotsUpdated: number;
  scalarPlanFieldsWritten: number;
  commentsPosted: number;
  commentsSkippedClosed: number;
  commentsSkippedDuplicate: number;
  statusDriftCount: number;
  verifyRetried: number;
  verifyFailed: number;
  errors: number;
}

export interface PlanLotSyncReport {
  mode: "dry-run" | "execute";
  generatedAt: string;
  filters: {
    onlyRecentDays: number | null;
    limit: number | null;
    offset: number;
    allowHeuristic: boolean;
    withComments: boolean;
  };
  totals: PlanLotSyncTotals;
  statusDrift: StatusDriftEntry[];
  advisoryTier4: Array<{ lotId: string; lotNumber: string; candidatePlanId: string }>;
  matches: PlanLotMatchResult[];
  errors: Array<{ scope: string; id: string; message: string }>;
}

export interface SyncPlanLotLinksOptions {
  execute?: boolean;
  withComments?: boolean;
  allowHeuristic?: boolean;
  limit?: number | null;
  offset?: number;
  onlyRecentDays?: number | null;
  token?: string | null;
  itemFamilies?: GzItemFamilies;
  fetchOwsLots?: (lotNumbers: string[]) => Promise<OwsLotPointLookup[]>;
  fetchOwsPlans?: (pointIds: string[]) => Promise<OwsPlanLookup[]>;
  /** Optional pre-loaded deals (skips cursor listing when provided, useful for tests). */
  planDeals?: readonly PlanLinkDeal[];
  lotDeals?: readonly Record<string, unknown>[];
  /** Restrict processing to these lot deal IDs (used by incremental push). */
  targetLotIds?: ReadonlySet<string>;
  /** When posting comments, restrict to newly created lot IDs if provided. */
  commentOnlyForLotIds?: ReadonlySet<string>;
  /** Check OWS status drift even for Tier-1 matched published lots. */
  checkStatusDriftForMatched?: boolean;
  /** Enforce single-writer env guard when true (used by automated hooks). */
  requireEnabledEnv?: boolean;
  explicitEnableFlag?: boolean;
  env?: NodeJS.ProcessEnv;
  now?: Date;
  onLog?: (message: string) => void;
}

interface RawLotWithMeta extends LotLinkDeal {
  DATE_CREATE?: string | null;
  CLOSEDATE?: string | null;
  STAGE_SEMANTIC_ID?: string | null;
  CLOSED?: string | null;
}

export function isPlanLotLinkEnabled(
  env: NodeJS.ProcessEnv = process.env,
  explicitFlag = false
): boolean {
  return Boolean(explicitFlag) || String(env[PLAN_LOT_LINK_ENABLED_ENV] ?? "").trim() === "1";
}

export async function withPlanLotLinkLock<T>(
  fn: () => Promise<T>,
  options: PlanLotLockOptions = {}
): Promise<T> {
  const lockPath = options.lockPath ?? PLAN_LOT_LOCK_PATH;
  const runId = options.runId ?? `plan-lot-${process.pid}-${Date.now()}`;
  const staleMinutes = options.staleMinutes ?? DEFAULT_PLAN_LOT_LOCK_STALE_MINUTES;
  acquireRunLock(lockPath, runId, options.now ?? new Date(), staleMinutes);
  try {
    return await fn();
  } finally {
    releaseRunLock(lockPath, runId);
  }
}

export function loadGzItemFamilies(configPath = DEFAULT_GZ_OUTCOMES_CONFIG_PATH): GzItemFamilies {
  const raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
    itemFamilies?: { groups?: unknown; wildcards?: unknown };
  };
  const families = raw.itemFamilies;
  if (!families || !Array.isArray(families.groups)) {
    throw new Error(`${configPath}: itemFamilies.groups is required`);
  }
  const toPrefixes = (list: unknown, label: string): string[] => {
    if (!Array.isArray(list) || !list.every((entry) => /^\d{6}/.test(String(entry)))) {
      throw new Error(`${configPath}: ${label} must contain ENSTRU prefixes of at least 6 digits`);
    }
    return list.map(String);
  };
  return {
    groups: families.groups.map((group, idx) => toPrefixes(group, `itemFamilies.groups[${idx}]`)),
    wildcards: toPrefixes(families.wildcards ?? [], "itemFamilies.wildcards")
  };
}

/** Cursor-paginated crm.deal.list helper (`>ID`, `order: { ID: "ASC" }`, `start: -1`). */
export async function listDealsCursor(
  client: PlanLotBitrixClient,
  filter: Record<string, unknown>,
  select: readonly string[],
  maxPages = 500
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let lastId = 0;

  for (let page = 0; page < maxPages; page++) {
    const result = await client.call("crm.deal.list", {
      filter: { ...filter, ">ID": lastId },
      order: { ID: "ASC" },
      select: [...select],
      start: -1
    });
    const batch = Array.isArray(result) ? result as Record<string, unknown>[] : [];
    if (batch.length === 0) break;
    rows.push(...batch);
    const nextLastId = Number(batch[batch.length - 1]?.ID ?? 0);
    if (!Number.isFinite(nextLastId) || nextLastId <= lastId) break;
    lastId = nextLastId;
    if (batch.length < BITRIX_CURSOR_PAGE_SIZE) break;
  }

  return rows;
}

function assertNoForbiddenDealFields(fields: Record<string, unknown>): void {
  const forbidden = new Set<string>(FORBIDDEN_DEAL_UPDATE_FIELDS.map((f) => f.toUpperCase()));
  for (const key of Object.keys(fields)) {
    if (forbidden.has(key.toUpperCase())) {
      throw new Error(`Refusing to pass forbidden field "${key}" in crm.deal.update`);
    }
  }
}

function cleanStr(value: unknown): string {
  return value === null || value === undefined || value === false ? "" : String(value).trim();
}

function extractLotNumberFromRaw(raw: Record<string, unknown>): string {
  const origin = cleanStr(raw.ORIGIN_ID);
  if (origin.startsWith("gz-lot:")) return origin.slice("gz-lot:".length).trim();
  const titleMatch = /\[GZ лот ([^\]]+)\]/.exec(cleanStr(raw.TITLE));
  return titleMatch ? titleMatch[1].trim() : "";
}

export function mapRawLotToLinkDeal(raw: Record<string, unknown>): RawLotWithMeta | null {
  const id = cleanStr(raw.ID);
  const lotNumber = extractLotNumberFromRaw(raw);
  if (!id || !lotNumber) return null;
  return {
    ID: id,
    lotNumber,
    COMPANY_ID: raw.COMPANY_ID as string | number | null | undefined,
    OPPORTUNITY: raw.OPPORTUNITY as string | number | null | undefined,
    enstruCode: cleanStr(raw.UF_CRM_6A436D5A19612 || raw.UF_CRM_REF_ENSTRU_CODE) || null,
    itemName: cleanStr(raw.UF_CRM_6627AEBD54B8D) || null,
    status: cleanStr(raw.UF_CRM_6627AEBD85B4D) || null,
    UF_CRM_PLAN_ID: raw.UF_CRM_PLAN_ID as string | number | null | undefined,
    UF_CRM_PLAN_LINK: cleanStr(raw.UF_CRM_PLAN_LINK) || null,
    UF_CRM_S2L_LINKED_PLANS: raw[LINKED_PLANS_FIELD],
    DATE_CREATE: cleanStr(raw.DATE_CREATE) || null,
    CLOSEDATE: cleanStr(raw.CLOSEDATE) || null,
    STAGE_SEMANTIC_ID: cleanStr(raw.STAGE_SEMANTIC_ID) || null,
    CLOSED: cleanStr(raw.CLOSED) || null
  };
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/**
 * Batch fetches OWS Lots via GraphQL aliases (`l0`, `l1`, ...) with variables.
 * OWS v3 `LotsFiltersInput.lotNumber` accepts a scalar `String`, not `[String]`.
 */
export async function fetchOwsLotsBatch(
  lotNumbers: readonly string[],
  options: OwsBatchOptions
): Promise<OwsLotPointLookup[]> {
  const unique = [...new Set(lotNumbers.map(cleanStr).filter(Boolean))];
  if (unique.length === 0 || !options.token) return [];
  const chunkSize = Math.max(1, Math.min(OWS_BATCH_CHUNK_SIZE, options.chunkSize ?? OWS_BATCH_CHUNK_SIZE));
  const results: OwsLotPointLookup[] = [];

  for (const chunk of chunkArray(unique, chunkSize)) {
    const varDefs = chunk.map((_, idx) => `$l${idx}: String`).join(", ");
    const selections = chunk
      .map((_, idx) => `l${idx}: Lots(filter: { lotNumber: $l${idx} }, limit: 1) { lotNumber pointList RefLotsStatus { nameRu } }`)
      .join("\n");
    const variables = Object.fromEntries(chunk.map((lotNo, idx) => [`l${idx}`, lotNo]));
    try {
      const payload = await postOwsAliasQuery(`query(${varDefs}) {\n${selections}\n}`, variables, options);
      for (let idx = 0; idx < chunk.length; idx++) {
        const list = payload[`l${idx}`];
        const first = Array.isArray(list) ? list[0] as Record<string, unknown> | undefined : undefined;
        if (!first) continue;
        const pointList = Array.isArray(first.pointList) ? first.pointList as Array<string | number> : [];
        const statusObj = first.RefLotsStatus as { nameRu?: string | null } | null | undefined;
        results.push({
          lotNumber: cleanStr(first.lotNumber) || chunk[idx],
          pointList,
          status: cleanStr(statusObj?.nameRu) || null
        });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      options.onWarn?.(`[ows-lots] chunk of ${chunk.length} failed (continuing): ${msg}`);
    }
  }
  return results;
}

const OWS_PLANS_BY_IDS_QUERY = `query($ids: [Int], $limit: Int) {
  Plans(filter: { id: $ids }, limit: $limit) {
    id
    rootrecordId
    refEnstruCode
    nameRu
    amount
  }
}`;

export async function fetchOwsPlansBatch(
  pointIds: readonly string[],
  options: OwsBatchOptions
): Promise<OwsPlanLookup[]> {
  const uniqueIds = [...new Set(pointIds.map((v) => Number(cleanStr(v))).filter((n) => Number.isInteger(n) && n > 0))];
  if (uniqueIds.length === 0 || !options.token) return [];
  const chunkSize = Math.max(1, Math.min(OWS_BATCH_CHUNK_SIZE, options.chunkSize ?? OWS_BATCH_CHUNK_SIZE));
  const results: OwsPlanLookup[] = [];

  for (const chunk of chunkArray(uniqueIds, chunkSize)) {
    try {
      const page = await goszakupGraphqlPage<Record<string, unknown>>(
        OWS_PLANS_BY_IDS_QUERY,
        { ids: chunk, limit: Math.max(OWS_BATCH_CHUNK_SIZE, chunk.length) },
        "Plans",
        {
          token: options.token,
          fetchFn: options.fetchFn,
          timeoutMs: options.timeoutMs,
          maxRetries: options.maxRetries,
          retryDelayMs: options.retryDelayMs
        }
      );
      for (const row of page.items) {
        if (row.id === null || row.id === undefined) continue;
        const rawCode = Array.isArray(row.refEnstruCode) ? row.refEnstruCode[0] : row.refEnstruCode;
        results.push({
          id: row.id as string | number,
          rootrecordId: (row.rootrecordId as string | number | null | undefined) ?? null,
          refEnstruCode: cleanStr(rawCode) || null,
          nameRu: cleanStr(row.nameRu) || null,
          amount: (row.amount as number | string | null | undefined) ?? null
        });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      options.onWarn?.(`[ows-plans] chunk of ${chunk.length} failed (continuing): ${msg}`);
    }
  }
  return results;
}

async function postOwsAliasQuery(
  query: string,
  variables: Record<string, unknown>,
  options: OwsBatchOptions
): Promise<Record<string, unknown>> {
  const fetchFn = options.fetchFn ?? fetch;
  const maxRetries = options.maxRetries ?? 3;
  const retryDelayMs = options.retryDelayMs ?? 1000;
  const timeoutMs = options.timeoutMs ?? 60_000;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
    try {
      const response = await fetchFn("https://ows.goszakup.gov.kz/v3/graphql", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${options.token}`
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (response.status === 401 || response.status === 403) {
        throw new Error(`OWS GraphQL auth failed: HTTP ${response.status}`);
      }
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`OWS GraphQL: HTTP ${response.status}`);
        continue;
      }
      if (!response.ok) throw new Error(`OWS GraphQL: HTTP ${response.status}`);
      const json = await response.json() as { data?: Record<string, unknown> | null; errors?: Array<{ message?: string }> };
      if (json.data && typeof json.data === "object") {
        if (json.errors?.length) {
          options.onWarn?.(`[ows-lots] partial GraphQL errors: ${json.errors.map((e) => e.message ?? "?").join("; ").slice(0, 200)}`);
        }
        return json.data;
      }
      throw new Error(`OWS GraphQL: ${json.errors?.map((e) => e.message ?? "?").join("; ") || "empty data"}`);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      if (err.message.includes("auth failed")) throw err;
      lastError = err;
    }
  }
  throw lastError ?? new Error("OWS GraphQL request failed");
}

async function getDealRecord(client: PlanLotBitrixClient, dealId: string): Promise<Record<string, unknown>> {
  const result = await client.call("crm.deal.get", { id: dealId });
  if (!result || typeof result !== "object") {
    throw new Error(`crm.deal.get returned empty response for deal #${dealId}`);
  }
  return result as Record<string, unknown>;
}

/** Read-Before-Write + immutable plain-ID union merge + Verify-After-Write with 1 concurrent retry. */
export async function safeMergeAndVerifyDealLink(
  client: PlanLotBitrixClient,
  dealId: string,
  addedIds: readonly string[],
  options: SafeMergeDealLinkOptions
): Promise<SafeMergeDealLinkResult> {
  const maxRetries = options.maxVerifyRetries ?? 1;
  let current = await getDealRecord(client, dealId);
  let update = buildSafeDealLinkUpdate(current[options.targetField], addedIds, {
    targetField: options.targetField,
    mode: "plain",
    isLot: options.isLot,
    linkedPlanIds: options.linkedPlanIds,
    existingPlanId: current.UF_CRM_PLAN_ID as string | null | undefined,
    existingPlanLink: current.UF_CRM_PLAN_LINK as string | null | undefined,
    planIdValue: options.planIdValue,
    planLinkValue: options.planLinkValue
  });

  if (!update) {
    return {
      action: "skipped",
      dealId,
      addedIds: [],
      finalIds: parseCrmDealRef(current[options.targetField]),
      wroteScalarPlanFields: false,
      retried: false
    };
  }

  let expectedIds = [...update.nextIds];
  const initialAdded = [...update.addedIds];
  let wroteScalar = update.wroteScalarPlanFields;
  let retried = false;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    assertNoForbiddenDealFields(update.fields);
    await client.call("crm.deal.update", {
      id: dealId,
      fields: update.fields,
      params: { REGISTER_SONET_EVENT: "N" }
    });

    const after = await getDealRecord(client, dealId);
    const afterIds = parseCrmDealRef(after[options.targetField]);
    const afterSet = new Set(afterIds);
    const missing = expectedIds.filter((id) => !afterSet.has(id));
    if (missing.length === 0) {
      return {
        action: "updated",
        dealId,
        addedIds: initialAdded,
        finalIds: afterIds,
        wroteScalarPlanFields: wroteScalar,
        retried
      };
    }

    if (attempt >= maxRetries) {
      return {
        action: "verify_failed",
        dealId,
        addedIds: initialAdded,
        finalIds: afterIds,
        wroteScalarPlanFields: wroteScalar,
        retried,
        error: `missing IDs after verify: ${missing.join(",")}`
      };
    }

    // Another concurrent writer altered the field during our write window: re-merge once.
    retried = true;
    current = after;
    const retryUpdate = buildSafeDealLinkUpdate(current[options.targetField], expectedIds, {
      targetField: options.targetField,
      mode: "plain",
      isLot: options.isLot,
      linkedPlanIds: options.linkedPlanIds,
      existingPlanId: current.UF_CRM_PLAN_ID as string | null | undefined,
      existingPlanLink: current.UF_CRM_PLAN_LINK as string | null | undefined,
      planIdValue: options.planIdValue,
      planLinkValue: options.planLinkValue
    });
    if (!retryUpdate) break;
    update = retryUpdate;
    expectedIds = [...retryUpdate.nextIds];
    wroteScalar = wroteScalar || retryUpdate.wroteScalarPlanFields;
  }

  return {
    action: "verify_failed",
    dealId,
    addedIds: initialAdded,
    finalIds: parseCrmDealRef(current[options.targetField]),
    wroteScalarPlanFields: wroteScalar,
    retried,
    error: "retry merge produced empty payload"
  };
}

export async function listDealTimelineComments(
  client: PlanLotBitrixClient,
  dealId: string
): Promise<Array<{ ID?: string; COMMENT?: string | null }>> {
  const all: Array<{ ID?: string; COMMENT?: string | null }> = [];
  for (let page = 0; page < TIMELINE_MAX_PAGES; page++) {
    const result = await client.call("crm.timeline.comment.list", {
      filter: { ENTITY_ID: Number(dealId), ENTITY_TYPE: "deal" },
      select: ["ID", "COMMENT"],
      order: { ID: "DESC" },
      start: page * TIMELINE_PAGE_SIZE
    });
    const batch = Array.isArray(result) ? result as Array<{ ID?: string; COMMENT?: string | null }> : [];
    all.push(...batch);
    if (batch.length < TIMELINE_PAGE_SIZE) break;
  }
  return all;
}

export async function postPlanLotCommentIfMissing(
  client: PlanLotBitrixClient,
  planDeal: { ID: string | number; CLOSED?: string | null; STAGE_SEMANTIC_ID?: string | null },
  lotInfo: { lotNumber: string; status: string; endAt?: string | null; lotDealId: string },
  cachedComments?: Array<{ ID?: string; COMMENT?: string | null }>
): Promise<"posted" | "skipped_closed" | "skipped_duplicate"> {
  const closed = cleanStr(planDeal.CLOSED) === "Y"
    || planDeal.STAGE_SEMANTIC_ID === "S"
    || planDeal.STAGE_SEMANTIC_ID === "F";
  if (closed) return "skipped_closed";

  const dealId = cleanStr(planDeal.ID);
  const comments = cachedComments ?? await listDealTimelineComments(client, dealId);
  if (hasExistingLotComment(comments, lotInfo.lotNumber)) return "skipped_duplicate";

  const text = buildPlanLotTimelineComment(lotInfo);
  await client.call("crm.timeline.comment.add", {
    fields: { ENTITY_ID: Number(dealId), ENTITY_TYPE: "deal", COMMENT: text }
  });
  comments.push({ COMMENT: text });
  return "posted";
}

function resolveCanonicalPlanScalarFields(
  plan: (PlanLinkDeal & { UF_CRM_1782386080157_IU_XLS?: string | null }) | undefined
): {
  planIdValue: string | null;
  planLinkValue: string | null;
} {
  if (!plan) return { planIdValue: null, planLinkValue: null };
  const planIdValue = cleanStr(plan.UF_CRM_PLAN_ID || plan.UF_CRM_1782386293000_IU_XLS) || null;
  const planLinkValue = cleanStr(
    plan.UF_CRM_PLAN_LINK || plan.UF_CRM_1782386571874_IU_XLS || plan.UF_CRM_1782386080157_IU_XLS
  ) || null;
  return { planIdValue, planLinkValue };
}

function filterTargetLots(
  allLots: readonly RawLotWithMeta[],
  options: SyncPlanLotLinksOptions
): RawLotWithMeta[] {
  const nowMs = (options.now ?? new Date()).getTime();
  const cutoffMs = options.onlyRecentDays && options.onlyRecentDays > 0
    ? nowMs - options.onlyRecentDays * 86_400_000
    : null;
  let filtered = [...allLots].sort((a, b) => Number(a.ID) - Number(b.ID));
  if (options.targetLotIds) {
    filtered = filtered.filter((lot) => options.targetLotIds!.has(cleanStr(lot.ID)));
  }
  if (cutoffMs !== null) {
    filtered = filtered.filter((lot) => {
      const createdMs = lot.DATE_CREATE ? Date.parse(lot.DATE_CREATE) : NaN;
      return Number.isFinite(createdMs) && createdMs >= cutoffMs;
    });
  }
  const offset = Math.max(0, options.offset ?? 0);
  if (offset > 0) filtered = filtered.slice(offset);
  if (options.limit && options.limit > 0) filtered = filtered.slice(0, options.limit);
  return filtered;
}

function countMatchTiers(matches: readonly PlanLotMatchResult[], totals: PlanLotSyncTotals): void {
  for (const m of matches) {
    if (m.tier === 1) totals.tier1 += 1;
    else if (m.tier === 2) totals.tier2 += 1;
    else if (m.tier === 3) totals.tier3 += 1;
    else if (m.tier === 4 && m.shouldWriteCrm) totals.tier4Written += 1;
    else if (m.tier === 4) totals.tier4Advisory += 1;
    else totals.unmatched += 1;
  }
}

export async function syncPlanLotLinks(
  client: PlanLotBitrixClient,
  options: SyncPlanLotLinksOptions = {}
): Promise<PlanLotSyncReport> {
  const execute = Boolean(options.execute);
  const withComments = Boolean(options.withComments);
  const allowHeuristic = Boolean(options.allowHeuristic);
  const log = options.onLog ?? (() => {});

  const emptyReport = (): PlanLotSyncReport => ({
    mode: execute ? "execute" : "dry-run",
    generatedAt: (options.now ?? new Date()).toISOString(),
    filters: {
      onlyRecentDays: options.onlyRecentDays ?? null,
      limit: options.limit ?? null,
      offset: options.offset ?? 0,
      allowHeuristic,
      withComments
    },
    totals: {
      plansLoaded: 0,
      plansCanonical: 0,
      duplicateGroups: 0,
      excludedLotDealsInPlans: 0,
      lotsLoaded: 0,
      lotsProcessed: 0,
      tier1: 0,
      tier2: 0,
      tier3: 0,
      tier4Advisory: 0,
      tier4Written: 0,
      unmatched: 0,
      plansToUpdate: 0,
      plansUpdated: 0,
      lotsToUpdate: 0,
      lotsUpdated: 0,
      scalarPlanFieldsWritten: 0,
      commentsPosted: 0,
      commentsSkippedClosed: 0,
      commentsSkippedDuplicate: 0,
      statusDriftCount: 0,
      verifyRetried: 0,
      verifyFailed: 0,
      errors: 0
    },
    statusDrift: [],
    advisoryTier4: [],
    matches: [],
    errors: []
  });

  const report = emptyReport();
  if (options.requireEnabledEnv && !isPlanLotLinkEnabled(options.env, options.explicitEnableFlag)) {
    log(`[plan-lot] skipped: ${PLAN_LOT_LINK_ENABLED_ENV} !== "1"`);
    return report;
  }

  const rawPlans = options.planDeals
    ? [...options.planDeals]
    : await listDealsCursor(client, { ORIGINATOR_ID: PLAN_ORIGINATOR_ID }, PLAN_LINK_DEAL_SELECT) as unknown as PlanLinkDeal[];
  const rawLots = options.lotDeals
    ? [...options.lotDeals]
    : await listDealsCursor(client, { ORIGINATOR_ID: LINK_LOT_ORIGINATOR_ID }, LOT_LINK_DEAL_SELECT);

  const planIndex = buildPlanIndex(rawPlans);
  const allLots = rawLots.map(mapRawLotToLinkDeal).filter((l): l is RawLotWithMeta => l !== null);
  const targetLots = filterTargetLots(allLots, options);
  const lotById = new Map(targetLots.map((l) => [cleanStr(l.ID), l]));

  report.totals.plansLoaded = rawPlans.length;
  report.totals.plansCanonical = planIndex.canonicalIds.size;
  report.totals.duplicateGroups = Object.keys(planIndex.duplicateGroups).length;
  report.totals.excludedLotDealsInPlans = planIndex.excludedLotIds.length;
  report.totals.lotsLoaded = allLots.length;
  report.totals.lotsProcessed = targetLots.length;

  const token = cleanStr(options.token);
  const owsLotFetcher = options.fetchOwsLots ?? (token
    ? (lotNumbers: string[]) => fetchOwsLotsBatch(lotNumbers, { token, onWarn: log })
    : undefined);
  const owsPlanFetcher = options.fetchOwsPlans ?? (token
    ? (pointIds: string[]) => fetchOwsPlansBatch(pointIds, { token, onWarn: log })
    : undefined);

  const matches = await resolvePlanLotMatches(targetLots, planIndex, {
    fetchOwsLots: owsLotFetcher,
    fetchOwsPlans: owsPlanFetcher,
    itemFamilies: options.itemFamilies,
    allowHeuristic
  });
  report.matches = matches;
  countMatchTiers(matches, report.totals);

  for (const m of matches) {
    if (m.tier === 4 && m.advisoryOnly && m.planIds[0]) {
      report.advisoryTier4.push({ lotId: m.lotId, lotNumber: m.lotNumber, candidatePlanId: m.planIds[0] });
    }
  }

  // Optional drift check for Tier-1 matched published lots
  const owsStatusByLotNumber = new Map<string, string>();
  for (const m of matches) {
    if (m.owsStatus) owsStatusByLotNumber.set(m.lotNumber, m.owsStatus);
  }
  if (options.checkStatusDriftForMatched && owsLotFetcher) {
    const needStatus = targetLots
      .filter((l) => /^опубликован/i.test(cleanStr(l.status)) && !owsStatusByLotNumber.has(l.lotNumber))
      .map((l) => l.lotNumber);
    if (needStatus.length > 0) {
      const extra = await owsLotFetcher(needStatus);
      for (const row of extra) {
        if (row.status) owsStatusByLotNumber.set(row.lotNumber, row.status);
      }
    }
  }
  for (const lot of targetLots) {
    const bitrixStatus = cleanStr(lot.status);
    const owsStatus = owsStatusByLotNumber.get(lot.lotNumber) ?? "";
    if (/^опубликован/i.test(bitrixStatus) && isTerminalLotStatus(owsStatus)) {
      report.statusDrift.push({ lotId: cleanStr(lot.ID), lotNumber: lot.lotNumber, bitrixStatus, owsStatus });
    }
  }
  report.totals.statusDriftCount = report.statusDrift.length;

  // Build desired planId -> lotIds edges for CRM writes
  const planAdditions = new Map<string, Set<string>>();
  for (const m of matches) {
    if (!m.shouldWriteCrm || m.planIds.length === 0) continue;
    for (const planId of m.planIds) {
      const set = planAdditions.get(planId) ?? new Set<string>();
      set.add(m.lotId);
      planAdditions.set(planId, set);
    }
  }

  // Write/count Lot updates
  for (const m of matches) {
    if (!m.shouldWriteCrm || m.planIds.length === 0) continue;
    const lot = lotById.get(m.lotId);
    if (!lot) continue;
    const scalarPlan = m.planIds.length === 1
      ? resolveCanonicalPlanScalarFields(planIndex.byId.get(m.planIds[0]))
      : { planIdValue: null, planLinkValue: null };

    const planned = buildSafeDealLinkUpdate(lot.UF_CRM_S2L_LINKED_PLANS, m.planIds, {
      targetField: LINKED_PLANS_FIELD,
      mode: "plain",
      isLot: true,
      linkedPlanIds: m.planIds,
      existingPlanId: lot.UF_CRM_PLAN_ID,
      existingPlanLink: lot.UF_CRM_PLAN_LINK,
      planIdValue: scalarPlan.planIdValue,
      planLinkValue: scalarPlan.planLinkValue
    });
    if (!planned) continue;
    report.totals.lotsToUpdate += 1;
    if (!execute) continue;

    try {
      const res = await safeMergeAndVerifyDealLink(client, m.lotId, m.planIds, {
        targetField: LINKED_PLANS_FIELD,
        isLot: true,
        linkedPlanIds: m.planIds,
        planIdValue: scalarPlan.planIdValue,
        planLinkValue: scalarPlan.planLinkValue
      });
      if (res.retried) report.totals.verifyRetried += 1;
      if (res.action === "updated") {
        report.totals.lotsUpdated += 1;
        if (res.wroteScalarPlanFields) report.totals.scalarPlanFieldsWritten += 1;
      } else if (res.action === "verify_failed") {
        report.totals.verifyFailed += 1;
        report.errors.push({ scope: "lot-verify", id: m.lotId, message: res.error ?? "verify failed" });
      }
    } catch (error) {
      report.errors.push({ scope: "lot-update", id: m.lotId, message: error instanceof Error ? error.message : String(error) });
    }
  }

  // Write/count Plan updates + optional comments
  for (const [planId, lotIdsSet] of planAdditions) {
    const plan = planIndex.byId.get(planId);
    if (!plan) continue;
    const lotIds = [...lotIdsSet];
    const planned = buildSafeDealLinkUpdate(plan.UF_CRM_S2L_LINKED_LOTS, lotIds, {
      targetField: LINKED_LOTS_FIELD,
      mode: "plain",
      isLot: false
    });
    if (!planned) continue;
    report.totals.plansToUpdate += 1;
    if (!execute) continue;

    let addedIds: string[] = [];
    try {
      const res = await safeMergeAndVerifyDealLink(client, planId, lotIds, {
        targetField: LINKED_LOTS_FIELD,
        isLot: false
      });
      if (res.retried) report.totals.verifyRetried += 1;
      if (res.action === "updated") {
        report.totals.plansUpdated += 1;
        addedIds = res.addedIds;
      } else if (res.action === "verify_failed") {
        report.totals.verifyFailed += 1;
        report.errors.push({ scope: "plan-verify", id: planId, message: res.error ?? "verify failed" });
      }
    } catch (error) {
      report.errors.push({ scope: "plan-update", id: planId, message: error instanceof Error ? error.message : String(error) });
      continue;
    }

    if (!withComments || addedIds.length === 0) continue;
    const eligibleLotIds = options.commentOnlyForLotIds
      ? addedIds.filter((id) => options.commentOnlyForLotIds!.has(id))
      : addedIds;
    if (eligibleLotIds.length === 0) continue;

    const cachedComments = cleanStr(plan.CLOSED) !== "Y"
      ? await listDealTimelineComments(client, planId).catch(() => undefined)
      : undefined;
    for (const lotId of eligibleLotIds) {
      const lot = lotById.get(lotId);
      if (!lot) continue;
      try {
        const outcome = await postPlanLotCommentIfMissing(
          client,
          plan,
          {
            lotNumber: lot.lotNumber,
            status: owsStatusByLotNumber.get(lot.lotNumber) || cleanStr(lot.status) || "статус не указан",
            endAt: lot.CLOSEDATE || null,
            lotDealId: lotId
          },
          cachedComments
        );
        if (outcome === "posted") report.totals.commentsPosted += 1;
        else if (outcome === "skipped_closed") report.totals.commentsSkippedClosed += 1;
        else report.totals.commentsSkippedDuplicate += 1;
      } catch (error) {
        report.errors.push({ scope: "comment", id: `${planId}:${lotId}`, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  report.totals.errors = report.errors.length;
  return report;
}
