import type {
  RadarCard,
  RadarColumnKey,
  RadarGroupView,
  RadarKpis,
  RadarPlanOrigin,
  RadarView
} from "./types.js";
export type { RadarCard, RadarColumnKey, RadarGroupView, RadarKpis, RadarPlanOrigin, RadarView };
import type { NormalizedPlanDeal } from "../plans/types.js";
import { loadMarketConfig } from "../../../kz/market/config.js";
import { normalizeZakupPortalUrl, type NormalizePortalUrlOptions } from "../../../kz/zakupLinks.js";
import { isPlaceholderWindow } from "../../gzLotDates.js";
import {
  extractLotPlanPrefix,
  isConsolidatedLotNumber,
  parseCrmDealRef,
  type PultLinkLotInput
} from "../../gzPlanLotLink.js";

/** Сколько часов после конца приёма заявок лот ещё показывается в «Пропущенных сроках». */
export const RADAR_MISSED_WINDOW_HOURS = 7 * 24;

export interface RadarRawDeal {
  ID: string | number;
  TITLE?: string | null;
  STAGE_ID?: string | null;
  STAGE_SEMANTIC_ID?: string | null;
  CLOSED?: string | null;
  ASSIGNED_BY_ID?: string | number | null;
  COMPANY_ID?: string | number | null;
  DATE_CREATE?: string | null;
  BEGINDATE?: string | null;
  CLOSEDATE?: string | null;
  OPPORTUNITY?: string | number | null;
  ORIGIN_ID?: string | null;
  COMMENTS?: string | null;
  UF_CRM_PLAN_ID?: string | number | null;
  UF_CRM_PLAN_LINK?: string | null;
  UF_CRM_S2L_LINKED_PLANS?: unknown;
  UF_CRM_6627AEBD4503E?: string | null; // method
  UF_CRM_6627AEBD54B8D?: string | null; // itemName
  UF_CRM_6627AEBD67FFF?: string | number | null; // quantity
  UF_CRM_6627AEBD72587?: string | null; // customer
  UF_CRM_6627AEBD85B4D?: string | null; // status
}

export interface ParseRadarDealOptions {
  asOfDate: string;
  asOfTime?: string;
  portal?: string;
  managerNames?: ReadonlyMap<string, string>;
}

const EDUCATION_KIT_NAME = /учебн.*комплект|комплект.*учебн/;

export function classifyProductGroup(code: string, name: string): "ИП" | "КТ" | null {
  if (code) {
    if (code.startsWith("262030.100.") && !/^262030\.100\.0000(11|13|21|43)$/.test(code)) return null;
    const groups = loadMarketConfig().groups;
    for (const group of ["ИП", "КТ"] as const) {
      if (groups[group].prefixes.some(prefix => code.startsWith(prefix))) return group;
    }
    return null;
  }
  const n = (name || "").toLowerCase();
  if (/услуг|ремонт|обслуживан|аренд/.test(n)) return null;
  if (/панел|доск|мультимедийн.*систем|систем.*мультимедийн/.test(n) || EDUCATION_KIT_NAME.test(n)) return "ИП";
  if (/компьютер|системн.*блок|ноутбук|лэптоп|моноблок|монитор|мфу|многофункциональн|принтер/.test(n)) return "КТ";
  return null;
}

export function classifyKind(group: "ИП" | "КТ", code: string, name: string): string {
  const n = (name || "").toLowerCase();
  if (group === "ИП") {
    if (code === "329959.900.000019" || (!code && EDUCATION_KIT_NAME.test(n))) return "Учебные комплекты";
    if (/^262030\.100\.000021$/.test(code) || code.startsWith("279020") || /панел/.test(n)) return "Интерактивные панели";
    if (/^262030\.100\.000043$/.test(code) || /доск/.test(n)) return "Интерактивные и спец. доски";
    if (/^262030\.100\.0000(11|13)$/.test(code)) return "Мультимедийные системы";
    return "Прочее ИП";
  }
  if (/ноутбук|лэптоп/.test(n) || code.startsWith("262011")) return "Ноутбуки";
  if (/моноблок/.test(n)) return "Моноблоки";
  if (/монитор/.test(n)) return "Мониторы";
  if (/мфу|многофункциональн|принтер/.test(n)) return "МФУ и принтеры";
  if (/компьютер|системн.*блок/.test(n) || code.startsWith("262013")) return "Компьютеры и системные блоки";
  return "Прочее КТ";
}

