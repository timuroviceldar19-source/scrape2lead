import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { BitrixClient } from "../src/bitrix/client.js";
import {
  DEFAULT_GZ_OUTCOMES_CONFIG_PATH,
  loadGzItemFamilies,
  syncPlanLotLinks,
  withPlanLotLinkLock,
  type PlanLotSyncReport
} from "../src/bitrix/gzLotSync.js";

dotenv.config();

const DEFAULT_REPORT_PATH = "exports/gz-plan-lot-links-report.json";

interface CliArgs {
  execute: boolean;
  withComments: boolean;
  allowHeuristic: boolean;
  limit: number | null;
  offset: number;
  onlyRecentDays: number | null;
  reportPath: string;
  configPath: string;
  checkStatusDriftForMatched: boolean;
  webhookUrl: string | null;
  goszakupToken: string | null;
}

function parsePositiveInt(value: string | undefined, flag: string): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    throw new Error(`Invalid value for ${flag}: expected positive integer, got "${value ?? ""}"`);
  }
  return parsed;
}

function parseNonNegativeInt(value: string | undefined, flag: string): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid value for ${flag}: expected non-negative integer, got "${value ?? ""}"`);
  }
  return parsed;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    execute: false,
    withComments: false,
    allowHeuristic: false,
    limit: null,
    offset: 0,
    onlyRecentDays: null,
    reportPath: DEFAULT_REPORT_PATH,
    configPath: DEFAULT_GZ_OUTCOMES_CONFIG_PATH,
    checkStatusDriftForMatched: true,
    webhookUrl: (process.env.BITRIX24_WEBHOOK_URL ?? process.env.BITRIX_WEBHOOK_URL ?? "").trim() || null,
    goszakupToken: process.env.GOSZAKUP_TOKEN?.trim() || null
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--execute") args.execute = true;
    else if (arg === "--dry-run") args.execute = false;
    else if (arg === "--with-comments") args.withComments = true;
    else if (arg === "--no-comments") args.withComments = false;
    else if (arg === "--allow-heuristic") args.allowHeuristic = true;
    else if (arg === "--limit") args.limit = parsePositiveInt(argv[++i], "--limit");
    else if (arg === "--offset") args.offset = parseNonNegativeInt(argv[++i], "--offset");
    else if (arg === "--only-recent-days") args.onlyRecentDays = parsePositiveInt(argv[++i], "--only-recent-days");
    else if (arg === "--report") args.reportPath = argv[++i] ?? args.reportPath;
    else if (arg === "--config") args.configPath = argv[++i] ?? args.configPath;
    else if (arg === "--no-drift-check") args.checkStatusDriftForMatched = false;
  }

  return args;
}

function writeReport(reportPath: string, report: PlanLotSyncReport): void {
  const resolved = path.resolve(reportPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

function printSummary(report: PlanLotSyncReport, reportPath: string): void {
  const t = report.totals;
  console.log(
    `[plan-lot] done mode=${report.mode} plans=${t.plansLoaded} (canonical=${t.plansCanonical}, dupGroups=${t.duplicateGroups}, excludedLots=${t.excludedLotDealsInPlans})`
  );
  console.log(
    `[plan-lot] lots loaded=${t.lotsLoaded} processed=${t.lotsProcessed} | tier1=${t.tier1} tier2=${t.tier2} tier3=${t.tier3} tier4_advisory=${t.tier4Advisory} tier4_written=${t.tier4Written} unmatched=${t.unmatched}`
  );
  console.log(
    `[plan-lot] crm updates: lots=${t.lotsUpdated}/${t.lotsToUpdate} plans=${t.plansUpdated}/${t.plansToUpdate} scalar_plan_fields=${t.scalarPlanFieldsWritten} verify_retried=${t.verifyRetried} verify_failed=${t.verifyFailed}`
  );
  console.log(
    `[plan-lot] comments: posted=${t.commentsPosted} skipped_closed=${t.commentsSkippedClosed} skipped_dup=${t.commentsSkippedDuplicate} | status_drift=${t.statusDriftCount} errors=${t.errors}`
  );
  console.log(`[plan-lot] report saved: ${reportPath}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.webhookUrl) {
    throw new Error("BITRIX24_WEBHOOK_URL is required");
  }
  if (!args.goszakupToken) {
    console.warn("[plan-lot] GOSZAKUP_TOKEN is not set: Tier 2/3 OWS GraphQL lookups will be skipped");
  }

  const itemFamilies = loadGzItemFamilies(args.configPath);
  const client = new BitrixClient(args.webhookUrl, { requestDelayMs: 450 });

  console.log(
    `[plan-lot] start mode=${args.execute ? "execute" : "dry-run"} withComments=${args.withComments} allowHeuristic=${args.allowHeuristic} recentDays=${args.onlyRecentDays ?? "all"} limit=${args.limit ?? "all"} offset=${args.offset}`
  );

  const run = () => syncPlanLotLinks(client, {
    execute: args.execute,
    withComments: args.withComments,
    allowHeuristic: args.allowHeuristic,
    limit: args.limit,
    offset: args.offset,
    onlyRecentDays: args.onlyRecentDays,
    token: args.goszakupToken,
    itemFamilies,
    checkStatusDriftForMatched: args.checkStatusDriftForMatched,
    onLog: (message) => console.log(message)
  });

  const report = args.execute ? await withPlanLotLinkLock(run) : await run();
  writeReport(args.reportPath, report);
  printSummary(report, args.reportPath);

  if (report.totals.errors > 0 || report.totals.verifyFailed > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
