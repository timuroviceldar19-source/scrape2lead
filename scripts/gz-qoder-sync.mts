/**
 * Permanent tested Qoder synchronizer CLI: Goszakup RK (zakup.gov.kz, system_id=1) → Bitrix24.
 *
 * Flags:
 *   --dry-run (default)      Preview plans, lots, and C43:NEW archives without writing to Bitrix24.
 *   --execute                Create new deals, companies/contacts, and silently archive expired C43:NEW deals.
 *   --plans-only             Run only plan sync (cat 9/41/29).
 *   --lots-only              Run only open lot sync (cat 43).
 *   --archive-expired        Explicitly enable archiving expired/terminal C43:NEW deals (default: true in full run).
 *   --no-archive-expired     Disable archiving.
 *   --report <path>          Write JSON report to the given path.
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { formatRussianSyncSummary, runGzQoderSync } from "../src/bitrix/gzQoderSync.js";

interface CliArgs {
  execute: boolean;
  plansOnly: boolean;
  lotsOnly: boolean;
  archiveExpired: boolean | null;
  reportPath: string | null;
}

function parseArgs(argv: string[]): CliArgs {
  let execute = false;
  let plansOnly = false;
  let lotsOnly = false;
  let archiveExpired: boolean | null = null;
  let reportPath: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--execute") execute = true;
    else if (arg === "--dry-run") execute = false;
    else if (arg === "--plans-only") plansOnly = true;
    else if (arg === "--lots-only") lotsOnly = true;
    else if (arg === "--archive-expired") archiveExpired = true;
    else if (arg === "--no-archive-expired") archiveExpired = false;
    else if (arg === "--report") {
      const value = argv[++i];
      if (!value) throw new Error("--report requires a file path");
      reportPath = value;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  if (plansOnly && lotsOnly) {
    throw new Error("--plans-only and --lots-only cannot be combined");
  }
  return { execute, plansOnly, lotsOnly, archiveExpired, reportPath };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const webhookUrl = process.env.BITRIX24_WEBHOOK_URL?.trim();
  if (!webhookUrl) {
    throw new Error("BITRIX24_WEBHOOK_URL is required");
  }
  const goszakupToken = process.env.GOSZAKUP_TOKEN?.trim() || null;
  const planAssignedById = Number.parseInt(process.env.BITRIX24_ASSIGNED_BY_ID ?? "", 10);

  const report = await runGzQoderSync({
    webhookUrl,
    goszakupToken,
    execute: args.execute,
    plansOnly: args.plansOnly,
    lotsOnly: args.lotsOnly,
    archiveExpired: args.archiveExpired ?? (!args.plansOnly),
    planAssignedById: Number.isFinite(planAssignedById) ? planAssignedById : undefined
  });

  if (args.reportPath) {
    fs.mkdirSync(path.dirname(path.resolve(args.reportPath)), { recursive: true });
    fs.writeFileSync(args.reportPath, JSON.stringify(report, null, 2));
  }

  console.log("\n" + formatRussianSyncSummary(report));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
