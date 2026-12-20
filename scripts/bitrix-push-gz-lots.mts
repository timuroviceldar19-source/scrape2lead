import dotenv from "dotenv";
import ExcelJS from "exceljs";
import { chromium, type Browser, type Page } from "playwright";
import { gzPortalLaunchOptions } from "../src/kz/gzPortalTls.js";
import { parseAnnounceCustomer, type AnnounceCustomer } from "../src/kz/goszakupAnnounceCustomer.js";
import { fetchLotBidWindow, type LotBidWindow } from "../src/kz/goszakupLotWindow.js";
import { bidWindowComment, bidWindowFields, isBidWindowClosed, isPlaceholderWindow } from "../src/bitrix/gzLotDates.js";
import { BitrixClient as CoreBitrixClient } from "../src/bitrix/client.js";
import {
  buildLotTitle,
  LOT_CONTEST_NUMBER_FIELD,
  LOT_CUSTOMER_FIELD,
  LOT_METHOD_FIELD,
  LOT_NAME_FIELD,
  LOT_QUANTITY_FIELD,
  LOT_STATUS_FIELD,
  LOT_TENDER_NUMBER_FIELD,
  LOT_TENDER_URL_FIELD
} from "../src/bitrix/gzLotFields.js";
import {
  DEFAULT_GZ_OUTCOMES_CONFIG_PATH,
  LOT_EXISTING_DEAL_FIELDS,
  evaluateLotDealUpdate,
  hasBidWindowInComment,
  isPlanLotLinkEnabled,
  loadGzItemFamilies,
  syncOpenLotDeals,
  syncPlanLotLinks,
  withPlanLotLinkLock,
  type ExistingLotDeal
} from "../src/bitrix/gzLotSync.js";
import {
  checkGzQuantityRules,
  DEFAULT_GZ_QUANTITY_RULES_PATH,
  loadGzQuantityRules
} from "../src/bitrix/gzQuantityRules.js";
import {
  callBitrixBatch,
  chunkBatchCommands,
  type BitrixBatchCommand
} from "../src/bitrix/batch.js";

dotenv.config();

const DEFAULT_INPUT = "exports/gz-lots-latest.xlsx";
const DEFAULT_CATEGORY_ID = 43;
const DEFAULT_STAGE_ID = "C43:NEW";
const DEFAULT_ASSIGNED_BY_ID = 2301;
const ORIGINATOR_ID = "scrape2lead-gz-lots";
const COMPANY_BIN_FIELD = "UF_CRM_666171B20E9E3";
const COMPANY_NAME_FIELD = "UF_CRM_666171B204419";
const DEFAULT_DELAY_MS = 1500;
const PAGE_TIMEOUT_MS = 60_000;

interface CliArgs {
  inputPath: string;
  execute: boolean;
  limit: number | null;
  categoryId: number;
  stageId: string;
  assignedById: number | null;
  webhookUrl: string | null;
  enrichCompany: boolean;
  delayMs: number;
  syncOpen: boolean;
  linkPlans: boolean;
  quantityRulesPath: string;
}

interface GzLotRow {
  rowNumber: number;
  query: string;
  month: string;
  lotNumber: string;
  lotName: string;
  announceNumber: string;
  announceName: string;
  customer: string;
  quantity: string;
  amount: string;
  method: string;
  status: string;
  lotUrl: string;
  announceUrl: string;
  customerUrl: string;
}

