/**
 * Pure date/time, filtering, normalization, and 50/50 queue helpers for gzQoderSync.
 */
import {
  ALMATY_OFFSET_MS,
  GOODS_TRU_PREFIXES,
  LOT_QUEUE_ASSIGNEES,
  type AlmatyNow,
  type ExistingLotDeal,
  type ExistingPlanDeal,
  type PlanWindow
} from "./types.js";

const WORK_SERVICE_PHRASES_RE =
  /(услуг|работ|монтаж|ремонт|обслуживани|настройк|установк|аренд|лицензи|подписк|сопровождени|прокат|доставк[аи]\s+и\s+монтаж)/iu;
const LEADING_WORK_SERVICE_RE = /^\s*(услуг[аи]?|работ[аы]?)(?![\p{L}\p{N}])/iu;
const YEAR_RE = /\b(20\d{2})\b/;
const ISO_DATE_RE = /^(\d{4}-\d{2}-\d{2})/;
const NAIVE_DT_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?/;
const TZ_SUFFIX_RE = /(Z|[+-]\d{2}:?\d{2})$/i;

export function getAlmatyNow(now: Date = new Date()): AlmatyNow {
  const shifted = new Date(now.getTime() + ALMATY_OFFSET_MS);
  const iso = shifted.toISOString();
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  const isoDate = iso.slice(0, 10);
  const isoDateTime = `${isoDate} ${iso.slice(11, 19)}`;
  return {
    year,
    month,
    day,
    isoDate,
    isoDateTime,
    label: `${isoDateTime} (Алматы, UTC+5)`
  };
}

/**
 * Current year from (month - 1) through 12 AND full next year (months 1..12).
 * In December 2026: [{ year: 2026, months: [11, 12] }, { year: 2027, months: [1..12] }].
 */
export function buildPlanWindows(nowAlmaty: AlmatyNow): PlanWindow[] {
  const startMonth = Math.max(1, nowAlmaty.month - 1);
  const currentMonths = rangeMonths(startMonth, 12);
  const nextMonths = rangeMonths(1, 12);
  return [
    { year: nowAlmaty.year, months: currentMonths },
    { year: nowAlmaty.year + 1, months: nextMonths }
  ];
}

export function buildLotYears(nowAlmaty: AlmatyNow): readonly number[] {
  return [nowAlmaty.year, nowAlmaty.year + 1];
}

function rangeMonths(from: number, to: number): number[] {
  const out: number[] = [];
  for (let m = from; m <= to; m++) out.push(m);
  return out;
}

/**
 * Parses a date/time string into Almaty local time `YYYY-MM-DD HH:mm:ss`.
 * TZ-aware values (`Z`, `+00:00`, `+05:00`) are converted to UTC+5.
 * TZ-naive values (`YYYY-MM-DD HH:mm:ss` from OWS GraphQL) are treated as Almaty (+05:00).
 */
export function parseAlmatyDateTime(raw: string | null | undefined): string | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;

  if (TZ_SUFFIX_RE.test(text)) {
    const parsed = Date.parse(text);
    if (!Number.isFinite(parsed)) return null;
    return new Date(parsed + ALMATY_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");
  }

  const match = NAIVE_DT_RE.exec(text);
  if (!match) return null;
  return `${match[1]} ${match[2]}:${match[3] ?? "00"}`;
}

export function isAlmatyDateTimeExpired(
  endAlmaty: string | null | undefined,
  nowAlmaty: AlmatyNow
): boolean {
  const normalized = parseAlmatyDateTime(endAlmaty);
  if (!normalized) return false;
  return normalized < nowAlmaty.isoDateTime;
}

export function extractSubjectIds(raw: unknown): number[] {
  if (raw == null) return [];
  if (typeof raw === "number" && Number.isFinite(raw)) return [raw];
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) return [Number(raw.trim())];
  if (Array.isArray(raw)) {
    return raw.flatMap((entry) => extractSubjectIds(entry));
  }
  if (typeof raw === "object" && "id" in raw) {
    return extractSubjectIds((raw as { id?: unknown }).id);
  }
  return [];
}

export function matchesTruPrefixes(
  truCode: string | null | undefined,
  prefixes: readonly string[]
): boolean {
  if (prefixes.length === 0) return true;
  const code = String(truCode ?? "").trim();
  if (!code) return false;
  return prefixes.some((prefix) => code.startsWith(prefix));
}

