// Pure plan↔lot linking engine for Bitrix24 (scrape2lead-gz-plans ↔ scrape2lead-gz-lots)
// and in-memory join helper for Sales Pult. No network or Bitrix side effects live here.

import {
  buildGzDealPlanRef,
  dealPlanAmount,
  isSameGzItem,
  parseTenge,
  type GzItemFamilies,
  type GzOutcomeDealFields
} from "./gzDealOutcome.js";
import { toCurrentPortalUrl } from "../kz/goszakupOrigin.js";
import type { PlanLotSummary } from "./salesPult/plans/types.js";
import type { RadarPlanOrigin } from "./salesPult/radar/types.js";

export const LINKED_LOTS_FIELD = "UF_CRM_S2L_LINKED_LOTS";
export const LINKED_PLANS_FIELD = "UF_CRM_S2L_LINKED_PLANS";
export const PLAN_LOT_COMMENT_PREFIX = "[Scrape2Lead · связь план↔лот]";
export const PLAN_ORIGINATOR_ID = "scrape2lead-gz-plans";
export const LOT_ORIGINATOR_ID = "scrape2lead-gz-lots";

export const FORBIDDEN_DEAL_UPDATE_FIELDS = [
  "STAGE_ID",
  "CATEGORY_ID",
  "CLOSED",
  "ASSIGNED_BY_ID"
] as const;

const TERMINAL_LOT_STATUSES = [
  "закупка состоялась",
  "закупка не состоялась",
  "отменен",
  "отказ от закупки",
  "договор заключен",
  "договор действует",
  "завершено",
  "завершен"
] as const;

export type CrmDealRefMode = "plain" | "prefixed";
export type MatchTier = 1 | 2 | 3 | 4;
export type MatchConfidence = "high" | "medium";

export interface PlanPriorityCandidate {
  id: string;
  outcomeCategory?: string | null;
  isWon?: boolean;
  isOpen: boolean;
  truCode?: string | null;
}

export interface PrimaryLotCandidate {
  id: string;
  lotNumber: string;
  isOpen?: boolean;
  closed?: string | null;
  stageSemanticId?: string | null;
  status?: string | null;
  endAt?: string | null;
  dateCreate?: string | null;
}

export interface PlanLinkDeal extends GzOutcomeDealFields {
  ID: string | number;
  CATEGORY_ID?: string | number | null;
  STAGE_ID?: string | null;
  STAGE_SEMANTIC_ID?: string | null;
  CLOSED?: string | null;
  ORIGINATOR_ID?: string | null;
  ASSIGNED_BY_ID?: string | number | null;
  COMPANY_ID?: string | number | null;
  UF_CRM_S2L_GZ_OUTCOME?: string | null;
  UF_CRM_S2L_GZ_TRU?: string | null;
  UF_CRM_ENSTRU_NAME?: string | null;
  UF_CRM_S2L_LINKED_LOTS?: unknown;
}

export interface LotLinkDeal {
  ID: string | number;
  lotNumber: string;
  COMPANY_ID?: string | number | null;
  OPPORTUNITY?: string | number | null;
  amount?: string | number | null;
  enstruCode?: string | null;
  itemName?: string | null;
  status?: string | null;
  UF_CRM_PLAN_ID?: string | number | null;
  UF_CRM_PLAN_LINK?: string | null;
  UF_CRM_S2L_LINKED_PLANS?: unknown;
}

export interface PlanDuplicateGroup {
  rootRecordId: string;
  canonicalId: string;
  duplicateIds: string[];
}

export interface PlanLinkIndex {
  byId: Map<string, PlanLinkDeal>;
  byRootRecordId: Map<string, string>;
  byPointId: Map<string, string>;
  canonicalIds: Set<string>;
  duplicateGroups: Record<string, PlanDuplicateGroup>;
  duplicateIdToCanonical: Map<string, string>;
  excludedLotIds: string[];
}

export interface OwsLotPointLookup {
  lotNumber: string;
  pointList: Array<string | number>;
  status?: string | null;
}

export interface OwsPlanLookup {
  id: string | number;
  rootrecordId: string | number | null;
  refEnstruCode?: string | null;
  nameRu?: string | null;
  amount?: number | string | null;
}

export interface ResolvePlanLotMatchesOptions {
  fetchOwsLots?: (lotNumbers: string[]) => Promise<OwsLotPointLookup[]>;
  fetchOwsPlans?: (pointIds: string[]) => Promise<OwsPlanLookup[]>;
  itemFamilies?: GzItemFamilies;
  allowHeuristic?: boolean;
}