type ExistingDeal = ExistingLotDeal;

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    inputPath: DEFAULT_INPUT,
    execute: false,
    limit: null,
    categoryId: DEFAULT_CATEGORY_ID,
    stageId: DEFAULT_STAGE_ID,
    assignedById: parseOptionalInt(process.env.BITRIX24_ASSIGNED_BY_ID) ?? DEFAULT_ASSIGNED_BY_ID,
    webhookUrl: process.env.BITRIX24_WEBHOOK_URL?.trim() || null,
    enrichCompany: true,
    delayMs: DEFAULT_DELAY_MS,
    syncOpen: false,
    linkPlans: false,
    quantityRulesPath: DEFAULT_GZ_QUANTITY_RULES_PATH
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--input") args.inputPath = argv[++i] ?? args.inputPath;
    else if (arg === "--execute") args.execute = true;
    else if (arg === "--limit") args.limit = parseOptionalInt(argv[++i]);
    else if (arg === "--category-id") args.categoryId = Number(argv[++i]);
    else if (arg === "--stage-id") args.stageId = argv[++i] ?? args.stageId;
    else if (arg === "--assigned-by-id") args.assignedById = parseOptionalInt(argv[++i]);
    else if (arg === "--webhook-url") args.webhookUrl = argv[++i]?.trim() || null;
    else if (arg === "--no-company") args.enrichCompany = false;
    else if (arg === "--delay-ms") args.delayMs = Number(argv[++i]);
    else if (arg === "--sync-open") args.syncOpen = true;
    else if (arg === "--link-plans") args.linkPlans = true;
    else if (arg === "--quantity-rules") args.quantityRulesPath = argv[++i] ?? DEFAULT_GZ_QUANTITY_RULES_PATH;
  }

  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.webhookUrl) throw new Error("BITRIX24_WEBHOOK_URL is required");

  const client = new BitrixClient(args.webhookUrl);
  const goszakupToken = process.env.GOSZAKUP_TOKEN?.trim() || null;
  if (!goszakupToken) console.warn("GOSZAKUP_TOKEN не задан: сроки приёма заявок в новые сделки не попадут");
  const quantityRules = loadGzQuantityRules(args.quantityRulesPath);
  const allRows = await readGzLotRows(args.inputPath);
  const rows = args.limit ? allRows.slice(0, args.limit) : allRows;

  console.log(`bitrix gz lots: mode=${args.execute ? "execute" : "dry-run"} cat=${args.categoryId} stage=${args.stageId} enrich_company=${args.enrichCompany}`);
  console.log(`input=${args.inputPath} rows_total=${allRows.length} rows_checked=${rows.length}`);

  const resolver = args.enrichCompany ? new CustomerResolver(args.delayMs) : null;
  const stats = { created: 0, updated: 0, companyLinked: 0, existing: 0, skipped: 0, filtered: 0, failed: 0, binMissing: 0 };
  const newlyCreatedDealIds = new Set<string>();
  const touchedLotDealIds = new Set<string>();

  // Batch the existing-deal lookups (1 crm.deal.list per row → 50 per request)
  // before the sequential enrichment loop. Company/browser enrichment and the
  // create/link flow stay per-row and untouched.
  const existingDeals = await resolveLotExistingDeals(client, args.webhookUrl, rows);

  try {
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const row = rows[rowIndex];
      const issues = validateRequired(row);
      if (issues.length > 0) {
        stats.skipped += 1;
        console.warn(`[skipped] row ${row.rowNumber} ${row.lotNumber || "?"}: ${issues.join("; ")}`);
        continue;
      }

      // Правила количества касаются только новых сделок: заведённые карточки обновляются как раньше.
      if (!existingDeals[rowIndex]) {
        const quantity = checkGzQuantityRules({ truCode: lotTruCode(row), name: row.lotName, quantity: row.quantity, amount: row.amount }, quantityRules);
        if (quantity.warning) console.warn(`[quantity-warning] ${originId(row)}: ${quantity.warning}`);
        if (!quantity.allowed) {
          stats.filtered += 1;
          console.log(`[filtered] ${originId(row)}: ${quantity.reason} | ${buildTitle(row)}`);
          continue;
        }
      }

      const dealOriginId = originId(row);
      try {
        const customer = resolver ? await resolver.resolve(row.announceUrl) : null;
        if (resolver && !customer) {
          stats.binMissing += 1;
          console.warn(`[bin-missing] ${dealOriginId}: no organizer BIN on ${row.announceUrl || "-"}`);
        }

        const existingDeal = existingDeals[rowIndex];
        const companyId = customer ? await resolveCompanyId(client, customer, args, args.execute) : null;

        if (existingDeal) {
          touchedLotDealIds.add(existingDeal.ID);
          const evalInitial = evaluateLotDealUpdate(existingDeal, row, null, companyId);
          let bidWindow: LotBidWindow | null = null;
          if (
            evalInitial.action === "update" ||
            isPlaceholderWindow(existingDeal) ||
            !hasBidWindowInComment(existingDeal.COMMENTS) ||
            (row.status && (existingDeal.UF_CRM_6627AEBD85B4D || "").trim() !== row.status.trim())
          ) {
            bidWindow = await lookupBidWindow(row.lotNumber, goszakupToken, row.announceUrl);
          }
          const finalEval = evaluateLotDealUpdate(existingDeal, row, bidWindow, companyId);

          if (finalEval.action === "update" && finalEval.updateFields) {
            if (args.execute) {
              await client.updateDeal(existingDeal.ID, finalEval.updateFields);
              stats.updated += 1;
              if (finalEval.updateFields.COMPANY_ID) stats.companyLinked += 1;
              console.log(`[updated] ${dealOriginId} -> deal ${existingDeal.ID}: ${finalEval.reasons.join(", ")}`);
            } else {
              console.log(`[dry-run] update ${dealOriginId} -> deal ${existingDeal.ID}: ${finalEval.reasons.join(", ")} | ${JSON.stringify(finalEval.updateFields)}`);
            }
          } else if (finalEval.action === "link_company") {
            if (companyId && args.execute) {
              await client.updateDeal(existingDeal.ID, { COMPANY_ID: companyId });
              stats.companyLinked += 1;
              console.log(`[linked] ${dealOriginId} -> deal ${existingDeal.ID} company ${companyId}`);
            } else {
              console.log(`[dry-run] link ${dealOriginId} -> deal ${existingDeal.ID} company ${companyId}`);
            }
          } else {
            stats.existing += 1;
            console.log(`[existing] ${dealOriginId} -> deal ${existingDeal.ID}${companyId ? ` company ${companyId}` : ""}`);
          }
          continue;
        }

        const bidWindow = await lookupBidWindow(row.lotNumber, goszakupToken, row.announceUrl);
        // Новую сделку по лоту с закончившимся приёмом не заводим: продавать там уже нечего.
        if (isBidWindowClosed(bidWindow)) {
          stats.filtered += 1;
          console.log(`[filtered] ${dealOriginId}: приём заявок закончился (${bidWindowComment(bidWindow)}) | ${buildTitle(row)}`);
          continue;
        }

        if (!args.execute) {
          console.log(`[dry-run] create ${dealOriginId}${customer ? ` bin=${customer.bin}` : ""} | ${bidWindowComment(bidWindow) ?? "срок приёма заявок не найден"} | ${buildTitle(row)}`);
          continue;
        }

        const dealId = await client.addDeal(buildDealFields(row, args, companyId, bidWindow));
        stats.created += 1;
        newlyCreatedDealIds.add(dealId);
        touchedLotDealIds.add(dealId);
        if (companyId) stats.companyLinked += 1;
        console.log(`[created] ${dealOriginId} -> deal ${dealId}${companyId ? ` company ${companyId}` : ""}`);
      } catch (error) {
        stats.failed += 1;
        console.error(`[failed] ${dealOriginId}: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    }
  } finally {
    if (resolver) await resolver.close();
  }

  if (args.syncOpen) {
    const todayAlmaty = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10);
    const knownLotNumbers = new Set(rows.map((r) => r.lotNumber));
    const syncStats = await syncOpenLotDeals(client, {
      token: goszakupToken,
      execute: args.execute,
      todayAlmaty,
      knownLotNumbers
    });
    stats.updated += syncStats.updated;
  }

  // Incremental Plan↔Lot linking (single-writer guarded, does NOT skip closeDay > todayAlmaty).
  if (args.execute && isPlanLotLinkEnabled(process.env, args.linkPlans) && touchedLotDealIds.size > 0) {
    try {
      const linkClient = new CoreBitrixClient(args.webhookUrl, { requestDelayMs: 450 });
      const itemFamilies = loadGzItemFamilies(DEFAULT_GZ_OUTCOMES_CONFIG_PATH);
      const linkReport = await withPlanLotLinkLock(() =>
        syncPlanLotLinks(linkClient, {
          execute: true,
          withComments: newlyCreatedDealIds.size > 0,
          commentOnlyForLotIds: newlyCreatedDealIds,
          targetLotIds: touchedLotDealIds,
          token: goszakupToken,
          itemFamilies,
          requireEnabledEnv: true,
          explicitEnableFlag: args.linkPlans,
          onLog: (message) => console.log(message)
        })
      );
      const t = linkReport.totals;
      console.log(
        `[plan-lot] incremental lots=${t.lotsUpdated}/${t.lotsToUpdate} plans=${t.plansUpdated}/${t.plansToUpdate} comments=${t.commentsPosted} errors=${t.errors}`
      );
      if (t.errors > 0 || t.verifyFailed > 0) process.exitCode = 1;
    } catch (error) {
      console.error(`[plan-lot] failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }

  console.log(
    `done: created=${stats.created} updated=${stats.updated} company_linked=${stats.companyLinked} existing=${stats.existing} filtered=${stats.filtered} skipped=${stats.skipped} bin_missing=${stats.binMissing} failed=${stats.failed}`
  );
}

/**
 * Batches existing-deal lookups for all valid rows. Rows whose batch command
 * fails fall back to the original per-row findDeal, so the classification and
 * counters are identical to the sequential path. Invalid rows are left null
 * (the loop skips them before the value is read) and never enrich anything.
 */
async function resolveLotExistingDeals(
  client: BitrixClient,
  webhookUrl: string,
  rows: GzLotRow[]
): Promise<Array<ExistingDeal | null>> {
  const existing: Array<ExistingDeal | null> = rows.map(() => null);
  const needsSequential = new Set<number>();

  const entries: Array<{ index: number; command: BitrixBatchCommand }> = [];
  for (let index = 0; index < rows.length; index++) {
    if (validateRequired(rows[index]).length > 0) continue;
    entries.push({
      index,
      command: {
        key: `lot_find_${index}`,
        method: "crm.deal.list",
        params: {
          filter: { ORIGINATOR_ID, ORIGIN_ID: originId(rows[index]) },
          select: [...LOT_EXISTING_DEAL_FIELDS]
        }
      }
    });
  }

  for (const chunk of chunkBatchCommands(entries)) {
    let results;
    try {
      results = await callBitrixBatch(webhookUrl, chunk.map((entry) => entry.command));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[batch] ${chunk.length} lot lookups failed, falling back to sequential: ${message}`);
      for (const entry of chunk) needsSequential.add(entry.index);
      continue;
    }
    for (const entry of chunk) {
      const outcome = results.get(entry.command.key);
      if (!outcome || outcome.error) {
        needsSequential.add(entry.index);
        continue;
      }
      const deals = Array.isArray(outcome.result) ? outcome.result as Array<Record<string, unknown>> : [];
      existing[entry.index] = mapLotExistingDeal(deals[0]);
    }
  }

  for (const index of needsSequential) {
    existing[index] = await client.findDeal(ORIGINATOR_ID, originId(rows[index]));
  }

  return existing;
}

function mapLotExistingDeal(first: Record<string, unknown> | undefined): ExistingDeal | null {
  if (!first?.ID) return null;
  return {
    ID: String(first.ID),
    COMPANY_ID: first.COMPANY_ID != null ? String(first.COMPANY_ID) : null,
    STAGE_SEMANTIC_ID: first.STAGE_SEMANTIC_ID != null ? String(first.STAGE_SEMANTIC_ID) : null,
    CLOSED: first.CLOSED != null ? String(first.CLOSED) : null,
    DATE_CREATE: first.DATE_CREATE != null ? String(first.DATE_CREATE) : null,
    BEGINDATE: first.BEGINDATE != null ? String(first.BEGINDATE) : null,
    CLOSEDATE: first.CLOSEDATE != null ? String(first.CLOSEDATE) : null,
    COMMENTS: first.COMMENTS != null ? String(first.COMMENTS) : null,
    UF_CRM_6627AEBD85B4D: first.UF_CRM_6627AEBD85B4D != null ? String(first.UF_CRM_6627AEBD85B4D) : null
  };
}

async function resolveCompanyId(
  client: BitrixClient,
  customer: AnnounceCustomer,
  args: CliArgs,
  execute: boolean
): Promise<string | null> {
  const byBin = await client.findCompanyByBin(customer.bin);
  if (byBin) return byBin;

  const companyOriginId = `gz-company:${customer.bin}`;
  const byOrigin = await client.findCompanyByOrigin(companyOriginId);
  if (byOrigin) return byOrigin;

  if (!execute) return null;
  return client.addCompany(buildCompanyFields(customer, companyOriginId, args.assignedById));
}

class CustomerResolver {
  private browser: Browser | null = null;
  private page: Page | null = null;
  private readonly cache = new Map<string, AnnounceCustomer | null>();

  constructor(private readonly delayMs: number) {}

  async resolve(announceUrl: string): Promise<AnnounceCustomer | null> {
    if (!isHttpUrl(announceUrl)) return null;
    if (this.cache.has(announceUrl)) return this.cache.get(announceUrl) ?? null;

    const page = await this.ensurePage();
    let result: AnnounceCustomer | null = null;
    try {
      await page.goto(announceUrl, { waitUntil: "domcontentloaded", timeout: PAGE_TIMEOUT_MS });
      await page.waitForTimeout(this.delayMs);
      result = parseAnnounceCustomer(await page.content());
    } catch (error) {
      console.warn(`customer resolve failed for ${announceUrl}: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.cache.set(announceUrl, result);
    return result;
  }

  private async ensurePage(): Promise<Page> {
    if (this.page) return this.page;
    this.browser = await chromium.launch(gzPortalLaunchOptions({ headless: true }));
    const context = await this.browser.newContext({ locale: "ru-RU", viewport: { width: 1400, height: 900 } });
    this.page = await context.newPage();
    return this.page;
  }

  async close(): Promise<void> {
    await this.browser?.close();
  }
}

class BitrixClient {
  private readonly baseUrl: string;

  constructor(webhookUrl: string) {
    this.baseUrl = webhookUrl.replace(/\/+$/, "");
  }

  async findDeal(originatorId: string, dealOriginId: string): Promise<ExistingDeal | null> {
    const result = await this.call("crm.deal.list", {
      filter: { ORIGINATOR_ID: originatorId, ORIGIN_ID: dealOriginId },
      select: [...LOT_EXISTING_DEAL_FIELDS]
    });
    const rows = Array.isArray(result) ? result as Array<Record<string, unknown>> : [];
    return mapLotExistingDeal(rows[0]);
  }

  async listAllBatched<T extends Record<string, unknown>>(
    method: string,
    params: Record<string, unknown>
  ): Promise<T[]> {
    const all: T[] = [];
    let start = 0;
    while (true) {
      const response = await fetch(`${this.baseUrl}/${method}.json`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...params, start })
      });
      const payload = await response.json() as { result?: T[]; next?: number; error?: string; error_description?: string };
      if (!response.ok || payload.error) {
        throw new Error(payload.error_description || payload.error || `HTTP ${response.status}`);
      }
      const items = Array.isArray(payload.result) ? payload.result : [];
      all.push(...items);
      if (!payload.next || items.length === 0) break;
      start = payload.next;
    }
    return all;
  }

  async findCompanyByBin(bin: string): Promise<string | null> {
    const normalized = normalizeBin(bin);
    if (!normalized) return null;
    const result = await this.call("crm.company.list", {
      filter: { [COMPANY_BIN_FIELD]: normalized },
      select: ["ID"]
    });
    const rows = Array.isArray(result) ? result as Array<{ ID?: string | number }> : [];
    return rows[0]?.ID ? String(rows[0].ID) : null;
  }

  async findCompanyByOrigin(companyOriginId: string): Promise<string | null> {
    const result = await this.call("crm.company.list", {
      filter: { ORIGINATOR_ID, ORIGIN_ID: companyOriginId },
      select: ["ID"]
    });
    const rows = Array.isArray(result) ? result as Array<{ ID?: string | number }> : [];
    return rows[0]?.ID ? String(rows[0].ID) : null;
  }

  async addCompany(fields: Record<string, unknown>): Promise<string> {
    const result = await this.call("crm.company.add", { fields, params: { REGISTER_SONET_EVENT: "Y" } });
    return String(result);
  }

  async addDeal(fields: Record<string, unknown>): Promise<string> {
    const result = await this.call("crm.deal.add", { fields, params: { REGISTER_SONET_EVENT: "Y" } });
    return String(result);
  }

  async updateDeal(id: string, fields: Record<string, unknown>): Promise<void> {
    await this.call("crm.deal.update", { id, fields });
  }

  private async call(method: string, body: unknown): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}/${method}.json`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const payload = await response.json() as { result: unknown; error?: string; error_description?: string };
    if (!response.ok || payload.error) {
      throw new Error(payload.error_description || payload.error || `HTTP ${response.status}`);
    }
    return payload.result;
  }
}

async function readGzLotRows(inputPath: string): Promise<GzLotRow[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(inputPath);
  const worksheet = workbook.worksheets[0];
  if (!worksheet) throw new Error(`No worksheet found in ${inputPath}`);

  const rows: GzLotRow[] = [];
  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const cell = (i: number) => cellText(row.getCell(i));
    const lotNumber = cell(3);
    if (!lotNumber) return;
    rows.push({
      rowNumber,
      query: cell(1),
      month: cell(2),
      lotNumber,
      lotName: cell(4),
      announceNumber: cell(5),
      announceName: cell(6),
      customer: cell(7),
      quantity: cell(8),
      amount: cell(9),
      method: cell(10),
      status: cell(11),
      lotUrl: cell(12),
      announceUrl: cell(13),
      customerUrl: cell(14)
    });
  });
  return rows;
}

function buildCompanyFields(customer: AnnounceCustomer, companyOriginId: string, assignedById: number | null): Record<string, unknown> {
  return stripUndefined({
    TITLE: customer.name || customer.bin,
    ASSIGNED_BY_ID: assignedById ?? undefined,
    SOURCE_ID: "WEB",
    SOURCE_DESCRIPTION: "scrape2lead gz lots search",
    ORIGINATOR_ID,
    ORIGIN_ID: companyOriginId,
    COMMENTS: `БИН: ${customer.bin}\nЮр. адрес: ${customer.legalAddress || "-"}`,
    [COMPANY_BIN_FIELD]: customer.bin,
    [COMPANY_NAME_FIELD]: customer.name || undefined
  });
}

/**
 * Срок приёма заявок берём из реестра по номеру лота: в выгрузке с портала его нет, а без него Bitrix сам
 * ставит `BEGINDATE` = день создания и `CLOSEDATE` = +7 дней, и менеджеры принимают это за срок закупки.
 * Реестр не ответил — сделку всё равно создаём, сроки подставит следующая правка.
 */
async function lookupBidWindow(lotNumber: string, token: string | null, announceUrl: string): Promise<LotBidWindow | null> {
  try {
    const announcementId = Number(/\/announce\/(?:index|view)\/(\d+)/.exec(announceUrl)?.[1]) || null;
    return await fetchLotBidWindow(lotNumber, { token, announcementId });
  } catch (error) {
    console.warn(`[dates-missing] gz-lot:${lotNumber}: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