function cleanText(v: unknown): string {
  if (Array.isArray(v)) return cleanText(v[0]);
  return v == null || v === false ? "" : String(v).trim();
}

function parseNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const s = String(value ?? "").replace(/[\s\u00a0₸]/g, "").replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

function httpsUrl(url: string | null | undefined, options?: NormalizePortalUrlOptions): string {
  if (!url) return "";
  try {
    // Старые комментарии ссылаются на goszakup.gov.kz, а часть карточек — на битые пути zakup.gov.kz.
    const u = new URL(normalizeZakupPortalUrl(url, options));
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

const ALMATY_OFFSET_MS = 5 * 3_600_000;

function toAlmatyDateString(ms: number): string {
  return new Date(ms + ALMATY_OFFSET_MS).toISOString().slice(0, 10);
}

function parseAlmatyTimestamp(str: string | null | undefined): number | null {
  if (!str) return null;
  const s = str.trim();
  const tzMatch = /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)(Z|[+-]\d{2}:?\d{2})$/i.exec(s);
  if (tzMatch) {
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : null;
  }
  // Format: "YYYY-MM-DD", "YYYY-MM-DD HH:mm" or "YYYY-MM-DD HH:mm:ss" (Almaty UTC+5)
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T\s](\d{2}:\d{2})(?::(\d{2}))?)?/.exec(s);
  if (!m) return null;
  const date = m[1];
  const time = m[2] ? `${m[2]}:${m[3] || "00"}` : "23:59:59";
  const ms = Date.parse(`${date}T${time}+05:00`);
  return Number.isFinite(ms) ? ms : null;
}

export interface RadarLotMetadata {
  id: string;
  lotNumber: string;
  planNumber: string;
  status: string;
  lotUrl: string;
  startAt: string | null;
  endAt: string | null;
  hasExplicitWindowEnd: boolean;
  isOpen: boolean;
  isConsolidated: boolean;
}

export function extractRadarLotMetadata(raw: RadarRawDeal): RadarLotMetadata {
  const id = cleanText(raw.ID);
  const origin = cleanText(raw.ORIGIN_ID);
  const comments = cleanText(raw.COMMENTS);
  const lotNumber = origin.startsWith("gz-lot:")
    ? origin.slice(7)
    : /GZ лот:\s*([^\s()]+)/i.exec(comments)?.[1] || "";
  const isConsolidated = isConsolidatedLotNumber(lotNumber);
  const planNumber = extractLotPlanPrefix(lotNumber) || (isConsolidated ? "" : cleanText(raw.UF_CRM_PLAN_ID));
  const status = cleanText(raw.UF_CRM_6627AEBD85B4D) || /Статус:\s*([^\n\r]+)/i.exec(comments)?.[1]?.trim() || "Опубликован";
  const lotUrl = httpsUrl(/Лот:\s*(https?:\/\/[^\s\n\r]+)/i.exec(comments)?.[1], { lotNumber });
  const windowMatch = /Приём заявок:\s*(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?|-)\s*—\s*(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?|-)/i.exec(comments);
  let startAt: string | null = null;
  let endAt: string | null = null;
  if (windowMatch) {
    if (windowMatch[1] && windowMatch[1] !== "-") startAt = windowMatch[1].trim();
    if (windowMatch[2] && windowMatch[2] !== "-") endAt = windowMatch[2].trim();
  }
  if (!startAt && raw.BEGINDATE) startAt = cleanText(raw.BEGINDATE).slice(0, 10);
  if (!endAt && raw.CLOSEDATE) endAt = cleanText(raw.CLOSEDATE).slice(0, 10);
  const semantic = cleanText(raw.STAGE_SEMANTIC_ID);
  const closed = cleanText(raw.CLOSED);
  const isOpen = semantic !== "S" && semantic !== "F" && closed !== "Y";
  return {
    id,
    lotNumber,
    planNumber,
    status,
    lotUrl,
    startAt,
    endAt,
    hasExplicitWindowEnd: Boolean(windowMatch?.[2] && windowMatch[2] !== "-"),
    isOpen,
    isConsolidated
  };
}

