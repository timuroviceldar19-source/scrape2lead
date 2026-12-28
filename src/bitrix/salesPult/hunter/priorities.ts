import { cleanTaskTitle, formatMoney, pluralDays } from "../format.js";
import type { PultManagerView } from "../types.js";
import type { RadarCard, RadarView } from "../radar/types.js";
import type { HunterDebtBucket, HunterPriorityAction } from "./types.js";
import { buildDealUrl, safeHttpsUrl } from "./urls.js";

const TOP_LIMIT = 3;
const MAX_TOTAL_ACTIONS = 20;

interface Candidate extends Omit<HunterPriorityAction, "rank"> {
  weight: number;
  dedupeKey: string;
}

function collectRadarHotCards(radar: RadarView | null | undefined): RadarCard[] {
  if (!radar || radar.error) return [];
  return [
    ...(radar.ip?.submitToday ?? []),
    ...(radar.kt?.submitToday ?? [])
  ];
}

function formatHoursLeft(hoursLeft: number | null | undefined, isToday: boolean | undefined): string {
  if (typeof hoursLeft === "number" && Number.isFinite(hoursLeft)) {
    if (hoursLeft <= 0) return "Срок сейчас";
    if (hoursLeft < 1) return `Осталось ${Math.max(1, Math.round(hoursLeft * 60))} мин`;
    if (hoursLeft < 24) return `Осталось ${Math.round(hoursLeft)} ч`;
    return `Осталось ${Math.round(hoursLeft / 24)} дн.`;
  }
  return isToday ? "Подача сегодня" : "Ближайший срок";
}

export interface BuildPrioritiesInput {
  portal: string;
  manager: PultManagerView;
  debts: readonly HunterDebtBucket[];
  radar?: RadarView | null;
}