function buildDealFields(row: GzLotRow, args: CliArgs, companyId: string | null, bidWindow: LotBidWindow | null): Record<string, unknown> {
  return stripUndefined({
    ...bidWindowFields(bidWindow),
    TITLE: buildTitle(row),
    TYPE_ID: "SALE",
    CATEGORY_ID: args.categoryId,
    STAGE_ID: args.stageId,
    ASSIGNED_BY_ID: args.assignedById ?? undefined,
    COMPANY_ID: companyId ?? undefined,
    CURRENCY_ID: "KZT",
    OPPORTUNITY: parseMoney(row.amount),
    SOURCE_ID: "WEB",
    SOURCE_DESCRIPTION: "scrape2lead gz lots search (Опубликован)",
    ORIGINATOR_ID,
    ORIGIN_ID: originId(row),
    COMMENTS: buildComments(row, bidWindow),
    [LOT_TENDER_NUMBER_FIELD]: row.announceNumber || undefined,
    [LOT_CONTEST_NUMBER_FIELD]: row.announceNumber || undefined,
    [LOT_TENDER_URL_FIELD]: row.announceUrl || undefined,
    [LOT_METHOD_FIELD]: row.method || undefined,
    [LOT_NAME_FIELD]: row.lotName || undefined,
    [LOT_QUANTITY_FIELD]: row.quantity || undefined,
    [LOT_CUSTOMER_FIELD]: row.customer || undefined,
    [LOT_STATUS_FIELD]: row.status || undefined
  });
}

