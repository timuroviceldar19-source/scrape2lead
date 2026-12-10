// Сборка каталога складов поставщиков из папки чата «Прайс» в Bitrix24:
//   npm run bitrix:suppliers
//   npx tsx scripts/suppliers-build.mts --out-dir exports/sales-pult --folder-id 83963
//
// В лог выводятся только обезличенные счётчики (без цен и названий позиций).

import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { BitrixClient } from "../src/bitrix/client.js";
import { ReadOnlyBitrixClient } from "../src/bitrix/reporting/readOnlyClient.js";
import { DEFAULT_SUPPLIERS_FOLDER_ID, loadSuppliersCatalog } from "../src/bitrix/suppliers/load.js";
import { renderSuppliersHtml } from "../src/bitrix/suppliers/renderPage.js";

interface CliArgs {
  outDir: string;
  folderId?: number;
  usdRate?: number;
  configPath: string;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    outDir: "exports/sales-pult",
    configPath: "config/sales-pult.json"
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--out-dir" && argv[i + 1]) args.outDir = argv[++i];
    else if (token === "--folder-id" && argv[i + 1]) args.folderId = Number(argv[++i]);
    else if (token === "--usd-rate" && argv[i + 1]) args.usdRate = Number(argv[++i]);
    else if (token === "--config" && argv[i + 1]) args.configPath = argv[++i];
  }
  return args;
}

interface MinimalPultConfig {
  portal?: string;
  suppliers?: { diskFolderId?: number };
}

function readPultConfig(configPath: string): MinimalPultConfig {
  const resolved = path.resolve(configPath);
  if (!fs.existsSync(resolved)) return {};
  return JSON.parse(fs.readFileSync(resolved, "utf8")) as MinimalPultConfig;
}

export async function runSuppliersBuild(argv = process.argv.slice(2)): Promise<void> {
  const args = parseArgs(argv);
  const webhookUrl = process.env.BITRIX24_WEBHOOK_URL?.trim();
  if (!webhookUrl) {
    throw new Error("Не задан BITRIX24_WEBHOOK_URL (нужен для чтения папки прайсов в Bitrix24)");
  }

  const config = readPultConfig(args.configPath);
  const folderId = args.folderId ?? config.suppliers?.diskFolderId ?? DEFAULT_SUPPLIERS_FOLDER_ID;

  const client = new BitrixClient(webhookUrl);
  const reader = new ReadOnlyBitrixClient(client);

  const payload = await loadSuppliersCatalog({
    reader,
    folderId,
    usdKztRate: args.usdRate,
    portal: config.portal
  });

  const outDir = path.resolve(args.outDir);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "suppliers.json"), JSON.stringify(payload), "utf8");
  fs.writeFileSync(path.join(outDir, "suppliers.html"), renderSuppliersHtml(payload), "utf8");

  const okFeeds = payload.feeds.filter((f) => f.status === "ok").length;
  const errFeeds = payload.feeds.filter((f) => f.status === "error").length;
  const counts = Object.entries(payload.countsByCategory)
    .map(([k, v]) => `${k}=${v}`)
    .join(" ");

  console.log(
    `[Поставщики] Готово: feeds=${payload.feeds.length} (ok=${okFeeds}, err=${errFeeds}), offers=${payload.totalOffers}, usd=${payload.usdKztRate}, ${counts}`
  );
  for (const feed of payload.feeds) {
    const note = feed.message ? ` (${feed.message})` : "";
    console.log(`  - ${feed.supplier}: ${feed.offerCount} поз. [${feed.status}]${note}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSuppliersBuild().catch((err: unknown) => {
    console.error(`[Поставщики] Ошибка сборки: ${(err as Error).message}`);
    process.exit(1);
  });
}