/** Converts a raw Bitrix lot deal into an input for `attachPlanLotLinksForPult` (reusing radar metadata parsing). */
export function toPultLinkLotInput(
  raw: RadarRawDeal,
  options: { managerNames?: ReadonlyMap<string, string>; portal?: string } = {}
): PultLinkLotInput {
  const meta = extractRadarLotMetadata(raw);
  const managerId = cleanText(raw.ASSIGNED_BY_ID);
  const portal = (options.portal || "").replace(/\/+$/, "");
  const linkedPlanIds = parseCrmDealRef(raw.UF_CRM_S2L_LINKED_PLANS);
  return {
    id: meta.id,
    lotNumber: meta.lotNumber,
    lotUrl: meta.lotUrl,
    dealUrl: portal && meta.id ? `${portal}/crm/deal/details/${encodeURIComponent(meta.id)}/` : "",
    status: meta.status,
    endAt: meta.endAt,
    dateCreate: raw.DATE_CREATE ?? null,
    isOpen: meta.isOpen,
    closed: raw.CLOSED ?? null,
    stageSemanticId: raw.STAGE_SEMANTIC_ID ?? null,
    stageId: cleanText(raw.STAGE_ID) || undefined,
    managerId: managerId || undefined,
    managerName: options.managerNames?.get(managerId) || (managerId ? `ID ${managerId}` : undefined),
    sum: parseNumber(raw.OPPORTUNITY),
    linkedPlanIds: linkedPlanIds.length > 0 ? linkedPlanIds : undefined,
    UF_CRM_PLAN_ID: raw.UF_CRM_PLAN_ID ?? null,
    UF_CRM_S2L_LINKED_PLANS: raw.UF_CRM_S2L_LINKED_PLANS
  };
}

export function parseRadarLotDeal(raw: RadarRawDeal, options: ParseRadarDealOptions): RadarCard | null {
  const meta = extractRadarLotMetadata(raw);
  const { id, lotNumber, planNumber, status, lotUrl, startAt, endAt, isOpen, isConsolidated } = meta;
  if (!id) return null;

  const title = cleanText(raw.TITLE);
  const itemName = cleanText(raw.UF_CRM_6627AEBD54B8D) || title.split("—")[1]?.trim() || title;
  const group = classifyProductGroup("", itemName);
  if (!group) return null;
  const kind = classifyKind(group, "", itemName);

  const comments = cleanText(raw.COMMENTS);
  const method = cleanText(raw.UF_CRM_6627AEBD4503E) || /Способ закупки:\s*([^\n\r]+)/i.exec(comments)?.[1]?.trim() || "Не указан";
  const customerName = cleanText(raw.UF_CRM_6627AEBD72587) || /Заказчик:\s*([^\n\r]+)/i.exec(comments)?.[1]?.trim() || "Заказчик не указан";
  const customerBin = (/БИН\s*:?\s*(\d{12})/i.exec(customerName)?.[1]) || (/БИН\s*:?\s*(\d{12})/i.exec(comments)?.[1]) || "";

  const announceUrl = httpsUrl(/Объявление:\s*(https?:\/\/[^\s\n\r]+)/i.exec(comments)?.[1]);
  const announceNumber = /Объявление:\s*(\d+)/i.exec(comments)?.[1] || "";
  const announceName = /Объявление:\s*\d+\s*—\s*([^\n\r]+)/i.exec(comments)?.[1]?.trim() || "";

  const managerId = cleanText(raw.ASSIGNED_BY_ID);
  const managerName = options.managerNames?.get(managerId) || (managerId ? `ID ${managerId}` : "Не назначен");
  const portal = (options.portal || "").replace(/\/+$/, "");
  const dealUrl = portal ? `${portal}/crm/deal/details/${encodeURIComponent(id)}/` : "";

  const qty = parseNumber(raw.UF_CRM_6627AEBD67FFF);
  const sum = parseNumber(raw.OPPORTUNITY);

  const asOfTimeMs = options.asOfTime
    ? Date.parse(options.asOfTime)
    : Date.parse(`${options.asOfDate}T12:00:00+05:00`);
  const almatyAsOfDate = options.asOfTime && Number.isFinite(asOfTimeMs)
    ? toAlmatyDateString(asOfTimeMs)
    : options.asOfDate;

  let hoursLeft: number | null = null;
  let isToday = false;
  let isWithin48h = false;

  if (endAt) {
    const endAtMs = parseAlmatyTimestamp(endAt);
    if (endAtMs !== null) {
      const msLeft = endAtMs - asOfTimeMs;
      hoursLeft = msLeft / 3_600_000;
      isToday = toAlmatyDateString(endAtMs) === almatyAsOfDate;
      isWithin48h = hoursLeft > 0 && hoursLeft <= 48;
    }
  }

  const stage = cleanText(raw.STAGE_ID);
  const isNewStage = isOpen && (stage === "NEW" || stage.endsWith(":NEW"));

  let column: RadarColumnKey;
  const statusLower = status.toLowerCase();

  if (/не состоялась/.test(statusLower)) {
    column = "secondChance";
  } else if (!isOpen) {
    return null; // Closed won/lost deals don't stay on active radar
  } else if (hoursLeft !== null && hoursLeft <= 0) {
    // Приём заявок закончился. Пропущенный срок — только если сделку так и не взяли в работу («Новая»),
    // окно закрылось не раньше 7 дней назад и срок настоящий: из строки «Приём заявок» или дата, которую
    // поставил импорт, а не заглушка Битрикса «день создания + 7 дней». Остальные истёкшие лоты не показываем.
    const realDeadline = meta.hasExplicitWindowEnd || !isPlaceholderWindow(raw);
    if (!isNewStage || !realDeadline || hoursLeft < -RADAR_MISSED_WINDOW_HOURS) return null;
    column = "missed";
  } else if (/прием заявок|прием ценовых|дополнение заявок|ожидание проведения аукциона/i.test(statusLower)) {
    column = "submitToday";
  } else if (/опубликован|изменена документация|предварительное обсуждение/i.test(statusLower)) {
    column = "discussion";
  } else if (startAt && parseAlmatyTimestamp(startAt)! > asOfTimeMs) {
    column = "discussion";
  } else {
    column = "submitToday";
  }

  return {
    id,
    dealUrl,
    sourceType: "lot",
    lotNumber,
    planNumber,
    announceNumber,
    announceName,
    lotUrl,
    announceUrl,
    title,
    itemName,
    qty,
    sum,
    method,
    status,
    group,
    kind,
    customerName,
    customerBin,
    managerId,
    managerName,
    startAt,
    endAt,
    hoursLeft,
    isToday,
    isWithin48h,
    column,
    isNewStage,
    ...(isConsolidated ? { isConsolidated: true } : {})
  };
}

