// Синхронизация остатков склада из ежедневного Excel-отчёта (чат «Финансовый отчет»)
// в Складской учёт Bitrix24 (товары + склады + проведение документов S/D).
//
// По умолчанию работает в режиме --dry-run (только чтение, ничего не меняет).
// Запись в Bitrix24 выполняется только при явном флаге --execute.
// В публичный лог не печатаются названия компаний, товаров и суммы (подробности только с --verbose-local).

import fs from "node:fs";
import path from "node:path";
import "dotenv/config";
import { BitrixClient } from "../src/bitrix/client.js";
import { classifyFinanceWorkbook } from "../src/bitrix/salesPult/finance/classifyWorkbook.js";
import { parseFinanceWorkbook, readFinanceWorkbook } from "../src/bitrix/salesPult/finance/parseReport.js";
import { BitrixCatalogGateway } from "../src/bitrix/stockSync/bitrixCatalogGateway.js";
import {
  DEFAULT_STOCK_SYNC_CONFIG_PATH,
  extractWebhookUserId,
  loadStockSyncConfig
} from "../src/bitrix/stockSync/config.js";
import { extractStockSnapshotFromWorkbook } from "../src/bitrix/stockSync/extract.js";
import { buildStockSyncPlan } from "../src/bitrix/stockSync/reconcile.js";
import { applyStockSyncPlan } from "../src/bitrix/stockSync/apply.js";

interface CliArgs {
  execute: boolean;
  allowLargeDrop: boolean;
  verboseLocal: boolean;
  configPath: string;
  filePath?: string;
  folderId?: number;
  responsibleId?: number;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    execute: false,
    allowLargeDrop: false,
    verboseLocal: false,
    configPath: DEFAULT_STOCK_SYNC_CONFIG_PATH
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--execute") args.execute = true;
    else if (a === "--allow-large-drop") args.allowLargeDrop = true;
    else if (a === "--verbose-local") args.verboseLocal = true;
    else if (a === "--config" && argv[i + 1]) args.configPath = argv[++i];
    else if (a === "--file" && argv[i + 1]) args.filePath = argv[++i];
    else if (a === "--folder-id" && argv[i + 1]) args.folderId = Number(argv[++i]);
    else if (a === "--responsible-id" && argv[i + 1]) args.responsibleId = Number(argv[++i]);
  }
  return args;
}

function readDefaultFinanceFolderId(): number {
  const pultCfgPath = path.resolve("config/sales-pult.json");
  if (!fs.existsSync(pultCfgPath)) {
    throw new Error("Не найден config/sales-pult.json и не передан --folder-id");
  }
  const parsed = JSON.parse(fs.readFileSync(pultCfgPath, "utf8")) as { finance?: { diskFolderId?: number } };
  const folderId = parsed.finance?.diskFolderId;
  if (!folderId) throw new Error("В config/sales-pult.json не задан finance.diskFolderId");
  return folderId;
}

