/**
 * Orchestrator for the Qoder GZ → Bitrix24 sync (`--dry-run` / `--execute`).
 */
import fs from "node:fs";
import { BitrixClient } from "../client.js";
import { loadGzRoutingConfig, resolveGzRoute, type GzRoutingConfig } from "../gzDealRouting.js";
import { checkGzQuantityRules, DEFAULT_GZ_QUANTITY_RULES_PATH, loadGzQuantityRules, type GzQuantityRulesConfig } from "../gzQuantityRules.js";
import { findZakupRevisionDeal } from "../gzZakupRevisionLink.js";
import { isExcludedByName } from "../../kz/gzItemFilter.js";
import { resolvePlanStatusNames } from "../../kz/gzPlansConfig.js";
import { matchesPlanStatus } from "../../kz/goszakupPlanHtmlParser.js";
import { mapWithConcurrency, type ZakupApiOptions } from "../../kz/zakupPublicApi.js";
import {
  archiveLotDealSilent,
  buildLotDealFields,
  buildPlanDealFields,
  loadAllLotDeals,
  loadAllPlanDeals,
  resolveOrCreateCompanyAndContact,
  type CompanyContactRefs
} from "./bitrixOps.js";
import {
  buildLotTitleText,
  buildRevisionCandidates,
  classifyLotArchiveAction,
  findLotDuplicate,
  findPlanDuplicate
} from "./dedupe.js";
import {
  advanceQueue,
  buildLotYears,
  buildPlanWindows,
  checkWorkOrService,
  getAlmatyNow,
  matchesTruPrefixes,
  nextLotQueueAssignee
} from "./filters.js";
import {
  createOrganizationFetcher,
  createZakupChainLookup,
  fetchLotPortalStatus,
  fetchOpenLotCandidates,
  fetchPlanDetailAndVerifyUrl,
  fetchRawPlanCandidates,
  fetchYearDictionary,
  hasLaterZakupPlanVersion,
  verifyPlanStatusesOws,
  type PlanSourceConfig
} from "./zakupFetch.js";
import {
  DEFAULT_PLAN_ASSIGNED_BY_ID,
  GZ_LOT_CATEGORY_ID,
  GZ_LOT_NEW_STAGE_ID,
  GZ_LOT_ORIGINATOR_ID,
  GZ_PLAN_ORIGINATOR_ID,
  LOT_QUEUE_ASSIGNEES,
  type ArchiveAction,
  type ExistingLotDeal,
  type ExistingPlanDeal,
  type FailedQueryEntry,
  type GzQoderSyncReport,
  type LotCandidate,
  type PlanCandidate,
  type SyncActionPlan
} from "./types.js";

export interface GzQoderSyncOptions {
  readonly webhookUrl: string;
  readonly goszakupToken?: string | null;
  readonly execute?: boolean;
  readonly plansOnly?: boolean;
  readonly lotsOnly?: boolean;
  readonly archiveExpired?: boolean;
  readonly planAssignedById?: number;
  readonly now?: Date;
  readonly plansConfigPath?: string;
  readonly pkPlansConfigPath?: string;
  readonly lotsConfigPath?: string;
  readonly routingConfigPath?: string;
  readonly quantityRulesPath?: string;
  readonly apiOptions?: ZakupApiOptions;
  readonly onProgress?: (msg: string) => void;
}

interface RawLotsConfig {
  keywords?: string[];
  nstruCodes?: string[];
  statuses?: string[];
  minAmount?: number;
  excludeKeywords?: string[];
}

interface RawPlansConfig {
  keywords?: string[];
  statuses?: string[];
  minAmount?: number;
  excludeKeywords?: string[];
  includeTruCodePrefixes?: string[];
}

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
}