export function parseRadarPlanDeal(plan: NormalizedPlanDeal, options: ParseRadarDealOptions): RadarCard | null {
  const isFailed = plan.outcomeKey.startsWith("failed:") || /не состоялась/i.test(plan.portalStatus);
  if (!isFailed || plan.isWonCrm) return null;

  return {
    id: plan.id,
    dealUrl: plan.dealUrl,
    sourceType: "plan",
    planNumber: plan.planNumber,
    lotUrl: "",
    announceUrl: httpsUrl(plan.planUrl, { planNumber: plan.planNumber }),
    title: plan.itemName,
    itemName: plan.itemName,
    qty: plan.qty,
    sum: plan.sum,
    method: plan.method,
    status: plan.portalStatus,
    group: plan.group,
    kind: plan.kind,
    customerName: plan.customerName,
    customerBin: plan.customerBin,
    managerId: plan.managerId,
    managerName: plan.managerName,
    startAt: null,
    endAt: null,
    hoursLeft: null,
    isToday: false,
    isWithin48h: false,
    column: "secondChance",
    isNewStage: plan.isNewStage
  };
}

export interface BuildRadarViewOptions extends ParseRadarDealOptions {
  lotDeals: RadarRawDeal[];
  planDeals?: NormalizedPlanDeal[];
  lotLinkedPlansById?: ReadonlyMap<string, readonly RadarPlanOrigin[]>;
  lotLinkedPlansByNumber?: ReadonlyMap<string, readonly RadarPlanOrigin[]>;
}

export type RadarColumns = Pick<RadarGroupView, RadarColumnKey>;

const sumOf = (cards: readonly RadarCard[]) => cards.reduce((acc, c) => acc + c.sum, 0);

/**
 * KPI группы Радара по готовым спискам. Одни правила для полного Радара и вида менеджера:
 * «Сроки подачи» — лоты, у которых приём кончается сегодня или в 48 часов (если таких нет — весь приём);
 * «В работе» — приём, обсуждение и второй шанс; пропущенные сроки считаются отдельно.
 */
export function computeRadarKpis(columns: RadarColumns): RadarKpis {
  const { submitToday, discussion, secondChance, missed } = columns;
  const expiringSoon = submitToday.filter(c => c.isToday || c.isWithin48h);
  const submit = expiringSoon.length > 0 ? expiringSoon : submitToday;
  return {
    totalCount: submitToday.length + discussion.length + secondChance.length,
    totalSum: sumOf(submitToday) + sumOf(discussion) + sumOf(secondChance),
    submitCount: submit.length,
    submitSum: sumOf(submit),
    discussionCount: discussion.length,
    discussionSum: sumOf(discussion),
    secondChanceCount: secondChance.length,
    secondChanceSum: sumOf(secondChance),
    missedCount: missed.length,
    missedSum: sumOf(missed)
  };
}