async function loadLatestDailyWorkbookFromDisk(
  diskWebhookUrl: string,
  folderId: number
): Promise<{ buffer: Buffer; fileId: string }> {
  const client = new BitrixClient(diskWebhookUrl);
  const items: Array<Record<string, unknown>> = [];
  for (let start = 0; ; start += 50) {
    const res = await client.call("disk.folder.getchildren", { id: folderId, start });
    const batch = Array.isArray(res) ? (res as Record<string, unknown>[]) : [];
    items.push(...batch);
    if (batch.length < 50) break;
  }

  const xlsxFiles = items
    .filter((f) => f.TYPE === "file" && /\.xlsx$/i.test(String(f.NAME ?? "")))
    .sort(
      (a, b) =>
        Date.parse(String(b.CREATE_TIME ?? "")) - Date.parse(String(a.CREATE_TIME ?? "")) ||
        Number(b.ID) - Number(a.ID)
    );

  for (const f of xlsxFiles.slice(0, 15)) {
    const url = typeof f.DOWNLOAD_URL === "string" ? f.DOWNLOAD_URL : "";
    if (!url) continue;
    const res = await fetch(url);
    if (!res.ok) continue;
    const buffer = Buffer.from(await res.arrayBuffer());
    if (classifyFinanceWorkbook(buffer) === "daily") {
      return { buffer, fileId: String(f.ID) };
    }
  }
  throw new Error("В папке чата «Финансовый отчет» не найден ежедневный .xlsx-отчёт");
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const config = loadStockSyncConfig(args.configPath);

  const catalogWebhook = (
    process.env.BITRIX24_CATALOG_WEBHOOK_URL ||
    process.env.BITRIX24_WEBHOOK_URL ||
    ""
  ).trim();
  if (!catalogWebhook) {
    throw new Error("Не задан BITRIX24_CATALOG_WEBHOOK_URL (или BITRIX24_WEBHOOK_URL)");
  }

  let buffer: Buffer;
  let sourceFileId: string;
  if (args.filePath) {
    const resolved = path.resolve(args.filePath);
    buffer = fs.readFileSync(resolved);
    sourceFileId = `local-${path.basename(resolved)}`;
  } else {
    const diskWebhook = (process.env.BITRIX24_WEBHOOK_URL || catalogWebhook).trim();
    const folderId = args.folderId ?? readDefaultFinanceFolderId();
    const fetched = await loadLatestDailyWorkbookFromDisk(diskWebhook, folderId);
    buffer = fetched.buffer;
    sourceFileId = fetched.fileId;
  }

  const workbook = await readFinanceWorkbook(buffer);
  let dataDate = new Date().toISOString().slice(0, 10);
  try {
    const parsedReport = parseFinanceWorkbook(workbook);
    dataDate = parsedReport.dataDate;
  } catch {
    // Если передан отдельный файл только с ведомостью — используем текущую дату
  }

  const snapshot = extractStockSnapshotFromWorkbook(workbook, config, { sourceFileId, dataDate });
  const gateway = new BitrixCatalogGateway(catalogWebhook);
  const state = await gateway.readState(config.catalogId);
  const plan = buildStockSyncPlan(snapshot, state, config, { allowLargeDrop: args.allowLargeDrop });

  const responsibleId = args.responsibleId ?? extractWebhookUserId(catalogWebhook) ?? config.responsibleUserId;
  const result = await applyStockSyncPlan(plan, gateway, config, {
    dryRun: !args.execute,
    responsibleId
  });

  // Безопасная сводка (без имён компаний, товаров и сумм — подходит для публичных логов CI)
  const warningCounts: Record<string, number> = {};
  for (const w of result.warnings) {
    warningCounts[w.code] = (warningCounts[w.code] ?? 0) + 1;
  }

  console.log(
    JSON.stringify(
      {
        mode: result.dryRun ? "dry-run" : "execute",
        executed: result.executed,
        blocked: result.blocked,
        ...(result.blockReason ? { blockReason: result.blockReason } : {}),
        inventoryModeEnabled: state.inventoryModeEnabled,
        idempotencyKey: plan.idempotencyKey,
        stats: result.stats,
        applied: {
          createdStores: result.createdStoreIds.length,
          createdProducts: result.createdProductIds.length,
          renamedProducts: result.renamedProductIds.length,
          receiptDocs: result.receiptDocIds,
          writeOffDocs: result.writeOffDocIds,
          skippedDuplicateDocs: result.skippedDuplicateDocs.length
        },
        warningCounts
      },
      null,
      2
    )
  );

  if (args.verboseLocal) {
    console.log("\n[verbose-local] Планируемые склады к созданию:", plan.storesToCreate.map((s) => s.title));
    console.log("[verbose-local] Примеры новых товаров (до 10):", plan.productsToCreate.slice(0, 10).map((p) => p.name));
    console.log("[verbose-local] Предупреждения:", result.warnings);
  }

  if (result.blocked) {
    process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error(`[stock-sync] Ошибка: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
