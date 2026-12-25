/**
 * Bitrix24 read/write operations and payload builders for gzQoderSync.
 */
import type { BitrixClient } from "../client.js";
import { ReadOnlyBitrixClient } from "../reporting/readOnlyClient.js";
import type { GzRoute } from "../gzDealRouting.js";
import {
  LOT_CONTEST_NUMBER_FIELD,
  LOT_CUSTOMER_FIELD,
  LOT_METHOD_FIELD,
  LOT_NAME_FIELD,
  LOT_QUANTITY_FIELD,
  LOT_STATUS_FIELD,
  LOT_TENDER_NUMBER_FIELD,
  LOT_TENDER_URL_FIELD
} from "../gzLotFields.js";
import { buildLotTitleText } from "./dedupe.js";
import { dayOnly, normalizeBin } from "./filters.js";
import {
  COMPANY_BIN_FIELD,
  DEAL_BIN_FIELD,
  DEAL_DIRECTION_FIELD,
  DEAL_DIRECTION_VALUE,
  DEAL_FIXED_TAG_FIELD,
  DEAL_FIXED_TAG_VALUES,
  DEAL_INTEREST_FIELD,
  DEAL_INTEREST_VALUE,
  GZ_LOT_CATEGORY_ID,
  GZ_LOT_NEW_STAGE_ID,
  GZ_LOT_ORIGINATOR_ID,
  GZ_PLAN_ORIGINATOR_ID,
  type ExistingLotDeal,
  type ExistingPlanDeal,
  type LotCandidate,
  type PlanCandidate,
  type ZakupOrganizationProfile
} from "./types.js";

const PLAN_DEAL_SELECT = [
  "ID", "CATEGORY_ID", "STAGE_ID", "CLOSED", "ORIGINATOR_ID", "ORIGIN_ID",
  "OPPORTUNITY", "DATE_CREATE", "UF_CRM_PLAN_ID", "UF_CRM_6A436D5A3614C",
  "UF_CRM_PLAN_LINK", "UF_CRM_1782386571874_IU_XLS", "UF_CRM_1715597423325",
  "UF_CRM_MONTH", "UF_CRM_1715597726664", "UF_CRM_1782386433277_IU_XLS",
  "UF_CRM_6627AEBD7C2D2", "UF_CRM_6A436D5A19612"
];

const LOT_DEAL_SELECT = [
  "ID", "TITLE", "CATEGORY_ID", "STAGE_ID", "STAGE_SEMANTIC_ID", "CLOSED",
  "ASSIGNED_BY_ID", "DATE_CREATE", "BEGINDATE", "CLOSEDATE",
  "ORIGINATOR_ID", "ORIGIN_ID", "COMPANY_ID", "UF_CRM_6627AEBD85B4D"
];

const PLAN_CATEGORIES = [9, 41, 29] as const;

export async function loadAllPlanDeals(client: BitrixClient): Promise<ExistingPlanDeal[]> {
  const ro = new ReadOnlyBitrixClient(client);
  const rows = await ro.listAllBatched<Record<string, unknown>>("crm.deal.list", {
    filter: { "@CATEGORY_ID": [...PLAN_CATEGORIES] },
    select: PLAN_DEAL_SELECT
  });
  return rows.map((row) => mapPlanDeal(row));
}

export async function loadAllLotDeals(client: BitrixClient): Promise<ExistingLotDeal[]> {
  const ro = new ReadOnlyBitrixClient(client);
  const rows = await ro.listAllBatched<Record<string, unknown>>("crm.deal.list", {
    filter: { CATEGORY_ID: GZ_LOT_CATEGORY_ID },
    select: LOT_DEAL_SELECT
  });
  return rows.map((row) => mapLotDeal(row));
}

function strOrNull(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  return s || null;
}