export function isGoodsTruCode(truCode: string | null | undefined): boolean {
  const clean = String(truCode ?? "").trim();
  return Boolean(clean) && GOODS_TRU_PREFIXES.some((prefix) => clean.startsWith(prefix));
}

export interface WorkServiceCheckInput {
  readonly purchaseSubjectId: unknown;
  readonly truCode?: string | null;
  readonly name?: string | null;
}

export interface WorkServiceDecision {
  readonly drop: boolean;
  readonly reason: string | null;
}

/**
 * Smart work/service filter:
 * 1. Check official zakup.gov.kz `purchase_subject_id` (1=Товар, 2=Работа, 3=Услуга).
 *    If it contains 2 or 3 and does NOT contain 1 -> drop.
 * 2. If it explicitly contains 1 AND ENSTRU matches our goods prefixes -> keep,
 *    unless the item name itself starts with "услуги"/"работы" (never drop just
 *    because of "с монтажом / с установкой" in a goods description).
 * 3. Otherwise apply phrase matching for work/service keywords.
 */
export function checkWorkOrService(input: WorkServiceCheckInput): WorkServiceDecision {
  const subjectIds = extractSubjectIds(input.purchaseSubjectId);
  const hasGoods = subjectIds.includes(1);
  const hasWorkOrService = subjectIds.includes(2) || subjectIds.includes(3);

  if (hasWorkOrService && !hasGoods) {
    return { drop: true, reason: `purchase_subject_id=[${subjectIds.join(",")}]` };
  }

  const name = String(input.name ?? "").normalize("NFKC").replace(/ё/gi, "е").trim();
  if (hasGoods && isGoodsTruCode(input.truCode)) {
    if (name && LEADING_WORK_SERVICE_RE.test(name)) {
      return { drop: true, reason: "leading_work_service_name" };
    }
    return { drop: false, reason: null };
  }

  if (name && WORK_SERVICE_PHRASES_RE.test(name)) {
    return { drop: true, reason: "work_service_phrase" };
  }

  return { drop: false, reason: null };
}

export function formatMonthWithYear(monthName: string | null | undefined, year: number): string {
  const cleaned = String(monthName ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) return String(year);
  if (YEAR_RE.test(cleaned)) return cleaned;
  return `${cleaned} ${year}`;
}

/**
 * Extracts the 4-digit plan year from a Bitrix24 plan deal:
 * checks month fields first, then falls back to DATE_CREATE year.
 */
export function extractDealPlanYear(deal: ExistingPlanDeal): number | null {
  for (const raw of [deal.UF_CRM_MONTH, deal.UF_CRM_1715597726664, deal.UF_CRM_1782386433277_IU_XLS]) {
    const match = YEAR_RE.exec(String(raw ?? ""));
    if (match) return Number(match[1]);
  }
  const created = ISO_DATE_RE.exec(String(deal.DATE_CREATE ?? ""))?.[1];
  return created ? Number(created.slice(0, 4)) : null;
}

export function dayOnly(raw: string | null | undefined): string {
  return ISO_DATE_RE.exec(String(raw ?? "").trim())?.[1] ?? "";
}

export function normalizeBin(raw: string | null | undefined): string | null {
  const digits = String(raw ?? "").replace(/\D/g, "");
  return digits.length === 12 ? digits : null;
}

export function parseDealAmount(raw: string | number | null | undefined): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const compact = String(raw ?? "").replace(/[\s\u00a0\u202f]+/g, "").replace(",", ".");
  if (!compact) return null;
  const parsed = Number(compact);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Determines the next assignee in strict 50/50 rotation (default 559 ↔ 2417)
 * based on the most recently created deal in cat=43 assigned to one of the queue members.
 */
export function nextLotQueueAssignee(
  deals: readonly ExistingLotDeal[],
  queue: readonly number[] = LOT_QUEUE_ASSIGNEES
): number {
  const allowed = new Set(queue.map(String));
  const candidates = deals
    .filter((deal) => allowed.has(String(deal.ASSIGNED_BY_ID ?? "").trim()))
    .sort((a, b) => Number(b.ID) - Number(a.ID));

  const latest = candidates[0];
  if (!latest) return queue[0];
  return advanceQueue(Number(latest.ASSIGNED_BY_ID), queue);
}

export function advanceQueue(
  current: number,
  queue: readonly number[] = LOT_QUEUE_ASSIGNEES
): number {
  const idx = queue.indexOf(current);
  if (idx < 0) return queue[0];
  return queue[(idx + 1) % queue.length];
}