export interface PlanLotMatchResult {
  lotId: string;
  lotNumber: string;
  isConsolidated: boolean;
  planIds: string[];
  tier: MatchTier | null;
  confidence: MatchConfidence | null;
  matchedBy: string[];
  advisoryOnly: boolean;
  shouldWriteCrm: boolean;
  owsStatus?: string | null;
}

export interface SafeDealLinkUpdateOptions {
  targetField?: typeof LINKED_LOTS_FIELD | typeof LINKED_PLANS_FIELD;
  mode?: CrmDealRefMode;
  isLot?: boolean;
  linkedPlanIds?: readonly string[];
  existingPlanId?: string | number | null;
  existingPlanLink?: string | null;
  planIdValue?: string | number | null;
  planLinkValue?: string | null;
}

export interface SafeDealLinkUpdate {
  fields: Record<string, string | string[]>;
  nextIds: string[];
  addedIds: string[];
  wroteScalarPlanFields: boolean;
}

export interface PultLinkPlanInput {
  id: string;
  dealUrl: string;
  planNumber: string;
  planUrl?: string;
  pointId?: string | null;
  managerId: string;
  managerName: string;
  sum: number;
  itemName?: string;
  linkedLotIds?: readonly string[];
  UF_CRM_S2L_LINKED_LOTS?: unknown;
}

export interface PultLinkLotInput extends PrimaryLotCandidate {
  dealUrl?: string;
  lotUrl?: string;
  sum?: number;
  managerId?: string;
  managerName?: string;
  stageId?: string;
  inRadar?: boolean;
  linkedPlanIds?: readonly string[];
  UF_CRM_PLAN_ID?: string | number | null;
  UF_CRM_S2L_LINKED_PLANS?: unknown;
}

export interface PultPlanLotLinks {
  lotIndex: Record<string, PlanLotSummary>;
  planLotRefsById: Map<string, string[]>;
  lotLinkedPlansById: Map<string, RadarPlanOrigin[]>;
  lotLinkedPlansByNumber: Map<string, RadarPlanOrigin[]>;
  stats: {
    explicitLinks: number;
    prefixLinks: number;
    linkedPlans: number;
    linkedLots: number;
  };
}

function cleanText(value: unknown): string {
  if (Array.isArray(value)) return cleanText(value[0]);
  if (value === null || value === undefined || value === false) return "";
  return String(value).trim();
}

function normalizePositiveNumericId(value: unknown): string | null {
  const s = cleanText(value);
  if (!/^\d+$/.test(s)) return null;
  return Number(s) > 0 ? s : null;
}

function compareNumericIdAsc(a: string, b: string): number {
  const diff = Number(a) - Number(b);
  return Number.isFinite(diff) && diff !== 0 ? diff : a.localeCompare(b, "en", { numeric: true });
}

function sortUniqueIds(ids: Iterable<string>): string[] {
  return [...new Set(ids)].sort(compareNumericIdAsc);
}

function safeHttpsUrl(value: string | null | undefined): string {
  const raw = toCurrentPortalUrl(cleanText(value));
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.href : "";
  } catch {
    return "";
  }
}