function loadPlanSources(mainPath: string, pkPath: string): PlanSourceConfig[] {
  const main = readJson<RawPlansConfig>(mainPath);
  const pk = readJson<RawPlansConfig>(pkPath);
  return [
    {
      sourceConfig: "main",
      keywords: main.keywords ?? [],
      statuses: main.statuses ?? [],
      minAmount: main.minAmount ?? 500_000,
      excludeKeywords: main.excludeKeywords ?? [],
      includeTruCodePrefixes: main.includeTruCodePrefixes ?? []
    },
    {
      sourceConfig: "pk",
      keywords: pk.keywords ?? [],
      statuses: pk.statuses ?? [],
      minAmount: pk.minAmount ?? 500_000,
      excludeKeywords: pk.excludeKeywords ?? [],
      includeTruCodePrefixes: pk.includeTruCodePrefixes ?? []
    }
  ];
}

export async function runGzQoderSync(options: GzQoderSyncOptions): Promise<GzQoderSyncReport> {
  const execute = Boolean(options.execute);
  const runPlans = !options.lotsOnly;
  const runLots = !options.plansOnly;
  const runArchive = options.archiveExpired ?? (!options.plansOnly);
  const log = options.onProgress ?? ((m: string) => console.log(m));
  const nowAlmaty = getAlmatyNow(options.now);
  const planWindows = buildPlanWindows(nowAlmaty);
  const lotYears = buildLotYears(nowAlmaty);
  const api: ZakupApiOptions = { pauseMs: 120, maxRetries: 3, retryDelayMs: 1500, timeoutMs: 25_000, ...options.apiOptions };
  const failed: FailedQueryEntry[] = [];
  const planAssignedById = options.planAssignedById ?? DEFAULT_PLAN_ASSIGNED_BY_ID;

  log(`gz-qoder-sync: mode=${execute ? "execute" : "dry-run"} time=${nowAlmaty.label}`);
  const client = new BitrixClient(options.webhookUrl, { requestDelayMs: 350 });
  const routing = loadGzRoutingConfig(options.routingConfigPath ?? "config/bitrix-gz-routing.json");
  const quantityRules = loadGzQuantityRules(options.quantityRulesPath ?? DEFAULT_GZ_QUANTITY_RULES_PATH);
  const fetchOrg = createOrganizationFetcher(api, failed);
  const yearIds = await fetchYearDictionary(api);
  const companyCache = new Map<string, CompanyContactRefs>();

  const planStats = await (runPlans
    ? syncPlans({ client, execute, planWindows, yearIds, api, token: options.goszakupToken ?? null, routing, quantityRules, fetchOrg, companyCache, planAssignedById, failed, options, log })
    : Promise.resolve(emptyPlanStats()));

  const existingLotDeals = (runLots || runArchive) ? await loadAllLotDeals(client) : [];
  const lotStats = await (runLots
    ? syncLots({ client, execute, lotYears, yearIds, nowAlmaty, api, token: options.goszakupToken ?? null, quantityRules, fetchOrg, companyCache, existingLotDeals, failed, options, log })
    : Promise.resolve(emptyLotStats()));

  const archiveStats = await (runArchive
    ? syncArchive({ client, execute, nowAlmaty, existingLotDeals, api, failed, log })
    : Promise.resolve({ scannedNewDeals: 0, candidates: [] as ArchiveAction[], archived: [] as ArchiveAction[] }));

  return {
    mode: execute ? "execute" : "dry-run",
    checkedAtAlmaty: nowAlmaty.label,
    planWindows,
    lotYears,
    plans: planStats,
    lots: lotStats,
    archive: archiveStats,
    failedQueries: failed
  };
}

function emptyPlanStats() {
  return {
    fetchedRaw: 0, droppedWorkService: 0, droppedQuantityRule: 0, droppedStatusOws: 0,
    droppedSuperseded: 0, skippedExisting: 0, skippedDuplicate: 0, skippedRevision: 0,
    skippedInvalid: 0, candidates: [] as SyncActionPlan[], created: [] as SyncActionPlan[],
    duplicates: [] as Array<{ externalId: string; dealId: string; reason: string }>
  };
}