function mapPlanDeal(row: Record<string, unknown>): ExistingPlanDeal {
  return {
    ID: String(row.ID ?? ""),
    CATEGORY_ID: strOrNull(row.CATEGORY_ID),
    STAGE_ID: strOrNull(row.STAGE_ID),
    CLOSED: strOrNull(row.CLOSED),
    ORIGINATOR_ID: strOrNull(row.ORIGINATOR_ID),
    ORIGIN_ID: strOrNull(row.ORIGIN_ID),
    OPPORTUNITY: strOrNull(row.OPPORTUNITY),
    DATE_CREATE: strOrNull(row.DATE_CREATE),
    UF_CRM_PLAN_ID: strOrNull(row.UF_CRM_PLAN_ID),
    UF_CRM_6A436D5A3614C: strOrNull(row.UF_CRM_6A436D5A3614C),
    UF_CRM_PLAN_LINK: strOrNull(row.UF_CRM_PLAN_LINK),
    UF_CRM_1782386571874_IU_XLS: strOrNull(row.UF_CRM_1782386571874_IU_XLS),
    UF_CRM_1715597423325: strOrNull(row.UF_CRM_1715597423325),
    UF_CRM_MONTH: strOrNull(row.UF_CRM_MONTH),
    UF_CRM_1715597726664: strOrNull(row.UF_CRM_1715597726664),
    UF_CRM_1782386433277_IU_XLS: strOrNull(row.UF_CRM_1782386433277_IU_XLS),
    UF_CRM_6627AEBD7C2D2: strOrNull(row.UF_CRM_6627AEBD7C2D2),
    UF_CRM_6A436D5A19612: strOrNull(row.UF_CRM_6A436D5A19612)
  };
}

function mapLotDeal(row: Record<string, unknown>): ExistingLotDeal {
  return {
    ID: String(row.ID ?? ""),
    TITLE: strOrNull(row.TITLE),
    CATEGORY_ID: strOrNull(row.CATEGORY_ID),
    STAGE_ID: strOrNull(row.STAGE_ID),
    STAGE_SEMANTIC_ID: strOrNull(row.STAGE_SEMANTIC_ID),
    CLOSED: strOrNull(row.CLOSED),
    ASSIGNED_BY_ID: strOrNull(row.ASSIGNED_BY_ID),
    DATE_CREATE: strOrNull(row.DATE_CREATE),
    BEGINDATE: strOrNull(row.BEGINDATE),
    CLOSEDATE: strOrNull(row.CLOSEDATE),
    ORIGINATOR_ID: strOrNull(row.ORIGINATOR_ID),
    ORIGIN_ID: strOrNull(row.ORIGIN_ID),
    COMPANY_ID: strOrNull(row.COMPANY_ID),
    UF_CRM_6627AEBD85B4D: strOrNull(row.UF_CRM_6627AEBD85B4D)
  };
}

export async function archiveLotDealSilent(
  client: BitrixClient,
  dealId: string,
  targetStageId: string
): Promise<void> {
  await client.call("crm.deal.update", {
    id: dealId,
    fields: { STAGE_ID: targetStageId },
    params: { REGISTER_SONET_EVENT: "N" }
  });
}

export interface CompanyContactRefs {
  readonly companyId: string | null;
  readonly contactId: string | null;
}

export async function resolveOrCreateCompanyAndContact(
  client: BitrixClient,
  org: ZakupOrganizationProfile | null,
  fallbackName: string,
  fallbackBin: string | null,
  originatorId: string,
  assignedById: number,
  cache: Map<string, CompanyContactRefs>
): Promise<CompanyContactRefs> {
  const bin = normalizeBin(org?.bin ?? fallbackBin);
  if (!bin) return { companyId: null, contactId: null };
  const cached = cache.get(bin);
  if (cached) return cached;

  const companyId = await findOrCreateCompany(client, bin, org, fallbackName, originatorId, assignedById);
  const contactId = companyId && org?.directorName
    ? await findOrCreateDirectorContact(client, companyId, org, originatorId, assignedById)
    : null;
  const refs: CompanyContactRefs = { companyId, contactId };
  cache.set(bin, refs);
  return refs;
}