export function buildHunterPriorities(input: BuildPrioritiesInput): {
  top3: HunterPriorityAction[];
  moreActions: HunterPriorityAction[];
  totalActions: number;
} {
  const { portal, manager, debts, radar } = input;
  const candidates: Candidate[] = [];
  const byKey = Object.fromEntries(debts.map((b) => [b.key, b])) as Record<string, HunterDebtBucket | undefined>;

  // 1. Выигранные закупки без закрытия в CRM (вес 100)
  for (const item of byKey.wonNoCrm?.items ?? []) {
    candidates.push({
      weight: 100,
      dedupeKey: item.dealId ? `deal:${item.dealId}` : item.id,
      id: item.id,
      dealId: item.dealId,
      category: "won_no_crm",
      categoryLabel: "Выиграно — закрыть CRM",
      severity: "bad",
      title: item.title,
      subtitle: item.subtitle,
      amount: item.amount ?? 0,
      dueLabel: item.badge,
      dealUrl: item.dealUrl,
      portalUrl: item.portalUrl
    });
  }

  // 2. Горящие лоты на радаре (подача сегодня / ≤48ч) (вес 90 / 85)
  for (const card of collectRadarHotCards(radar)) {
    const dealId = card.id ? String(card.id) : undefined;
    const isUrgent = Boolean(card.isToday || (typeof card.hoursLeft === "number" && card.hoursLeft <= 6));
    candidates.push({
      weight: isUrgent ? 92 : 84,
      dedupeKey: dealId ? `deal:${dealId}` : `lot:${card.lotNumber || card.title}`,
      id: `radar:${card.lotNumber || card.id}`,
      dealId,
      category: "deadline_hot",
      categoryLabel: card.isToday ? "Подача сегодня" : "Подача ≤ 48 ч",
      severity: isUrgent ? "bad" : "warn",
      title: `${card.customerName} — ${card.itemName || card.title}`,
      subtitle: [card.method || "Закупка", card.lotNumber ? `лот ${card.lotNumber}` : card.planNumber ? `план ${card.planNumber}` : ""].filter(Boolean).join(" · "),
      amount: card.sum,
      dueLabel: formatHoursLeft(card.hoursLeft, card.isToday),
      dealUrl: safeHttpsUrl(card.dealUrl) ?? buildDealUrl(portal, dealId),
      portalUrl: safeHttpsUrl(card.lotUrl ?? card.announceUrl ?? card.linkedPlans?.[0]?.planUrl),
      portalLabel: card.lotUrl ? "Лот ЭГЗ" : "Портал ЭГЗ",
      endAtIso: card.endAt ?? null
    });
  }

  // 3. Просроченные дела (вес 80)
  for (const item of byKey.overdue?.items ?? []) {
    candidates.push({
      weight: 80,
      dedupeKey: item.dealId ? `deal:${item.dealId}` : item.id,
      id: item.id,
      dealId: item.dealId,
      category: "overdue",
      categoryLabel: "Просроченное дело",
      severity: "bad",
      title: item.title,
      subtitle: item.subtitle,
      amount: item.amount ?? 0,
      dueLabel: item.badge,
      dealUrl: item.dealUrl,
      portalUrl: item.portalUrl
    });
  }

  // 4. Расхождения CRM ↔ ОП (вес 70)
  for (const item of byKey.crmOpMismatch?.items ?? []) {
    candidates.push({
      weight: 70,
      dedupeKey: item.dealId ? `deal:${item.dealId}` : item.id,
      id: item.id,
      dealId: item.dealId,
      category: "crm_op_mismatch",
      categoryLabel: "Сверить CRM ↔ ОП",
      severity: "warn",
      title: item.title,
      subtitle: item.subtitle,
      amount: item.amount ?? 0,
      dueLabel: item.badge,
      dealUrl: item.dealUrl,
      portalUrl: item.portalUrl
    });
  }

  // 5. Новые необработанные планы (вес 60)
  for (const item of byKey.newPlans?.items ?? []) {
    candidates.push({
      weight: 60,
      dedupeKey: item.dealId ? `deal:${item.dealId}` : item.id,
      id: item.id,
      dealId: item.dealId,
      category: "new_plan",
      categoryLabel: "Новый план — взять в работу",
      severity: "warn",
      title: item.title,
      subtitle: item.subtitle,
      amount: item.amount ?? 0,
      dueLabel: item.badge,
      dealUrl: item.dealUrl,
      portalUrl: item.portalUrl,
      portalLabel: item.portalUrl ? "План ЭГЗ" : undefined
    });
  }

  // 6. Сделки без следующего шага (вес 50)
  for (const item of byKey.noNextAction?.items ?? []) {
    candidates.push({
      weight: 50,
      dedupeKey: item.dealId ? `deal:${item.dealId}` : item.id,
      id: item.id,
      dealId: item.dealId,
      category: "no_next_action",
      categoryLabel: "Поставить следующий шаг",
      severity: "warn",
      title: item.title,
      subtitle: item.subtitle,
      amount: item.amount ?? 0,
      dueLabel: item.badge,
      dealUrl: item.dealUrl,
      portalUrl: item.portalUrl
    });
  }

  // 7. Плановые дела на сегодня (вес 40)
  for (const t of manager.topTasks ?? []) {
    if (t.kind !== "today") continue;
    candidates.push({
      weight: 40,
      dedupeKey: `deal:${t.dealId}`,
      id: `today:${t.id}`,
      dealId: t.dealId,
      category: "today",
      categoryLabel: "Дело на сегодня",
      severity: "idle",
      title: cleanTaskTitle({ title: t.title, planNumber: t.planNumber ?? undefined }).title,
      subtitle: t.subject || "Запланировано на сегодня",
      amount: t.amount,
      dueLabel: t.overdueDays ? pluralDays(t.overdueDays) : "сегодня",
      dealUrl: buildDealUrl(portal, t.dealId),
      portalUrl: null
    });
  }

  // Сортировка: приоритет (вес desc) → сумма (desc), с дедупликацией по dealId
  candidates.sort((a, b) => (b.weight - a.weight) || (b.amount - a.amount));

  const seen = new Set<string>();
  const unique: HunterPriorityAction[] = [];
  for (const c of candidates) {
    if (seen.has(c.dedupeKey)) continue;
    seen.add(c.dedupeKey);
    const { weight: _w, dedupeKey: _k, ...action } = c;
    unique.push({ ...action, rank: unique.length + 1 });
  }

  const capped = unique.slice(0, MAX_TOTAL_ACTIONS);
  return {
    top3: capped.slice(0, TOP_LIMIT),
    moreActions: capped.slice(TOP_LIMIT),
    totalActions: unique.length
  };
}