/** Пустая группа: заглушка при ошибке сбора и группа, которой нет в старом payload. */
export function emptyRadarGroup(group: "ИП" | "КТ"): RadarGroupView {
  const columns: RadarColumns = { submitToday: [], discussion: [], secondChance: [], missed: [] };
  return { group, kpis: computeRadarKpis(columns), ...columns };
}

function normalizeProcurementNumber(value: unknown): string {
  const raw = cleanText(value);
  if (!raw) return "";
  let s = raw
    .toUpperCase()
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/[\s\u00a0]+/g, "")
    .replace(/^"|"$/g, "")
    .replace(/^GZ-?/i, "");
  if (/^\d+$/.test(s)) s = s.replace(/^0+(?=\d)/, "");
  return s;
}

/**
 * Устойчивый ключ закупки для дедупликации карточек Радара.
 * Одна закупка может прийти как лот (`GZ-8109`) и как план (`42700100`):
 * номера у них разные, поэтому ключ собирается из номера лота, номера плана
 * и всех связанных планов (`linkedPlans`), а связь лот↔план приходит из
 * `lotLinkedPlansById` / `lotLinkedPlansByNumber`.
 */
export function radarProcurementKeys(card: RadarCard): Set<string> {
  const keys = new Set<string>();
  const add = (kind: string, value: unknown) => {
    const normalized = normalizeProcurementNumber(value);
    if (normalized) keys.add(`${kind}:${normalized}`);
  };
  add("lot", card.lotNumber);
  add("plan", card.planNumber);
  if (card.sourceType === "plan") add("plan-deal", card.id);
  for (const origin of card.linkedPlans ?? []) {
    add("plan", origin.planNumber);
    if (origin.id) add("plan-deal", origin.id);
  }
  return keys;
}

function dedupeCardsByProcurement<T extends RadarCard>(cards: readonly T[]): T[] {
  const seen = new Set<string>();
  const kept: T[] = [];
  for (const card of cards) {
    const keys = radarProcurementKeys(card);
    let duplicate = false;
    for (const key of keys) {
      if (seen.has(key)) {
        duplicate = true;
        break;
      }
    }
    // Ключи дубликата тоже запоминаем: он может связать карточки транзитивно
    // (например, план A → лот с планами A и B → план B).
    for (const key of keys) seen.add(key);
    if (!duplicate) kept.push(card);
  }
  return kept;
}

function dedupeSecondChance(lots: readonly RadarCard[], plans: readonly RadarCard[]): RadarCard[] {
  const seen = new Set<string>();
  const kept: RadarCard[] = [];
  const consider = (card: RadarCard) => {
    const keys = radarProcurementKeys(card);
    let duplicate = false;
    for (const key of keys) {
      if (seen.has(key)) {
        duplicate = true;
        break;
      }
    }
    // Ключи дубликата тоже запоминаем: он может связать карточки транзитивно.
    for (const key of keys) seen.add(key);
    if (!duplicate) kept.push(card);
  };
  // Лоты приоритетнее планов: у лота есть окно приёма и ссылка на портал,
  // поэтому при совпадении закупки остаётся карточка лота.
  for (const card of lots) consider(card);
  for (const card of plans) consider(card);
  return kept;
}

function attachLotPlanOrigins(
  card: RadarCard,
  origins: readonly RadarPlanOrigin[] | undefined
): RadarCard {
  if (!origins || origins.length === 0) return card;
  const unique = new Map<string, RadarPlanOrigin>();
  for (const origin of origins) {
    const key = origin.id || origin.planNumber || `${origin.managerId}:${origin.sum}`;
    if (!unique.has(key)) unique.set(key, { ...origin });
  }
  const linkedPlans = [...unique.values()];
  const consolidated = Boolean(card.isConsolidated) || isConsolidatedLotNumber(card.lotNumber || "") || linkedPlans.length > 1;
  // Сводный лот — это одна закупка из нескольких планов: его сумма равна сумме связанных планов,
  // если суммы в linkedPlans есть (иначе остаётся сумма сделки лота).
  let sum = card.sum;
  if (consolidated) {
    const hasPlanSums = linkedPlans.some((p) => Number.isFinite(p.sum) && p.sum > 0);
    if (hasPlanSums) {
      sum = linkedPlans.reduce((acc, p) => acc + (Number.isFinite(p.sum) && p.sum > 0 ? p.sum : 0), 0);
    }
  }
  return {
    ...card,
    sum,
    linkedPlans,
    linkedPlanCount: linkedPlans.length,
    isConsolidated: consolidated
  };
}