function parseTimestampMs(value: string | null | undefined): number | null {
  const raw = cleanText(value);
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/.test(raw)) {
    const parsed = Date.parse(`${raw.replace(" ", "T")}+05:00`);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Parses Bitrix `crm` deal references (`"60511"`, `"D_60511"`, numbers, arrays) into unique numeric string IDs. */
export function parseCrmDealRef(raw: unknown): string[] {
  const items = Array.isArray(raw) ? raw : raw === null || raw === undefined || raw === false ? [] : [raw];
  const ids = new Set<string>();
  for (const item of items) {
    const s = cleanText(item);
    const match = /^(?:D_)?(\d+)$/i.exec(s);
    if (match && Number(match[1]) > 0) ids.add(match[1]);
  }
  return [...ids];
}

/** Formats unique deal IDs sorted numerically ascending as plain `"60511"` or prefixed `"D_60511"`. */
export function formatCrmDealRefs(ids: readonly string[], mode: CrmDealRefMode = "plain"): string[] {
  const unique = sortUniqueIds(parseCrmDealRef(ids));
  return mode === "prefixed" ? unique.map((id) => `D_${id}`) : unique;
}

/** Positive return value means `a` has higher canonical priority than `b` (`won > open > hasTru > higher ID`). */
export function comparePlanPriority(a: PlanPriorityCandidate, b: PlanPriorityCandidate): number {
  const aWon = Number(a.isWon ?? a.outcomeCategory === "won");
  const bWon = Number(b.isWon ?? b.outcomeCategory === "won");
  const aOpen = Number(a.isOpen);
  const bOpen = Number(b.isOpen);
  const aTru = Number(Boolean(cleanText(a.truCode)));
  const bTru = Number(Boolean(cleanText(b.truCode)));
  return (aWon - bWon)
    || (aOpen - bOpen)
    || (aTru - bTru)
    || compareNumericIdAsc(String(a.id), String(b.id));
}

export function isConsolidatedLotNumber(lotNumber: string): boolean {
  return /-ол(?:-|\d|$)/i.test(cleanText(lotNumber));
}

export function extractLotPlanPrefix(lotNumber: string): string | null {
  const normalized = cleanText(lotNumber);
  if (!normalized || isConsolidatedLotNumber(normalized)) return null;
  const match = /^(\d+)-/.exec(normalized);
  return match ? match[1] : null;
}

export function parseLotAttemptNumber(lotNumber: string): number {
  const normalized = cleanText(lotNumber);
  const dashIdx = normalized.lastIndexOf("-");
  if (dashIdx < 0) return 0;
  const match = /(\d+)$/.exec(normalized.slice(dashIdx + 1));
  return match ? Number(match[1]) : 0;
}

export function isTerminalLotStatus(status: string | null | undefined): boolean {
  const normalized = cleanText(status).toLowerCase().replace(/ё/g, "е");
  if (!normalized) return false;
  return TERMINAL_LOT_STATUSES.some((terminal) => normalized.includes(terminal));
}

export function isLotTrulyActive(
  lot: {
    isOpen?: boolean;
    closed?: string | null;
    stageSemanticId?: string | null;
    status?: string | null;
    endAt?: string | null;
  },
  asOfMs: number
): boolean {
  const hasStateFlag = lot.stageSemanticId != null || lot.isOpen != null || lot.closed != null;
  if (!hasStateFlag) return false;
  if (lot.isOpen === false || lot.closed === "Y") return false;
  if (lot.stageSemanticId === "S" || lot.stageSemanticId === "F") return false;
  if (isTerminalLotStatus(lot.status)) return false;
  const endMs = parseTimestampMs(lot.endAt);
  return endMs !== null && endMs > asOfMs;
}

export function selectPrimaryLot<T extends PrimaryLotCandidate>(
  lots: readonly T[],
  asOfMs: number
): T | null {
  if (lots.length === 0) return null;
  const compare = (a: T, b: T): number => {
    const activeDiff = Number(isLotTrulyActive(b, asOfMs)) - Number(isLotTrulyActive(a, asOfMs));
    if (activeDiff !== 0) return activeDiff;
    const aTime = parseTimestampMs(a.endAt) ?? parseTimestampMs(a.dateCreate) ?? -Infinity;
    const bTime = parseTimestampMs(b.endAt) ?? parseTimestampMs(b.dateCreate) ?? -Infinity;
    if (bTime !== aTime) return bTime - aTime;
    const attemptDiff = parseLotAttemptNumber(b.lotNumber) - parseLotAttemptNumber(a.lotNumber);
    if (attemptDiff !== 0) return attemptDiff;
    return compareNumericIdAsc(String(b.id), String(a.id));
  };
  return [...lots].sort(compare)[0];
}

function isExcludedLotDeal(deal: PlanLinkDeal): boolean {
  const originator = cleanText(deal.ORIGINATOR_ID);
  const origin = cleanText(deal.ORIGIN_ID);
  return originator === LOT_ORIGINATOR_ID || origin.startsWith("gz-lot:");
}

function toPlanPriorityCandidate(deal: PlanLinkDeal): PlanPriorityCandidate {
  const semantic = cleanText(deal.STAGE_SEMANTIC_ID);
  const outcome = cleanText(deal.UF_CRM_S2L_GZ_OUTCOME);
  const isWon = semantic === "S" || /^(won|partner):/.test(outcome);
  const isOpen = semantic !== "S" && semantic !== "F" && cleanText(deal.CLOSED) !== "Y";
  const truCode = cleanText(deal.UF_CRM_6A436D5A19612 || deal.UF_CRM_REF_ENSTRU_CODE || deal.UF_CRM_S2L_GZ_TRU);
  return { id: String(deal.ID), isWon, isOpen, truCode };
}

function extractRootRecordIds(deal: PlanLinkDeal): string[] {
  const ids = [
    normalizePositiveNumericId(deal.UF_CRM_PLAN_ID),
    normalizePositiveNumericId(deal.UF_CRM_1782386293000_IU_XLS),
    normalizePositiveNumericId(/\[GZ (\d+)\]/.exec(cleanText(deal.TITLE))?.[1])
  ].filter((id): id is string => id !== null);
  return [...new Set(ids)];
}

function extractPointIds(deal: PlanLinkDeal): string[] {
  const origin = cleanText(deal.ORIGIN_ID);
  const originPoint = origin.startsWith("gz-plan:") ? origin.slice("gz-plan:".length) : "";
  const ids = [
    normalizePositiveNumericId(deal.UF_CRM_6A436D5A3614C),
    normalizePositiveNumericId(originPoint)
  ].filter((id): id is string => id !== null);
  return [...new Set(ids)];
}

function registerIndexKey(
  map: Map<string, string>,
  key: string,
  candidateId: string,
  byId: Map<string, PlanLinkDeal>
): void {
  const existingId = map.get(key);
  if (!existingId) {
    map.set(key, candidateId);
    return;
  }
  const existing = byId.get(existingId);
  const candidate = byId.get(candidateId);
  if (existing && candidate && comparePlanPriority(toPlanPriorityCandidate(candidate), toPlanPriorityCandidate(existing)) > 0) {
    map.set(key, candidateId);
  }
}

export function buildPlanIndex(plans: readonly PlanLinkDeal[]): PlanLinkIndex {
  const byId = new Map<string, PlanLinkDeal>();
  const excludedLotIds: string[] = [];
  const rootGroups = new Map<string, PlanLinkDeal[]>();

  for (const deal of plans) {
    const id = cleanText(deal.ID);
    if (!id) continue;
    if (isExcludedLotDeal(deal)) {
      excludedLotIds.push(id);
      continue;
    }
    byId.set(id, deal);
    const primaryRoot = extractRootRecordIds(deal)[0];
    if (primaryRoot) {
      const list = rootGroups.get(primaryRoot) ?? [];
      list.push(deal);
      rootGroups.set(primaryRoot, list);
    }
  }

  const duplicateGroups: Record<string, PlanDuplicateGroup> = {};
  const duplicateIdToCanonical = new Map<string, string>();
  for (const [rootRecordId, group] of rootGroups) {
    const sorted = [...group].sort((a, b) =>
      comparePlanPriority(toPlanPriorityCandidate(b), toPlanPriorityCandidate(a))
    );
    const canonicalId = cleanText(sorted[0].ID);
    if (sorted.length > 1) {
      const duplicateIds = sorted.slice(1).map((d) => cleanText(d.ID));
      duplicateGroups[rootRecordId] = { rootRecordId, canonicalId, duplicateIds };
      for (const dupId of duplicateIds) duplicateIdToCanonical.set(dupId, canonicalId);
    }
  }

  const byRootRecordId = new Map<string, string>();
  const byPointId = new Map<string, string>();
  const canonicalIds = new Set<string>();
  for (const [id, deal] of byId) {
    const canonicalId = duplicateIdToCanonical.get(id) ?? id;
    canonicalIds.add(canonicalId);
    for (const rootId of extractRootRecordIds(deal)) registerIndexKey(byRootRecordId, rootId, canonicalId, byId);
    for (const pointId of extractPointIds(deal)) registerIndexKey(byPointId, pointId, canonicalId, byId);
  }

  return { byId, byRootRecordId, byPointId, canonicalIds, duplicateGroups, duplicateIdToCanonical, excludedLotIds };
}

function lookupPlanInIndex(key: string, index: PlanLinkIndex): { id: string; source: "root" | "point" } | null {
  const fromRoot = index.byRootRecordId.get(key);
  if (fromRoot) return { id: fromRoot, source: "root" };
  const fromPoint = index.byPointId.get(key);
  if (fromPoint) return { id: fromPoint, source: "point" };
  return null;
}

function buildPlanRefForItemCheck(deal: PlanLinkDeal) {
  return buildGzDealPlanRef({
    ...deal,
    UF_CRM_6A436D5A19612: deal.UF_CRM_6A436D5A19612 || deal.UF_CRM_S2L_GZ_TRU,
    UF_CRM_6627AEBD54B8D: deal.UF_CRM_6627AEBD54B8D || deal.UF_CRM_ENSTRU_NAME
  });
}

function resolveTier1(lot: LotLinkDeal, index: PlanLinkIndex): PlanLotMatchResult | null {
  const prefix = extractLotPlanPrefix(lot.lotNumber);
  if (!prefix) return null;
  const hit = lookupPlanInIndex(prefix, index);
  if (!hit) return null;
  return {
    lotId: cleanText(lot.ID),
    lotNumber: cleanText(lot.lotNumber),
    isConsolidated: false,
    planIds: [hit.id],
    tier: 1,
    confidence: "high",
    matchedBy: [`prefix-${hit.source}`],
    advisoryOnly: false,
    shouldWriteCrm: true
  };
}

function resolveTier4Heuristic(
  lot: LotLinkDeal,
  index: PlanLinkIndex,
  families: GzItemFamilies,
  allowHeuristic: boolean
): PlanLotMatchResult | null {
  const companyId = normalizePositiveNumericId(lot.COMPANY_ID);
  const lotAmount = parseTenge(lot.OPPORTUNITY ?? lot.amount);
  if (!companyId || lotAmount === null) return null;

  const candidates: string[] = [];
  for (const planId of index.canonicalIds) {
    const plan = index.byId.get(planId);
    if (!plan) continue;
    if (normalizePositiveNumericId(plan.COMPANY_ID) !== companyId) continue;
    const planAmount = dealPlanAmount(plan);
    if (planAmount === null || Math.abs(planAmount - lotAmount) > 1) continue;
    if (isSameGzItem(buildPlanRefForItemCheck(plan), lot.enstruCode, lot.itemName, families) === true) {
      candidates.push(planId);
    }
  }
  if (candidates.length !== 1) return null;
  return {
    lotId: cleanText(lot.ID),
    lotNumber: cleanText(lot.lotNumber),
    isConsolidated: isConsolidatedLotNumber(lot.lotNumber),
    planIds: candidates,
    tier: 4,
    confidence: "medium",
    matchedBy: ["heuristic-company-amount-item"],
    advisoryOnly: !allowHeuristic,
    shouldWriteCrm: allowHeuristic
  };
}

interface Tier2Accumulator {
  matchedIds: Set<string>;
  unmatchedPoints: string[];
  matchedBy: Set<string>;
  owsStatus: string | null;
}

function applyTier2(
  unmatchedLots: readonly LotLinkDeal[],
  owsLotMap: ReadonlyMap<string, OwsLotPointLookup>,
  planIndex: PlanLinkIndex
): { accumulators: Map<string, Tier2Accumulator>; unmatchedPointIds: string[] } {
  const accumulators = new Map<string, Tier2Accumulator>();
  const unmatchedPointIds = new Set<string>();
  for (const lot of unmatchedLots) {
    const lotKey = cleanText(lot.lotNumber);
    const owsLot = owsLotMap.get(lotKey);
    const acc: Tier2Accumulator = {
      matchedIds: new Set(),
      unmatchedPoints: [],
      matchedBy: new Set(),
      owsStatus: owsLot?.status ?? null
    };
    for (const rawPoint of owsLot?.pointList ?? []) {
      const pointId = normalizePositiveNumericId(rawPoint);
      if (!pointId) continue;
      const hit = lookupPlanInIndex(pointId, planIndex);
      if (hit) {
        acc.matchedIds.add(hit.id);
        acc.matchedBy.add(`ows-point-${hit.source}`);
      } else {
        acc.unmatchedPoints.push(pointId);
        unmatchedPointIds.add(pointId);
      }
    }
    accumulators.set(cleanText(lot.ID), acc);
  }
  return { accumulators, unmatchedPointIds: [...unmatchedPointIds] };
}

function applyTier3(
  acc: Tier2Accumulator,
  owsPlanMap: ReadonlyMap<string, OwsPlanLookup>,
  planIndex: PlanLinkIndex,
  families: GzItemFamilies
): boolean {
  let matchedTier3 = false;
  for (const pt of acc.unmatchedPoints) {
    const owsPlan = owsPlanMap.get(pt);
    const rootId = normalizePositiveNumericId(owsPlan?.rootrecordId);
    if (!owsPlan || !rootId) continue;
    const canonicalId = planIndex.byRootRecordId.get(rootId);
    const plan = canonicalId ? planIndex.byId.get(canonicalId) : undefined;
    if (!canonicalId || !plan) continue;
    if (isSameGzItem(buildPlanRefForItemCheck(plan), owsPlan.refEnstruCode, owsPlan.nameRu, families) === true) {
      acc.matchedIds.add(canonicalId);
      acc.matchedBy.add("ows-rootrecord-verified");
      matchedTier3 = true;
    }
  }
  return matchedTier3;
}

/** Pure 4-tier matcher with optional injected batched OWS lookups (`fetchOwsLots`, `fetchOwsPlans`). */
export async function resolvePlanLotMatches(
  lots: readonly LotLinkDeal[],
  planIndex: PlanLinkIndex,
  options: ResolvePlanLotMatchesOptions = {}
): Promise<PlanLotMatchResult[]> {
  const results = new Map<string, PlanLotMatchResult>();
  const remaining: LotLinkDeal[] = [];

  for (const lot of lots) {
    const t1 = resolveTier1(lot, planIndex);
    if (t1) results.set(cleanText(lot.ID), t1);
    else remaining.push(lot);
  }

  let accumulators = new Map<string, Tier2Accumulator>();
  let owsPlanMap = new Map<string, OwsPlanLookup>();
  if (remaining.length > 0 && options.fetchOwsLots) {
    const owsLots = await options.fetchOwsLots(remaining.map((l) => cleanText(l.lotNumber)).filter(Boolean));
    const owsLotMap = new Map(owsLots.map((row) => [cleanText(row.lotNumber), row]));
    const t2 = applyTier2(remaining, owsLotMap, planIndex);
    accumulators = t2.accumulators;
    if (t2.unmatchedPointIds.length > 0 && options.fetchOwsPlans && options.itemFamilies) {
      const owsPlans = await options.fetchOwsPlans(t2.unmatchedPointIds);
      owsPlanMap = new Map(owsPlans.map((row) => [cleanText(row.id), row]));
    }
  }

  const allowHeuristic = Boolean(options.allowHeuristic);
  return lots.map((lot) => {
    const lotId = cleanText(lot.ID);
    const tier1 = results.get(lotId);
    if (tier1) return tier1;

    const acc = accumulators.get(lotId);
    const hadTier2 = Boolean(acc && acc.matchedIds.size > 0);
    const matchedTier3 = Boolean(acc && options.itemFamilies && applyTier3(acc, owsPlanMap, planIndex, options.itemFamilies));
    if (acc && acc.matchedIds.size > 0) {
      return {
        lotId,
        lotNumber: cleanText(lot.lotNumber),
        isConsolidated: isConsolidatedLotNumber(lot.lotNumber),
        planIds: sortUniqueIds(acc.matchedIds),
        tier: hadTier2 ? 2 : matchedTier3 ? 3 : 2,
        confidence: "high",
        matchedBy: [...acc.matchedBy],
        advisoryOnly: false,
        shouldWriteCrm: true,
        owsStatus: acc.owsStatus
      };
    }

    if (options.itemFamilies) {
      const t4 = resolveTier4Heuristic(lot, planIndex, options.itemFamilies, allowHeuristic);
      if (t4) return { ...t4, owsStatus: acc?.owsStatus ?? null };
    }

    return {
      lotId,
      lotNumber: cleanText(lot.lotNumber),
      isConsolidated: isConsolidatedLotNumber(lot.lotNumber),
      planIds: [],
      tier: null,
      confidence: null,
      matchedBy: [],
      advisoryOnly: false,
      shouldWriteCrm: false,
      owsStatus: acc?.owsStatus ?? null
    };
  });
}

/** Builds an immutable, idempotent Bitrix `crm.deal.update` payload free of forbidden stage/owner fields. */
export function buildSafeDealLinkUpdate(
  existingIds: unknown,
  addedIds: unknown,
  options: SafeDealLinkUpdateOptions = {}
): SafeDealLinkUpdate | null {
  const targetField = options.targetField ?? (options.isLot ? LINKED_PLANS_FIELD : LINKED_LOTS_FIELD);
  const mode = options.mode ?? "plain";
  const existing = parseCrmDealRef(existingIds);
  const existingSet = new Set(existing);
  const nextIds = sortUniqueIds([...existing, ...parseCrmDealRef(addedIds)]);
  const diffAdded = nextIds.filter((id) => !existingSet.has(id));

  const fields: Record<string, string | string[]> = {};
  if (diffAdded.length > 0) {
    fields[targetField] = formatCrmDealRefs(nextIds, mode);
  }

  let wroteScalarPlanFields = false;
  const linkedPlanCount = parseCrmDealRef(options.linkedPlanIds ?? nextIds).length;
  if (options.isLot === true && linkedPlanCount === 1) {
    const planIdValue = cleanText(options.planIdValue);
    const planLinkValue = cleanText(options.planLinkValue);
    if (!cleanText(options.existingPlanId) && planIdValue) {
      fields.UF_CRM_PLAN_ID = planIdValue;
      wroteScalarPlanFields = true;
    }
    if (!cleanText(options.existingPlanLink) && planLinkValue) {
      fields.UF_CRM_PLAN_LINK = planLinkValue;
      wroteScalarPlanFields = true;
    }
  }

  if (Object.keys(fields).length === 0) return null;
  for (const forbidden of FORBIDDEN_DEAL_UPDATE_FIELDS) delete fields[forbidden];
  return { fields, nextIds, addedIds: diffAdded, wroteScalarPlanFields };
}

export function buildPlanLotTimelineComment(input: {
  lotNumber: string;
  status: string;
  endAt?: string | null;
  lotDealId: string;
}): string {
  const status = cleanText(input.status) || "статус не указан";
  const endPart = cleanText(input.endAt) ? `, приём до ${cleanText(input.endAt)}` : "";
  return `${PLAN_LOT_COMMENT_PREFIX} Связан лот ${cleanText(input.lotNumber)} (${status}${endPart}). Сделка лота: #${cleanText(input.lotDealId)}`;
}

export function hasExistingLotComment(
  comments: readonly (string | { COMMENT?: string | null })[],
  lotNumber: string
): boolean {
  const needle = cleanText(lotNumber).toLowerCase();
  if (!needle) return false;
  const prefix = PLAN_LOT_COMMENT_PREFIX.toLowerCase();
  return comments.some((entry) => {
    const text = typeof entry === "string" ? entry : cleanText(entry?.COMMENT);
    const normalized = text.toLowerCase();
    return normalized.startsWith(prefix) && normalized.includes(needle);
  });
}

function toRadarPlanOrigin(plan: PultLinkPlanInput): RadarPlanOrigin {
  const origin: RadarPlanOrigin = {
    id: plan.id,
    dealUrl: plan.dealUrl,
    planNumber: plan.planNumber,
    managerId: plan.managerId,
    managerName: plan.managerName,
    sum: plan.sum
  };
  if (plan.planUrl) origin.planUrl = plan.planUrl;
  if (plan.itemName) origin.itemName = plan.itemName;
  return origin;
}

function toCompactLotSummary(lot: PultLinkLotInput, asOfMs: number): PlanLotSummary {
  const isActive = isLotTrulyActive(lot, asOfMs);
  const endMs = parseTimestampMs(lot.endAt);
  const summary: PlanLotSummary = {
    lotNumber: lot.lotNumber,
    lotUrl: safeHttpsUrl(lot.lotUrl),
    status: cleanText(lot.status),
    endAt: lot.endAt ?? null,
    isConsolidated: isConsolidatedLotNumber(lot.lotNumber),
    inRadar: Boolean(lot.inRadar),
    isActive,
    isExpired: endMs !== null && endMs <= asOfMs
  };
  if (lot.id) summary.id = lot.id;
  if (lot.dealUrl) summary.dealUrl = lot.dealUrl;
  if (lot.managerId) summary.managerId = lot.managerId;
  if (lot.managerName) summary.managerName = lot.managerName;
  if (lot.sum !== undefined) summary.sum = lot.sum;
  if (lot.stageId) summary.stageId = lot.stageId;
  return summary;
}

function addEdge(
  planToLots: Map<string, Set<string>>,
  lotToPlans: Map<string, Set<string>>,
  planId: string,
  lotId: string
): boolean {
  const pSet = planToLots.get(planId) ?? new Set<string>();
  const isNew = !pSet.has(lotId);
  pSet.add(lotId);
  planToLots.set(planId, pSet);
  const lSet = lotToPlans.get(lotId) ?? new Set<string>();
  lSet.add(planId);
  lotToPlans.set(lotId, lSet);
  return isNew;
}

/** Pure in-memory linker for Sales Pult combining explicit Bitrix UF links + Tier 1 prefix fallback. */
export function attachPlanLotLinksForPult(
  plans: readonly PultLinkPlanInput[],
  lots: readonly PultLinkLotInput[],
  asOfMs: number = Date.now()
): PultPlanLotLinks {
  const planById = new Map(plans.map((p) => [cleanText(p.id), p]));
  const lotById = new Map(lots.map((l) => [cleanText(l.id), l]));
  const byRoot = new Map<string, string>();
  const byPoint = new Map<string, string>();
  for (const plan of plans) {
    const root = normalizePositiveNumericId(plan.planNumber);
    const point = normalizePositiveNumericId(plan.pointId);
    if (root && !byRoot.has(root)) byRoot.set(root, cleanText(plan.id));
    if (point && !byPoint.has(point)) byPoint.set(point, cleanText(plan.id));
  }

  const planToLots = new Map<string, Set<string>>();
  const lotToPlans = new Map<string, Set<string>>();
  let explicitLinks = 0;
  let prefixLinks = 0;

  for (const plan of plans) {
    const planId = cleanText(plan.id);
    const linked = parseCrmDealRef(plan.linkedLotIds ?? plan.UF_CRM_S2L_LINKED_LOTS);
    for (const lotId of linked) {
      if (lotById.has(lotId) && addEdge(planToLots, lotToPlans, planId, lotId)) explicitLinks += 1;
    }
  }
  for (const lot of lots) {
    const lotId = cleanText(lot.id);
    const linked = parseCrmDealRef(lot.linkedPlanIds ?? lot.UF_CRM_S2L_LINKED_PLANS);
    for (const planId of linked) {
      if (planById.has(planId) && addEdge(planToLots, lotToPlans, planId, lotId)) explicitLinks += 1;
    }
  }
  for (const lot of lots) {
    const lotId = cleanText(lot.id);
    if ((lotToPlans.get(lotId)?.size ?? 0) > 0) continue;
    const prefix = extractLotPlanPrefix(lot.lotNumber) ?? normalizePositiveNumericId(lot.UF_CRM_PLAN_ID);
    const planId = prefix ? (byRoot.get(prefix) ?? byPoint.get(prefix)) : undefined;
    if (planId && addEdge(planToLots, lotToPlans, planId, lotId)) prefixLinks += 1;
  }

  const lotIndex: Record<string, PlanLotSummary> = {};
  const planLotRefsById = new Map<string, string[]>();
  for (const [planId, lotIds] of planToLots) {
    const linkedLots = [...lotIds].map((id) => lotById.get(id)).filter((l): l is PultLinkLotInput => Boolean(l));
    const ordered: PultLinkLotInput[] = [];
    const pool = [...linkedLots];
    while (pool.length > 0) {
      const next = selectPrimaryLot(pool, asOfMs);
      if (!next) break;
      ordered.push(next);
      pool.splice(pool.indexOf(next), 1);
    }
    const refs = ordered.map((l) => l.lotNumber);
    for (const lot of ordered) {
      if (!lotIndex[lot.lotNumber]) lotIndex[lot.lotNumber] = toCompactLotSummary(lot, asOfMs);
    }
    planLotRefsById.set(planId, refs);
  }

  const lotLinkedPlansById = new Map<string, RadarPlanOrigin[]>();
  const lotLinkedPlansByNumber = new Map<string, RadarPlanOrigin[]>();
  for (const [lotId, planIds] of lotToPlans) {
    const lot = lotById.get(lotId);
    if (!lot) continue;
    const origins = [...planIds]
      .map((id) => planById.get(id))
      .filter((p): p is PultLinkPlanInput => Boolean(p))
      .sort((a, b) => compareNumericIdAsc(a.planNumber || a.id, b.planNumber || b.id))
      .map(toRadarPlanOrigin);
    lotLinkedPlansById.set(lotId, origins);
    lotLinkedPlansByNumber.set(lot.lotNumber, origins);
  }

  return {
    lotIndex,
    planLotRefsById,
    lotLinkedPlansById,
    lotLinkedPlansByNumber,
    stats: {
      explicitLinks,
      prefixLinks,
      linkedPlans: planLotRefsById.size,
      linkedLots: lotLinkedPlansById.size
    }
  };
}
