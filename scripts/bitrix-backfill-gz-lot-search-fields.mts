/**
 * Разовый backfill поисковых полей и названия у сделок воронки «B2G - Тендеры» (cat 43).
 *
 * Извлекает номер объявления, ссылку и стандартные поля лота из `COMMENTS` сделки
 * (не меняя стадии, ответственных, суммы и сами комментарии) и дозаполняет:
 * - `TITLE` (добавляет `| <announceNumber>` рядом с номером лота)
 * - `UF_CRM_1780635868018` («1.1 Номер Тендера»)
 * - `UF_CRM_1721625409804` («Номер конкурса»)
 * - `UF_CRM_1780635978250` («1.3 Ссылка на тендер»)
 * - пустые стандартные поля лота (`UF_CRM_6627AEBD*`)
 *
 * Запуск:
 *   npx tsx scripts/bitrix-backfill-gz-lot-search-fields.mts           # dry-run (открытые)
 *   npx tsx scripts/bitrix-backfill-gz-lot-search-fields.mts --execute # обновить открытые
 *   npx tsx scripts/bitrix-backfill-gz-lot-search-fields.mts --execute --all # вообще все в cat 43
 */
import dotenv from "dotenv";
import {
  addAnnounceNumberToTitle,
  extractLotFieldsFromComments,
  LOT_CONTEST_NUMBER_FIELD,
  LOT_CUSTOMER_FIELD,
  LOT_METHOD_FIELD,
  LOT_NAME_FIELD,
  LOT_QUANTITY_FIELD,
  LOT_STATUS_FIELD,
  LOT_TENDER_NUMBER_FIELD,
  LOT_TENDER_URL_FIELD
} from "../src/bitrix/gzLotFields.js";
import { callBitrixBatch, chunkBatchCommands, type BitrixBatchCommand } from "../src/bitrix/batch.js";

dotenv.config();

const CATEGORY_ID = 43;

const SELECT_FIELDS = [
  "ID",
  "TITLE",
  "COMMENTS",
  "CLOSED",
  LOT_TENDER_NUMBER_FIELD,
  LOT_CONTEST_NUMBER_FIELD,
  LOT_TENDER_URL_FIELD,
  LOT_METHOD_FIELD,
  LOT_NAME_FIELD,
  LOT_QUANTITY_FIELD,
  LOT_CUSTOMER_FIELD,
  LOT_STATUS_FIELD
];

async function main(): Promise<void> {
  const execute = process.argv.includes("--execute");
  const includeAll = process.argv.includes("--all");
  const webhook = (process.env.BITRIX24_WEBHOOK_URL ?? "").trim().replace(/\/+$/, "");
  if (!webhook) throw new Error("BITRIX24_WEBHOOK_URL is required");

  const filter: Record<string, unknown> = { CATEGORY_ID };
  if (!includeAll) filter.CLOSED = "N";

  const deals: Array<Record<string, unknown>> = [];
  let start: number | undefined = 0;
  while (start !== undefined) {
    const res = (await (
      await fetch(`${webhook}/crm.deal.list.json`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filter, select: SELECT_FIELDS, start })
      })
    ).json()) as { result?: Array<Record<string, unknown>>; next?: number };
    deals.push(...(res.result ?? []));
    start = res.next;
  }

  console.log(`Loaded ${deals.length} deals from category ${CATEGORY_ID} (all=${includeAll}, mode=${execute ? "execute" : "dry-run"})`);

  const updates: Array<{ id: string; fields: Record<string, string> }> = [];
  let noCommentMatch = 0;
  let alreadyComplete = 0;

  for (const deal of deals) {
    const id = String(deal.ID ?? "");
    const parsed = extractLotFieldsFromComments(deal.COMMENTS as string | undefined);
    const fields: Record<string, string> = {};

    const nextTitle = addAnnounceNumberToTitle(deal.TITLE as string | undefined, parsed.announceNumber);
    if (nextTitle) fields.TITLE = nextTitle;
    if (parsed.announceNumber && !String(deal[LOT_TENDER_NUMBER_FIELD] ?? "").trim()) {
      fields[LOT_TENDER_NUMBER_FIELD] = parsed.announceNumber;
    }
    if (parsed.announceNumber && !String(deal[LOT_CONTEST_NUMBER_FIELD] ?? "").trim()) {
      fields[LOT_CONTEST_NUMBER_FIELD] = parsed.announceNumber;
    }
    if (parsed.announceUrl && !String(deal[LOT_TENDER_URL_FIELD] ?? "").trim()) {
      fields[LOT_TENDER_URL_FIELD] = parsed.announceUrl;
    }
    if (parsed.method && !String(deal[LOT_METHOD_FIELD] ?? "").trim()) {
      fields[LOT_METHOD_FIELD] = parsed.method;
    }
    if (parsed.lotName && !String(deal[LOT_NAME_FIELD] ?? "").trim()) {
      fields[LOT_NAME_FIELD] = parsed.lotName;
    }
    if (parsed.quantity && !String(deal[LOT_QUANTITY_FIELD] ?? "").trim()) {
      fields[LOT_QUANTITY_FIELD] = parsed.quantity;
    }
    if (parsed.customer && !String(deal[LOT_CUSTOMER_FIELD] ?? "").trim()) {
      fields[LOT_CUSTOMER_FIELD] = parsed.customer;
    }
    if (parsed.status && !String(deal[LOT_STATUS_FIELD] ?? "").trim()) {
      fields[LOT_STATUS_FIELD] = parsed.status;
    }

    if (Object.keys(fields).length > 0) {
      updates.push({ id, fields });
    } else if (!parsed.announceNumber) {
      noCommentMatch += 1;
    } else {
      alreadyComplete += 1;
    }
  }

  console.log(`Summary: to_update=${updates.length}, already_complete=${alreadyComplete}, no_announce_in_comment=${noCommentMatch}`);
  for (const sample of updates.slice(0, 5)) {
    console.log(`  sample #${sample.id}:`, JSON.stringify(sample.fields));
  }

  if (!execute || updates.length === 0) return;

  const commands: BitrixBatchCommand[] = updates.map((u) => ({
    key: `u_${u.id}`,
    method: "crm.deal.update",
    params: { id: u.id, fields: u.fields }
  }));

  const chunks = chunkBatchCommands(commands, 50);
  let ok = 0;
  let failed = 0;
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    const res = await callBitrixBatch(webhook, chunk);
    for (const cmd of chunk) {
      const err = res.get(cmd.key)?.error;
      if (err) {
        failed += 1;
        console.warn(`[fail] ${cmd.key}: ${err.error} ${err.error_description ?? ""}`);
      } else {
        ok += 1;
      }
    }
    if ((i + 1) % 5 === 0 || i + 1 === chunks.length) {
      console.log(`Progress: batch ${i + 1}/${chunks.length} (ok=${ok}, failed=${failed})`);
    }
    if (i + 1 < chunks.length) {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  console.log(`DONE: updated=${ok}, failed=${failed}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