async function findOrCreateCompany(
  client: BitrixClient,
  bin: string,
  org: ZakupOrganizationProfile | null,
  fallbackName: string,
  originatorId: string,
  assignedById: number
): Promise<string> {
  const byBin = await client.findFirst("company", { [COMPANY_BIN_FIELD]: bin }, ["ID"]);
  if (byBin?.ID) return String(byBin.ID);

  const byOrigin = await client.findFirst("company", { ORIGIN_ID: `gz-company:${bin}` }, ["ID"]);
  if (byOrigin?.ID) return String(byOrigin.ID);

  const email = sanitizeEmail(org?.email);
  const fields = stripEmpty({
    TITLE: org?.name || org?.fullName || fallbackName || bin,
    ASSIGNED_BY_ID: assignedById,
    SOURCE_ID: "WEB",
    SOURCE_DESCRIPTION: "scrape2lead gz-qoder-sync",
    ORIGINATOR_ID: originatorId,
    ORIGIN_ID: `gz-company:${bin}`,
    UF_CRM_666171B204419: org?.name || fallbackName || undefined,
    [COMPANY_BIN_FIELD]: bin,
    UF_CRM_1782385360978_IU_XLS: org?.address ?? undefined,
    UF_CRM_1782385389103_IU_XLS: org?.directorName ?? undefined,
    UF_CRM_1782386541642_IU_XLS: org?.orgUrl ?? undefined,
    PHONE: org?.phone ? [{ VALUE: org.phone, VALUE_TYPE: "WORK" }] : undefined,
    EMAIL: email ? [{ VALUE: email, VALUE_TYPE: "WORK" }] : undefined,
    WEB: org?.website ? [{ VALUE: org.website, VALUE_TYPE: "WORK" }] : undefined
  });
  return client.add("company", fields);
}

