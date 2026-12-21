/**
 * Repairs broken zakup.gov.kz links across Bitrix24 GZ plan deals (cat 9, 41, 29)
 * and GZ lot deals (cat 43).
 *
 * Modes:
 *   --dry-run (default): inspect and report planned updates without writing to Bitrix24.
 *   --execute: apply updates to Bitrix24 (silent field updates, no comments).
 *   --only-recent-days <N>: limit scan to deals created in the last N days (ideal for scheduled runs).
 *   --report <path>: write JSON summary report (default: exports/zakup-link-repair-report.json).
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { BitrixClient } from "../src/bitrix/client.js";
import { ReadOnlyBitrixClient } from "../src/bitrix/reporting/readOnlyClient.js";
import {
  buildPlanLinkUpdateFields,
  isRepairCandidatePlanUrl,
  resolveLiveZakupPlanUrl,
  rewriteBrokenLotCommentUrls,
  rewriteBrokenZakupOrgUrl,
  type PlanLinkResolutionStatus
} from "../src/bitrix/gzZakupLinkRepair.js";

const PLAN_CATEGORIES = [9, 41, 29];
const LOT_CATEGORY = 43;
const CHECK_CONCURRENCY = 8;
const BITRIX_WRITE_PAUSE_MS = 350;

interface CliOptions {
  execute: boolean;
  onlyRecentDays: number | null;
  reportPath: string;
}

function parseArgs(argv: string[]): CliOptions {
  let execute = false;
  let onlyRecentDays: number | null = null;
  let reportPath = "exports/zakup-link-repair-report.json";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--execute") execute = true;
    else if (arg === "--dry-run") execute = false;
    else if (arg === "--only-recent-days") {
      const val = Number(argv[++i]);
      if (!Number.isFinite(val) || val <= 0) throw new Error("--only-recent-days requires a positive integer");
      onlyRecentDays = Math.floor(val);
    } else if (arg === "--report") {
      reportPath = String(argv[++i] || "").trim() || reportPath;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { execute, onlyRecentDays, reportPath };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sinceDateIso(days: number): string {
  const ms = Date.now() - days * 24 * 3_600_000;
  return new Date(ms).toISOString().slice(0, 10);
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, run));
  return results;
}

interface PlanRepairAction {
  dealId: string;
  planNumber: string;
  oldPlanUrl: string;
  status: PlanLinkResolutionStatus | "org_only";
  reason: string;
  updates: Record<string, string>;
}

interface LotRepairAction {
  dealId: string;
  replacements: number;
  comments: string;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const webhook = process.env.BITRIX24_WEBHOOK_URL?.trim();
  if (!webhook) throw new Error("BITRIX24_WEBHOOK_URL is not configured in .env");

  const writer = new BitrixClient(webhook);
  const reader = new ReadOnlyBitrixClient(writer);

  const dateFilter = opts.onlyRecentDays ? { ">=DATE_CREATE": sinceDateIso(opts.onlyRecentDays) } : {};

  console.log(
    `[zakup-link-repair] start mode=${opts.execute ? "execute" : "dry-run"}` +
      (opts.onlyRecentDays ? ` onlyRecentDays=${opts.onlyRecentDays}` : " scope=all")
  );

  const planDeals = await reader.listAllBatched<Record<string, unknown>>("crm.deal.list", {
    filter: {
      CATEGORY_ID: PLAN_CATEGORIES,
      ORIGINATOR_ID: "scrape2lead-gz-plans",
      ...dateFilter
    },
    select: [
      "ID", "DATE_CREATE", "STAGE_SEMANTIC_ID", "CLOSED",
      "UF_CRM_PLAN_ID", "UF_CRM_6A436D5A3614C", "UF_CRM_6627AEBD7C2D2",
      "UF_CRM_PLAN_LINK", "UF_CRM_1782386571874_IU_XLS", "UF_CRM_1782386080157_IU_XLS",
      "UF_CRM_1782274598760", "UF_CRM_6A436D5A5700E"
    ],
    order: { ID: "ASC" }
  });

  const planCandidates = planDeals.filter((d) => {
    const primary = String(d.UF_CRM_PLAN_LINK || d.UF_CRM_1782386571874_IU_XLS || "").trim();
    const orgA = String(d.UF_CRM_1782274598760 || "").trim();
    const orgB = String(d.UF_CRM_6A436D5A5700E || "").trim();
    return (
      isRepairCandidatePlanUrl(primary) ||
      rewriteBrokenZakupOrgUrl(orgA) !== null ||
      rewriteBrokenZakupOrgUrl(orgB) !== null
    );
  });

  const statusCounts: Record<string, number> = {};
  const planResults = await mapConcurrent(planCandidates, CHECK_CONCURRENCY, async (d): Promise<PlanRepairAction | null> => {
    const dealId = String(d.ID ?? "").trim();
    const planNumber = String(d.UF_CRM_PLAN_ID || d.UF_CRM_6A436D5A3614C || "").trim();
    const customerBin = String(d.UF_CRM_6627AEBD7C2D2 || "").trim();
    const primaryUrl = String(d.UF_CRM_PLAN_LINK || d.UF_CRM_1782386571874_IU_XLS || "").trim();

    let resStatus: PlanLinkResolutionStatus | "org_only" = "org_only";
    let resReason = "broken org link only";
    let newPlanUrl: string | null = null;

    if (isRepairCandidatePlanUrl(primaryUrl)) {
      const resolution = await resolveLiveZakupPlanUrl(planNumber, {
        currentUrl: primaryUrl,
        customerBin
      });
      resStatus = resolution.status;
      resReason = resolution.reason;
      newPlanUrl = resolution.newUrl;
      statusCounts[resolution.status] = (statusCounts[resolution.status] ?? 0) + 1;
    }

    const updates = buildPlanLinkUpdateFields(
      {
        UF_CRM_PLAN_LINK: d.UF_CRM_PLAN_LINK as string | null,
        UF_CRM_1782386571874_IU_XLS: d.UF_CRM_1782386571874_IU_XLS as string | null,
        UF_CRM_1782386080157_IU_XLS: d.UF_CRM_1782386080157_IU_XLS as string | null,
        UF_CRM_1782274598760: d.UF_CRM_1782274598760 as string | null,
        UF_CRM_6A436D5A5700E: d.UF_CRM_6A436D5A5700E as string | null
      },
      newPlanUrl
    );

    if (Object.keys(updates).length === 0) return null;
    return {
      dealId,
      planNumber,
      oldPlanUrl: primaryUrl,
      status: resStatus,
      reason: resReason,
      updates
    };
  });

  const planActions = planResults.filter((item): item is PlanRepairAction => item !== null);

  const lotDeals = await reader.listAllBatched<Record<string, unknown>>("crm.deal.list", {
    filter: {
      CATEGORY_ID: LOT_CATEGORY,
      ORIGINATOR_ID: "scrape2lead-gz-lots",
      ...dateFilter
    },
    select: ["ID", "COMMENTS"],
    order: { ID: "ASC" }
  });

  const lotActions: LotRepairAction[] = [];
  for (const d of lotDeals) {
    const comments = String(d.COMMENTS ?? "");
    if (!comments.includes("zakup.gov.kz/")) continue;
    const rewritten = rewriteBrokenLotCommentUrls(comments);
    if (rewritten.replacements > 0 && rewritten.updated !== comments) {
      lotActions.push({
        dealId: String(d.ID ?? "").trim(),
        replacements: rewritten.replacements,
        comments: rewritten.updated
      });
    }
  }

  let plansUpdated = 0;
  let lotsUpdated = 0;
  const errors: Array<{ dealId: string; kind: "plan" | "lot"; message: string }> = [];

  if (opts.execute) {
    for (const action of planActions) {
      try {
        await writer.call("crm.deal.update", { id: action.dealId, fields: action.updates });
        plansUpdated += 1;
      } catch (err) {
        errors.push({
          dealId: action.dealId,
          kind: "plan",
          message: err instanceof Error ? err.message : String(err)
        });
      }
      await sleep(BITRIX_WRITE_PAUSE_MS);
    }

    for (const action of lotActions) {
      try {
        await writer.call("crm.deal.update", {
          id: action.dealId,
          fields: { COMMENTS: action.comments }
        });
        lotsUpdated += 1;
      } catch (err) {
        errors.push({
          dealId: action.dealId,
          kind: "lot",
          message: err instanceof Error ? err.message : String(err)
        });
      }
      await sleep(BITRIX_WRITE_PAUSE_MS);
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    mode: opts.execute ? "execute" : "dry-run",
    onlyRecentDays: opts.onlyRecentDays,
    scanned: {
      planDealsTotal: planDeals.length,
      planCandidates: planCandidates.length,
      lotDealsTotal: lotDeals.length
    },
    planResolutionBreakdown: statusCounts,
    planned: {
      planDealsToUpdate: planActions.length,
      lotDealsToUpdate: lotActions.length
    },
    applied: {
      plansUpdated,
      lotsUpdated,
      errors: errors.length
    },
    errors,
    samplePlanActions: planActions.slice(0, 25),
    sampleLotDealIds: lotActions.slice(0, 25).map((a) => a.dealId)
  };

  const resolvedReport = path.resolve(opts.reportPath);
  fs.mkdirSync(path.dirname(resolvedReport), { recursive: true });
  fs.writeFileSync(resolvedReport, JSON.stringify(report, null, 2), "utf8");

  console.log(
    `[zakup-link-repair] done mode=${report.mode} scannedPlans=${planDeals.length} candidates=${planCandidates.length} ` +
      `planUpdates=${planActions.length} (applied=${plansUpdated}) lotUpdates=${lotActions.length} (applied=${lotsUpdated}) ` +
      `errors=${errors.length} report=${opts.reportPath}`
  );
  console.log("[zakup-link-repair] breakdown:", JSON.stringify(statusCounts));

  if (errors.length > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error("[zakup-link-repair] fatal:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