function originsFromExplicitLinks(
  raw: RadarRawDeal,
  planDeals: readonly NormalizedPlanDeal[] | undefined
): RadarPlanOrigin[] {
  if (!planDeals || planDeals.length === 0) return [];
  const linkedIds = parseCrmDealRef(raw.UF_CRM_S2L_LINKED_PLANS);
  if (linkedIds.length === 0) return [];
  const byId = new Map(planDeals.map((p) => [String(p.id), p]));
  const origins: RadarPlanOrigin[] = [];
  for (const id of linkedIds) {
    const plan = byId.get(id);
    if (!plan) continue;
    origins.push({
      id: plan.id,
      dealUrl: plan.dealUrl,
      planNumber: plan.planNumber,
      planUrl: plan.planUrl,
      managerId: plan.managerId,
      managerName: plan.managerName,
      sum: plan.sum,
      itemName: plan.itemName
    });
  }
  return origins;
}

export function buildRadarView(options: BuildRadarViewOptions): RadarView {
  const parsedLots = options.lotDeals
    .map((raw) => {
      const parsed = parseRadarLotDeal(raw, options);
      if (!parsed) return null;
      const mapped = options.lotLinkedPlansById?.get(parsed.id)
        ?? (parsed.lotNumber ? options.lotLinkedPlansByNumber?.get(parsed.lotNumber) : undefined);
      const origins = mapped && mapped.length > 0 ? mapped : originsFromExplicitLinks(raw, options.planDeals);
      return attachLotPlanOrigins(parsed, origins);
    })
    .filter((c): c is RadarCard => c !== null);

  const parsedPlans = (options.planDeals || [])
    .map(p => parseRadarPlanDeal(p, options))
    .filter((c): c is RadarCard => c !== null);

  const buildGroup = (group: "ИП" | "КТ"): RadarGroupView => {
    const groupLots = parsedLots.filter(c => c.group === group);
    const groupPlans = parsedPlans.filter(c => c.group === group);

    const submitToday = dedupeCardsByProcurement(groupLots.filter(c => c.column === "submitToday"));
    const discussion = dedupeCardsByProcurement(groupLots.filter(c => c.column === "discussion"));
    const secondChanceLots = groupLots.filter(c => c.column === "secondChance");
    const missed = dedupeCardsByProcurement(groupLots.filter(c => c.column === "missed"));

    // Второй шанс: одна карточка на закупку. Дубли лот↔план и повторные лоты
    // одной закупки схлопываются по устойчивому ключу (номер лота/плана + linkedPlans),
    // сумма и KPI считаются по дедуплицированному списку.
    const secondChance = dedupeSecondChance(secondChanceLots, groupPlans);

    // Sort submitToday:
    // First items ending today, sorted by sum DESC
    // Then other items, sorted by hoursLeft ASC (or endAt ASC), then sum DESC
    submitToday.sort((a, b) => {
      if (a.isToday && !b.isToday) return -1;
      if (!a.isToday && b.isToday) return 1;
      if (a.isToday && b.isToday) return b.sum - a.sum;
      const hA = a.hoursLeft ?? 999999;
      const hB = b.hoursLeft ?? 999999;
      return hA - hB || b.sum - a.sum;
    });

    // Sort discussion: sum DESC
    discussion.sort((a, b) => b.sum - a.sum);

    // Sort secondChance: sum DESC
    secondChance.sort((a, b) => b.sum - a.sum);

    // Пропущенные: свежие сверху (у них hoursLeft ближе к нулю), при равном сроке — дороже выше.
    missed.sort((a, b) => (b.hoursLeft ?? -Infinity) - (a.hoursLeft ?? -Infinity) || b.sum - a.sum);

    const columns: RadarColumns = { submitToday, discussion, secondChance, missed };
    return { group, kpis: computeRadarKpis(columns), ...columns };
  };

  return {
    asOf: options.asOfDate,
    ip: buildGroup("ИП"),
    kt: buildGroup("КТ")
  };
}