async function findOrCreateDirectorContact(
  client: BitrixClient,
  companyId: string,
  org: ZakupOrganizationProfile,
  originatorId: string,
  assignedById: number
): Promise<string | null> {
  const existing = await client.findFirst(
    "contact",
    { COMPANY_ID: companyId },
    ["ID", "NAME", "LAST_NAME"]
  );
  if (existing?.ID) return String(existing.ID);

  const parts = (org.directorName ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  const lastName = parts[0];
  const name = parts[1] ?? parts[0];
  const secondName = parts.slice(2).join(" ") || undefined;
  const email = sanitizeEmail(org.email);

  const fields = stripEmpty({
    LAST_NAME: lastName,
    NAME: name,
    SECOND_NAME: secondName,
    POST: "Руководитель",
    COMPANY_ID: companyId,
    ASSIGNED_BY_ID: assignedById,
    SOURCE_ID: "WEB",
    ORIGINATOR_ID: originatorId,
    ORIGIN_ID: `gz-contact:${org.bin ?? companyId}`,
    PHONE: org.phone ? [{ VALUE: org.phone, VALUE_TYPE: "WORK" }] : undefined,
    EMAIL: email ? [{ VALUE: email, VALUE_TYPE: "WORK" }] : undefined
  });
  return client.add("contact", fields);
}

export function buildPlanDealFields(
  candidate: PlanCandidate,
  org: ZakupOrganizationProfile | null,
  route: GzRoute,
  refs: CompanyContactRefs,
  assignedById: number
): Record<string, unknown> {
  const bin = normalizeBin(org?.bin ?? candidate.customerBin) ?? "";
  const title = `[GZ ${candidate.externalId}] ${candidate.customerName || bin} - ${candidate.itemName}`.slice(0, 250);
  const priceText = candidate.unitPrice != null ? candidate.unitPrice.toFixed(2) : "";
  const comments = [
    `GZ plan ID: ${candidate.externalId}`,
    `GZ plan number: ${candidate.externalId}`,
    `BIN: ${bin || "-"}`,
    `Customer: ${candidate.customerName || "-"}`,
    `Item: ${candidate.itemName || "-"}`,
    `Amount: ${candidate.amount.toFixed(2)}`,
    `Planned month: ${candidate.plannedMonth}`,
    `Link: ${candidate.planUrl}`
  ].join("\n");

  return stripEmpty({
    TITLE: title,
    TYPE_ID: "SALE",
    CATEGORY_ID: route.categoryId,
    STAGE_ID: route.stageId,
    COMPANY_ID: refs.companyId ?? undefined,
    CONTACT_ID: refs.contactId ?? undefined,
    ASSIGNED_BY_ID: assignedById,
    SOURCE_ID: "WEB",
    SOURCE_DESCRIPTION: "scrape2lead gz-plans",
    ORIGINATOR_ID: GZ_PLAN_ORIGINATOR_ID,
    ORIGIN_ID: `gz-plan:${candidate.externalId}`,
    CURRENCY_ID: "KZT",
    OPPORTUNITY: candidate.amount,
    COMMENTS: comments,
    [DEAL_FIXED_TAG_FIELD]: [...DEAL_FIXED_TAG_VALUES],
    [DEAL_DIRECTION_FIELD]: DEAL_DIRECTION_VALUE,
    [DEAL_INTEREST_FIELD]: DEAL_INTEREST_VALUE,
    UF_CRM_1711518716644: candidate.unit ?? undefined,
    UF_CRM_6627AEBD4503E: candidate.purchaseMethod ?? undefined,
    UF_CRM_6627AEBD54B8D: candidate.itemName,
    UF_CRM_6627AEBD5E68B: priceText || undefined,
    UF_CRM_6627AEBD67FFF: candidate.quantity != null ? String(candidate.quantity) : undefined,
    UF_CRM_6627AEBD72587: candidate.customerName,
    [DEAL_BIN_FIELD]: bin || undefined,
    UF_CRM_6627AEBD85B4D: candidate.status,
    UF_CRM_1715597423325: candidate.amount.toFixed(2),
    UF_CRM_1715597726664: candidate.plannedMonth,
    UF_CRM_MONTH: candidate.plannedMonth,
    UF_CRM_1782386433277_IU_XLS: candidate.plannedMonth,
    UF_CRM_1782274598760: org?.orgUrl ?? candidate.customerUrl ?? undefined,
    UF_CRM_6A436D5A5700E: org?.orgUrl ?? candidate.customerUrl ?? undefined,
    UF_CRM_1782386244985_IU_XLS: candidate.keyword,
    UF_CRM_1782386293000_IU_XLS: candidate.externalId,
    UF_CRM_1782386571874_IU_XLS: candidate.planUrl,
    UF_CRM_6A436D598EC82: org?.reportingAdmin ?? undefined,
    UF_CRM_6A436D59AACBF: org?.address ?? undefined,
    UF_CRM_6A436D59CD2B1: org?.directorName ?? undefined,
    UF_CRM_6A436D5A19612: candidate.truCode ?? undefined,
    UF_CRM_6A436D5A3614C: candidate.externalId,
    UF_CRM_6A436D5A76648: candidate.shortSpec ?? undefined,
    UF_CRM_6A436D5A92D16: candidate.extraDescription ?? undefined,
    UF_CRM_6A436D5AD0A2B: candidate.deliveryPlace ?? undefined,
    UF_CRM_PLAN_ID: candidate.externalId,
    UF_CRM_PLAN_LINK: candidate.planUrl,
    UF_CRM_PLAN_STATUS: candidate.status,
    UF_CRM_REF_ENSTRU_CODE: candidate.truCode ?? undefined,
    UF_CRM_ENSTRU_NAME: candidate.itemName,
    UF_CRM_UNIT_NAME: candidate.unit ?? undefined,
    UF_CRM_COUNT: candidate.quantity != null ? String(candidate.quantity) : undefined,
    UF_CRM_PRICE_PER_UNIT: priceText ? `${priceText}|KZT` : undefined,
    UF_CRM_DELIVERY_ADDRESSES: candidate.deliveryPlace ?? org?.address ?? undefined
  });
}

export function buildLotDealFields(
  lot: LotCandidate,
  org: ZakupOrganizationProfile | null,
  refs: CompanyContactRefs,
  assignedById: number
): Record<string, unknown> {
  const begin = dayOnly(lot.startAlmaty);
  const close = dayOnly(lot.endAlmaty);
  const bin = normalizeBin(org?.bin ?? lot.customerBin) ?? "";
  const windowLine = begin || close
    ? `Приём заявок: ${lot.startAlmaty?.slice(0, 16) ?? "-"} — ${lot.endAlmaty?.slice(0, 16) ?? "-"} (время Алматы)`
    : null;
  const comments = [
    `GZ лот: ${lot.lotNumber} (${lot.lotName})`,
    windowLine,
    `Объявление: ${lot.announceNumber} — ${lot.announceName}`,
    `Заказчик: ${lot.customerName}`,
    bin ? `БИН: ${bin}` : null,
    `Способ закупки: ${lot.method}`,
    `Статус: ${lot.status}`,
    `Количество: ${lot.quantity ?? "-"}`,
    `Сумма: ${lot.amount.toFixed(2)} KZT`,
    `Поисковый запрос: ${lot.query}`,
    `Лот: ${lot.lotUrl}`,
    `Объявление: ${lot.announceUrl}`,
    (org?.orgUrl ?? lot.customerUrl) ? `Заказчик (реестр): ${org?.orgUrl ?? lot.customerUrl}` : null
  ].filter((line): line is string => line !== null).join("\n");

  return stripEmpty({
    TITLE: buildLotTitleText(lot),
    TYPE_ID: "SALE",
    CATEGORY_ID: GZ_LOT_CATEGORY_ID,
    STAGE_ID: GZ_LOT_NEW_STAGE_ID,
    ASSIGNED_BY_ID: assignedById,
    COMPANY_ID: refs.companyId ?? undefined,
    CONTACT_ID: refs.contactId ?? undefined,
    CURRENCY_ID: "KZT",
    OPPORTUNITY: lot.amount,
    BEGINDATE: begin || undefined,
    CLOSEDATE: close || undefined,
    SOURCE_ID: "WEB",
    SOURCE_DESCRIPTION: "scrape2lead gz lots search (Опубликован)",
    ORIGINATOR_ID: GZ_LOT_ORIGINATOR_ID,
    ORIGIN_ID: `gz-lot:${lot.lotNumber}`,
    COMMENTS: comments,
    [DEAL_FIXED_TAG_FIELD]: [...DEAL_FIXED_TAG_VALUES],
    [DEAL_DIRECTION_FIELD]: DEAL_DIRECTION_VALUE,
    [DEAL_INTEREST_FIELD]: DEAL_INTEREST_VALUE,
    [LOT_TENDER_NUMBER_FIELD]: lot.announceNumber || undefined,
    [LOT_CONTEST_NUMBER_FIELD]: lot.announceNumber || undefined,
    [LOT_TENDER_URL_FIELD]: lot.announceUrl || undefined,
    [LOT_METHOD_FIELD]: lot.method || undefined,
    [LOT_NAME_FIELD]: lot.lotName || undefined,
    [LOT_QUANTITY_FIELD]: lot.quantity != null ? String(lot.quantity) : undefined,
    [LOT_CUSTOMER_FIELD]: lot.customerName || undefined,
    [LOT_STATUS_FIELD]: lot.status || undefined,
    [DEAL_BIN_FIELD]: bin || undefined
  });
}

function sanitizeEmail(raw: string | null | undefined): string | null {
  const first = String(raw ?? "").split(/[;,]/)[0]?.trim() ?? "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(first) ? first : null;
}

function stripEmpty<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(
    Object.entries(obj).filter(([, value]) => {
      if (value === undefined || value === null || value === "") return false;
      if (Array.isArray(value) && value.length === 0) return false;
      return true;
    })
  ) as T;
}