function emptyLotStats() {
  return {
    fetchedRaw: 0, droppedExpired: 0, droppedWorkService: 0, droppedQuantityRule: 0,
    skippedExisting: 0, nextAssigneeStart: LOT_QUEUE_ASSIGNEES[0],
    candidates: [] as SyncActionPlan[], created: [] as SyncActionPlan[]
  };
}

async function syncPlans(ctx: {
  client: BitrixClient;
  execute: boolean;
  planWindows: ReturnType<typeof buildPlanWindows>;
  yearIds: Map<number, number>;
  api: ZakupApiOptions;
  token: string | null;
  routing: GzRoutingConfig;
  quantityRules: GzQuantityRulesConfig;
  fetchOrg: ReturnType<typeof createOrganizationFetcher>;
  companyCache: Map<string, CompanyContactRefs>;
  planAssignedById: number;
  failed: FailedQueryEntry[];
  options: GzQoderSyncOptions;
  log: (m: string) => void;
}) {
  const sources = loadPlanSources(
    ctx.options.plansConfigPath ?? "config/gz-plans.json",
    ctx.options.pkPlansConfigPath ?? "config/gz-plans.pk.json"
  );
  const existingDeals = await loadAllPlanDeals(ctx.client);
  ctx.log(`plans: loaded ${existingDeals.length} existing deals from Bitrix24 (cat 9/41/29)`);

  const rawMap = await fetchRawPlanCandidates(sources, ctx.planWindows, ctx.yearIds, ctx.api, ctx.failed);
  const stats = emptyPlanStats();
  stats.fetchedRaw = rawMap.size;
  const owsStatuses = await verifyPlanStatusesOws([...rawMap.keys()], ctx.token, ctx.failed);
  const chainLookup = createZakupChainLookup(ctx.api);

  const preFiltered: typeof rawMap extends Map<string, infer V> ? V[] : never = [];
  for (const entry of rawMap.values()) {
    const ext = String(entry.row.external_id ?? "").trim();
    const owsStatus = owsStatuses.get(ext);
    if (owsStatus && !matchesPlanStatus(owsStatus, resolvePlanStatusNames([...entry.source.statuses]))) {
      stats.droppedStatusOws += 1;
      continue;
    }
    const ws = checkWorkOrService({
      purchaseSubjectId: entry.row.purchase_subject_id,
      truCode: entry.row.enstru?.code,
      name: entry.row.enstru?.name_ru
    });
    if (ws.drop) {
      stats.droppedWorkService += 1;
      continue;
    }
    if (isExcludedByName(entry.row.enstru?.name_ru ?? "", entry.source.excludeKeywords)) {
      stats.droppedWorkService += 1;
      continue;
    }
    const prelimDup = findPlanDuplicate(
      { externalId: ext, zakupId: entry.row.id, customerBin: null, amount: Number(entry.row.total_price ?? 0), year: entry.year },
      existingDeals
    );
    if (prelimDup?.kind === "existing") {
      stats.skippedExisting += 1;
      continue;
    }
    preFiltered.push(entry);
  }

  ctx.log(`plans: raw=${stats.fetchedRaw} after_prefilter=${preFiltered.length} (ows_dropped=${stats.droppedStatusOws}, ws_dropped=${stats.droppedWorkService}, existing=${stats.skippedExisting})`);

  const details = await mapWithConcurrency(preFiltered, 4, async (entry) => {
    const ext = String(entry.row.external_id ?? "").trim();
    if (await hasLaterZakupPlanVersion(ext, entry.row.organization_id ?? null, ctx.api, ctx.failed)) {
      return { kind: "superseded" as const };
    }
    const detail = await fetchPlanDetailAndVerifyUrl(entry, ctx.api, ctx.failed);
    if (!detail) return { kind: "invalid" as const };
    return { kind: "ok" as const, detail, includeTruCodePrefixes: entry.source.includeTruCodePrefixes };
  });

  const liveExisting: ExistingPlanDeal[] = [...existingDeals];
  for (const item of details) {
    if (item.kind === "superseded") { stats.droppedSuperseded += 1; continue; }
    if (item.kind === "invalid") { stats.skippedInvalid += 1; continue; }
    const cand = item.detail;
    if (!cand.customerBin || cand.amount <= 0) { stats.skippedInvalid += 1; continue; }
    if (!matchesTruPrefixes(cand.truCode, item.includeTruCodePrefixes)) {
      stats.droppedWorkService += 1;
      continue;
    }

    const ws = checkWorkOrService({ purchaseSubjectId: cand.purchaseSubjectId, truCode: cand.truCode, name: cand.itemName });
    if (ws.drop) { stats.droppedWorkService += 1; continue; }

    const qtyCheck = checkGzQuantityRules({ truCode: cand.truCode, name: cand.itemName, quantity: cand.quantity, amount: cand.amount }, ctx.quantityRules);
    if (!qtyCheck.allowed) { stats.droppedQuantityRule += 1; continue; }

    const dup = findPlanDuplicate(cand, liveExisting);
    if (dup) {
      if (dup.kind === "existing") stats.skippedExisting += 1;
      else {
        stats.skippedDuplicate += 1;
        stats.duplicates.push({ externalId: cand.externalId, dealId: dup.deal.ID, reason: dup.reason });
      }
      continue;
    }

    const revCands = buildRevisionCandidates(cand, liveExisting);
    if (revCands.length > 0) {
      const rev = await findZakupRevisionDeal(cand.externalId, revCands, chainLookup, { amount: cand.amount });
      if (rev.duplicate) {
        stats.skippedRevision += 1;
        stats.duplicates.push({ externalId: cand.externalId, dealId: String(rev.duplicate.deal.ID), reason: rev.duplicate.reason });
        continue;
      }
    }

    const route = resolveGzRoute({ truCode: cand.truCode, keyword: cand.keyword, itemName: cand.itemName }, ctx.routing);
    const title = `[GZ ${cand.externalId}] ${cand.customerName || cand.customerBin} - ${cand.itemName}`.slice(0, 250);
    const action: SyncActionPlan = {
      externalId: cand.externalId,
      title,
      categoryId: route.categoryId,
      stageId: route.stageId,
      assignedById: ctx.planAssignedById,
      amount: cand.amount,
      period: cand.plannedMonth,
      url: cand.planUrl
    };
    stats.candidates.push(action);

    if (ctx.execute) {
      try {
        const org = await ctx.fetchOrg(cand.organizationId);
        const refs = await resolveOrCreateCompanyAndContact(
          ctx.client, org, cand.customerName, cand.customerBin, GZ_PLAN_ORIGINATOR_ID, ctx.planAssignedById, ctx.companyCache
        );
        const fields = buildPlanDealFields(cand, org, route, refs, ctx.planAssignedById);
        const dealId = await ctx.client.add("deal", fields);
        stats.created.push({ ...action, dealId });
        liveExisting.push({
          ID: dealId,
          CATEGORY_ID: String(route.categoryId),
          STAGE_ID: route.stageId,
          ORIGINATOR_ID: GZ_PLAN_ORIGINATOR_ID,
          ORIGIN_ID: `gz-plan:${cand.externalId}`,
          OPPORTUNITY: String(cand.amount),
          UF_CRM_PLAN_ID: cand.externalId,
          UF_CRM_6A436D5A3614C: cand.externalId,
          UF_CRM_PLAN_LINK: cand.planUrl,
          UF_CRM_MONTH: cand.plannedMonth,
          UF_CRM_6627AEBD7C2D2: cand.customerBin,
          UF_CRM_6A436D5A19612: cand.truCode
        });
        ctx.log(`[plan created] ${cand.externalId} -> deal ${dealId} cat=${route.categoryId} (${cand.plannedMonth}, ${cand.amount} ₸)`);
      } catch (error) {
        ctx.failed.push({ scope: "bitrix", key: `plan-add:${cand.externalId}`, reason: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return stats;
}

async function syncLots(ctx: {
  client: BitrixClient;
  execute: boolean;
  lotYears: readonly number[];
  yearIds: Map<number, number>;
  nowAlmaty: ReturnType<typeof getAlmatyNow>;
  api: ZakupApiOptions;
  token: string | null;
  quantityRules: GzQuantityRulesConfig;
  fetchOrg: ReturnType<typeof createOrganizationFetcher>;
  companyCache: Map<string, CompanyContactRefs>;
  existingLotDeals: readonly ExistingLotDeal[];
  failed: FailedQueryEntry[];
  options: GzQoderSyncOptions;
  log: (m: string) => void;
}) {
  const cfg = readJson<RawLotsConfig>(ctx.options.lotsConfigPath ?? "config/gz-lots-computers.json");
  const queries = [...new Set([...(cfg.nstruCodes ?? []), ...(cfg.keywords ?? [])].map((q) => q.trim()).filter(Boolean))];
  const excludeKeywords = cfg.excludeKeywords ?? [];
  const nextStart = nextLotQueueAssignee(ctx.existingLotDeals, LOT_QUEUE_ASSIGNEES);
  const stats = { ...emptyLotStats(), nextAssigneeStart: nextStart };
  let assignee = nextStart;

  ctx.log(`lots: loaded ${ctx.existingLotDeals.length} existing cat=43 deals; next queue assignee=${nextStart}`);
  const fetched = await fetchOpenLotCandidates(
    queries, cfg.statuses ?? [], cfg.minAmount ?? 500_000, ctx.lotYears, ctx.yearIds, ctx.nowAlmaty, ctx.token, ctx.api, ctx.failed
  );
  stats.fetchedRaw = fetched.fetchedRaw;
  stats.droppedExpired = fetched.droppedExpired;

  const liveExisting: ExistingLotDeal[] = [...ctx.existingLotDeals];
  for (const lot of fetched.candidates) {
    const ws = checkWorkOrService({ purchaseSubjectId: lot.purchaseSubjectId, truCode: lot.truCode, name: lot.lotName });
    if (ws.drop) { stats.droppedWorkService += 1; continue; }
    if (isExcludedByName(lot.lotName, excludeKeywords)) { stats.droppedWorkService += 1; continue; }

    const qtyCheck = checkGzQuantityRules({ truCode: lot.truCode, name: lot.lotName, quantity: lot.quantity, amount: lot.amount }, ctx.quantityRules);
    if (!qtyCheck.allowed) { stats.droppedQuantityRule += 1; continue; }

    if (findLotDuplicate(lot, liveExisting)) {
      stats.skippedExisting += 1;
      continue;
    }

    const assignedById = assignee;
    assignee = advanceQueue(assignee, LOT_QUEUE_ASSIGNEES);
    const action: SyncActionPlan = {
      lotNumber: lot.lotNumber,
      title: buildLotTitleText(lot),
      categoryId: GZ_LOT_CATEGORY_ID,
      stageId: GZ_LOT_NEW_STAGE_ID,
      assignedById,
      amount: lot.amount,
      period: lot.endAlmaty ?? undefined,
      url: lot.announceUrl
    };
    stats.candidates.push(action);

    if (ctx.execute) {
      try {
        const org = await ctx.fetchOrg(lot.customerId);
        const refs = await resolveOrCreateCompanyAndContact(
          ctx.client, org, lot.customerName, lot.customerBin, GZ_LOT_ORIGINATOR_ID, assignedById, ctx.companyCache
        );
        const fields = buildLotDealFields(lot, org, refs, assignedById);
        const dealId = await ctx.client.add("deal", fields);
        stats.created.push({ ...action, dealId });
        liveExisting.push({
          ID: dealId,
          TITLE: action.title,
          CATEGORY_ID: String(GZ_LOT_CATEGORY_ID),
          STAGE_ID: GZ_LOT_NEW_STAGE_ID,
          ASSIGNED_BY_ID: String(assignedById),
          ORIGINATOR_ID: GZ_LOT_ORIGINATOR_ID,
          ORIGIN_ID: `gz-lot:${lot.lotNumber}`
        });
        ctx.log(`[lot created] ${lot.lotNumber} -> deal ${dealId} assigned=${assignedById} (${lot.amount} ₸)`);
      } catch (error) {
        ctx.failed.push({ scope: "bitrix", key: `lot-add:${lot.lotNumber}`, reason: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return stats;
}

async function syncArchive(ctx: {
  client: BitrixClient;
  execute: boolean;
  nowAlmaty: ReturnType<typeof getAlmatyNow>;
  existingLotDeals: readonly ExistingLotDeal[];
  api: ZakupApiOptions;
  failed: FailedQueryEntry[];
  log: (m: string) => void;
}) {
  const newDeals = ctx.existingLotDeals.filter((d) => d.CLOSED !== "Y" && d.STAGE_ID === GZ_LOT_NEW_STAGE_ID);
  const candidates: ArchiveAction[] = [];
  const archived: ArchiveAction[] = [];

  for (const deal of newDeals) {
    const origin = String(deal.ORIGIN_ID ?? "").trim();
    const lotNumber = origin.startsWith("gz-lot:")
      ? origin.slice("gz-lot:".length).trim()
      : (/\[GZ\s+лот\s+([^\]|]+)/i.exec(String(deal.TITLE ?? ""))?.[1]?.trim() ?? "");
    const portalStatus = lotNumber ? await fetchLotPortalStatus(lotNumber, ctx.api, ctx.failed) : null;
    const action = classifyLotArchiveAction(deal, ctx.nowAlmaty.isoDate, portalStatus);
    if (!action) continue;
    candidates.push(action);

    if (ctx.execute) {
      try {
        await archiveLotDealSilent(ctx.client, action.dealId, action.targetStageId);
        archived.push(action);
        ctx.log(`[archived] deal ${action.dealId} (${action.lotNumber}) -> ${action.targetStageId} (${action.reason})`);
      } catch (error) {
        ctx.failed.push({ scope: "bitrix", key: `archive:${action.dealId}`, reason: error instanceof Error ? error.message : String(error) });
      }
    }
  }
  return { scannedNewDeals: newDeals.length, candidates, archived };
}

export function formatRussianSyncSummary(report: GzQoderSyncReport): string {
  const lines = [
    `=== GZ Qoder Sync (${report.mode}) ===`,
    `Время проверки: ${report.checkedAtAlmaty}`,
    `Окна планов: ${report.planWindows.map((w) => `${w.year}[${w.months[0]}..${w.months[w.months.length - 1]}]`).join(", ")}`,
    `Годы лотов: ${report.lotYears.join(", ")}`,
    `Планы: raw=${report.plans.fetchedRaw}, отсеяно(работы/услуги)=${report.plans.droppedWorkService}, отсеяно(кол-во)=${report.plans.droppedQuantityRule}, отсеяно(OWS)=${report.plans.droppedStatusOws}, устаревшие=${report.plans.droppedSuperseded}, есть=${report.plans.skippedExisting}, дубли=${report.plans.skippedDuplicate}, ревизии=${report.plans.skippedRevision}, невалидные=${report.plans.skippedInvalid}, к созданию=${report.plans.candidates.length}, создано=${report.plans.created.length}`,
    `Лоты: raw=${report.lots.fetchedRaw}, истекшие=${report.lots.droppedExpired}, отсеяно(работы/услуги)=${report.lots.droppedWorkService}, отсеяно(кол-во)=${report.lots.droppedQuantityRule}, есть=${report.lots.skippedExisting}, старт очереди=${report.lots.nextAssigneeStart}, к созданию=${report.lots.candidates.length}, создано=${report.lots.created.length}`,
    `Архив C43:NEW: проверено=${report.archive.scannedNewDeals}, к архивации=${report.archive.candidates.length}, архивировано=${report.archive.archived.length}`,
    `Ошибки запросов (failedQueries): ${report.failedQueries.length}`
  ];
  return lines.join("\n");
}