function buildComments(row: GzLotRow, bidWindow: LotBidWindow | null): string {
  return [
    `GZ лот: ${row.lotNumber} (${row.lotName})`,
    bidWindowComment(bidWindow),
    `Объявление: ${row.announceNumber} — ${row.announceName}`,
    `Заказчик: ${row.customer}`,
    `Способ закупки: ${row.method}`,
    `Статус: ${row.status}`,
    `Количество: ${row.quantity}`,
    `Сумма: ${row.amount} KZT`,
    row.month ? `Месяц поставки: ${row.month}` : null,
    `Поисковый запрос: ${row.query}`,
    `Лот: ${row.lotUrl}`,
    `Объявление: ${row.announceUrl}`,
    `Заказчик (реестр): ${row.customerUrl}`
  ].filter((line): line is string => line !== null).join("\n");
}

function buildTitle(row: GzLotRow): string {
  return buildLotTitle(row);
}

/** Код ЕНС ТРУ, если лот нашёлся по коду; для поиска по слову в колонке запроса стоит само слово. */
function lotTruCode(row: GzLotRow): string {
  return /^\d{6}\.\d{3}\.\d{6}$/.test(row.query.trim()) ? row.query.trim() : "";
}

function originId(row: GzLotRow): string {
  return `gz-lot:${row.lotNumber}`;
}

function hasCompany(deal: ExistingDeal): boolean {
  return Boolean(deal.COMPANY_ID) && deal.COMPANY_ID !== "0";
}

function validateRequired(row: GzLotRow): string[] {
  const issues: string[] = [];
  if (!row.lotNumber) issues.push("missing lot number");
  if (!row.customer) issues.push("missing customer");
  if (parseMoney(row.amount) <= 0) issues.push("missing or invalid amount");
  return issues;
}

function cellText(cell: ExcelJS.Cell): string {
  const value = cell.value;
  if (value == null) return "";
  if (typeof value === "object") {
    if ("text" in value) return String(value.text ?? "").trim();
    if ("richText" in value) return value.richText.map((part) => part.text ?? "").join("").trim();
    if ("result" in value) return String(value.result ?? "").trim();
  }
  return String(value).trim();
}

function normalizeBin(value: string): string | null {
  const digits = value.replace(/\D/g, "");
  return digits.length === 12 ? digits : null;
}

function parseMoney(value: string): number {
  const parsed = Number(value.replace(/[\s ]+/g, "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : 0;
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function parseOptionalInt(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function stripUndefined<T extends Record<string, unknown>>(fields: T): T {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined && value !== null && value !== "")
  ) as T;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
