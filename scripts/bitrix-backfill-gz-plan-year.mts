import dotenv from "dotenv";
import { BitrixClient } from "../src/bitrix/client.js";
import { goszakupGraphqlPage } from "../src/kz/goszakupGraphql.js";
import { zakupGet } from "../src/kz/zakupPublicApi.js";
import { PLAN_DEAL_SELECT_FIELDS } from "../src/bitrix/salesPult/plans/collect.js";

dotenv.config();

const MONTH_FIELDS = [
  "UF_CRM_1715597726664",
  "UF_CRM_MONTH",
  "UF_CRM_1782386433277_IU_XLS"
] as const;

const EARLY_MONTH_RE = /^(январ|феврал|март|апрел|май|июн)/i;

const MONTH_NAME_BY_ID: Record<number, string> = {
  1: "Январь",
  2: "Февраль",
  3: "Март",
  4: "Апрель",
  5: "Май",
  6: "Июнь",
  7: "Июль",
  8: "Август",
  9: "Сентябрь",
  10: "Октябрь",
  11: "Ноябрь",
  12: "Декабрь"
};

interface CliArgs {
  execute: boolean;
  since: string;
  includeAutomatedFallback: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    execute: false,
    since: "2026-09-01T00:00:00+05:00",
    includeAutomatedFallback: true
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--execute") args.execute = true;
    else if (arg === "--dry-run") args.execute = false;
    else if (arg === "--since") args.since = argv[++i] ?? args.since;
    else if (arg === "--api-only") args.includeAutomatedFallback = false;
  }
  return args;
}

function extractNumericPlanIds(deal: Record<string, unknown>): number[] {
  const origin = String(deal.ORIGIN_ID ?? "");
  const raw = [
    String(deal.UF_CRM_6A436D5A3614C ?? "").trim(),
    origin.startsWith("gz-plan:") ? origin.slice("gz-plan:".length).trim() : "",
    String(deal.UF_CRM_PLAN_ID ?? "").trim(),
    String(deal.UF_CRM_1782386293000_IU_XLS ?? "").trim()
  ];
  return [...new Set(raw.filter((v) => /^\d{6,10}$/.test(v)).map(Number))];
}

function firstNonEmptyMonth(deal: Record<string, unknown>): string {
  for (const field of MONTH_FIELDS) {
    const value = String(deal[field] ?? "").trim();
    if (value) return value;
  }
  return "";
}

function formatMonthWithYear(current: string, year: number, fallbackMonthId?: number): string {
  const trimmed = current.trim();
  if (trimmed && !/\b\d{4}\b/.test(trimmed)) return `${trimmed} ${year}`;
  if (!trimmed && fallbackMonthId && MONTH_NAME_BY_ID[fallbackMonthId]) {
    return `${MONTH_NAME_BY_ID[fallbackMonthId]} ${year}`;
  }
  return trimmed;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const webhookUrl = (process.env.BITRIX24_WEBHOOK_URL ?? process.env.BITRIX_WEBHOOK_URL ?? "").trim();
  const token = (process.env.GOSZAKUP_TOKEN ?? "").trim();
  if (!webhookUrl) throw new Error("BITRIX24_WEBHOOK_URL is required");

  const client = new BitrixClient(webhookUrl, { requestDelayMs: 400 });

  const deals: Record<string, unknown>[] = [];
  for (const categoryId of [9, 41, 29]) {
    let lastId = 0;
    for (;;) {
      const res = await client.call<Record<string, unknown>[]>("crm.deal.list", {
        filter: { CATEGORY_ID: categoryId, ">=DATE_CREATE": args.since, ">ID": lastId },
        order: { ID: "ASC" },
        select: [...PLAN_DEAL_SELECT_FIELDS],
        start: -1
      });
      const rows = Array.isArray(res) ? res : [];
      if (rows.length === 0) break;
      for (const deal of rows) {
        const origin = String(deal.ORIGIN_ID ?? "");
        const originator = String(deal.ORIGINATOR_ID ?? "");
        if (originator === "scrape2lead-gz-lots" || origin.startsWith("gz-lot:")) continue;
        if (originator === "scrape2lead-gz-plans" || deal.UF_CRM_PLAN_ID || origin.startsWith("gz-plan:")) {
          deals.push(deal);
        }
      }
      const maxId = Math.max(...rows.map((r) => Number(r.ID) || 0));
      if (maxId <= lastId || rows.length < 50) break;
      lastId = maxId;
    }
  }

  const candidates = deals.filter((deal) => {
    const monthText = firstNonEmptyMonth(deal);
    if (!monthText || /\b20\d{2}\b/.test(monthText)) return false;
    return EARLY_MONTH_RE.test(monthText);
  });

  console.log(`[plan-year] loaded=${deals.length} early_without_year=${candidates.length} mode=${args.execute ? "execute" : "dry-run"}`);

  const owsById = new Map<number, { year: number; month: number }>();
  if (token) {
    const ids = [...new Set(candidates.flatMap(extractNumericPlanIds))];
    for (let i = 0; i < ids.length; i += 25) {
      const chunk = ids.slice(i, i + 25);
      const page = await goszakupGraphqlPage<{ id: number; rootrecordId: number; plnPointYear: number; refMonthsId: number }>(
        `query($ids: [Int]) { Plans(filter: { id: $ids }, limit: 50) { id rootrecordId plnPointYear refMonthsId } }`,
        { ids: chunk },
        "Plans",
        { token }
      );
      for (const row of page.items) {
        owsById.set(row.id, { year: row.plnPointYear, month: row.refMonthsId });
        if (row.rootrecordId && !owsById.has(row.rootrecordId)) {
          owsById.set(row.rootrecordId, { year: row.plnPointYear, month: row.refMonthsId });
        }
      }
    }
  }

  const plannedUpdates: Array<{
    id: string;
    year: number;
    source: string;
    fields: Record<string, string>;
  }> = [];
  let skipped2026 = 0;
  let skippedUnresolved = 0;

  for (const deal of candidates) {
    const ids = extractNumericPlanIds(deal);
    let resolvedYear: number | null = null;
    let resolvedMonthId: number | undefined;
    let source = "";

    const ows = ids.map((id) => owsById.get(id)).find(Boolean);
    if (ows) {
      resolvedYear = ows.year;
      resolvedMonthId = ows.month;
      source = "ows";
    }

    if (resolvedYear === null) {
      const link = String(deal.UF_CRM_PLAN_LINK || deal.UF_CRM_1782386571874_IU_XLS || "");
      const m = /\/plan-items\/(\d+)/.exec(link);
      if (m) {
        try {
          const detail = await zakupGet<{ year?: { year?: number }; month?: { id?: number } }>(`/public/plan-items/${m[1]}/`, {});
          if (detail.year?.year) {
            resolvedYear = Number(detail.year.year);
            resolvedMonthId = detail.month?.id ? Number(detail.month.id) : undefined;
            source = "zakup";
          }
        } catch {
          // Deleted or unavailable plan item on zakup.gov.kz.
        }
      }
    }

    if (resolvedYear === null && args.includeAutomatedFallback) {
      const originator = String(deal.ORIGINATOR_ID ?? "");
      const created = String(deal.DATE_CREATE ?? "").slice(0, 10);
      const category = Number(deal.CATEGORY_ID);
      if (originator === "scrape2lead-gz-plans" && (category === 9 || category === 41) && created >= "2026-10-01") {
        resolvedYear = 2027;
        source = "automated-rolling-window";
      }
    }

    if (resolvedYear === null) {
      skippedUnresolved += 1;
      continue;
    }
    if (resolvedYear < 2027) {
      skipped2026 += 1;
      continue;
    }

    const baseMonth = firstNonEmptyMonth(deal);
    const fields: Record<string, string> = {};
    for (const field of MONTH_FIELDS) {
      const current = String(deal[field] ?? "").trim();
      const target = formatMonthWithYear(current || baseMonth, resolvedYear, resolvedMonthId);
      if (target && target !== current) {
        fields[field] = target;
      }
    }
    if (Object.keys(fields).length > 0) {
      plannedUpdates.push({ id: String(deal.ID), year: resolvedYear, source, fields });
    }
  }

  const bySource = new Map<string, number>();
  for (const item of plannedUpdates) bySource.set(item.source, (bySource.get(item.source) ?? 0) + 1);
  console.log(
    `[plan-year] to_update=${plannedUpdates.length} sources=${JSON.stringify(Object.fromEntries(bySource))} skipped_2026=${skipped2026} skipped_unresolved=${skippedUnresolved}`
  );

  let updated = 0;
  let errors = 0;
  for (const item of plannedUpdates) {
    if (!args.execute) {
      if (updated < 10) console.log(`  [dry-run] deal ${item.id} (${item.source}) -> ${JSON.stringify(item.fields)}`);
      updated += 1;
      continue;
    }
    try {
      await client.call("crm.deal.update", { id: item.id, fields: item.fields });
      updated += 1;
    } catch (error) {
      errors += 1;
      console.error(`  [error] deal ${item.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  console.log(`[plan-year] done mode=${args.execute ? "execute" : "dry-run"} updated=${updated}/${plannedUpdates.length} errors=${errors}`);
  if (errors > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
