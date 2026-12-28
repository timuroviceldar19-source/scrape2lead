import { cleanTaskTitle, formatMoney, pluralDays } from "../format.js";
import type { PultManagerView, WonLostMismatchDeal } from "../types.js";
import type { ContractReconciliation } from "../contracts.js";
import type { PlansMonitorView } from "../plans/types.js";
import type { RegisterSuccessView } from "../register/types.js";
import type { HunterDebtBucket, HunterDebtItem } from "./types.js";
import { buildDealUrl, safeHttpsUrl } from "./urls.js";

const BUCKET_ITEM_LIMIT = 25;

export interface BuildDebtsInput {
  portal: string;
  manager: PultManagerView;
  reconciliation?: ContractReconciliation;
  register?: RegisterSuccessView | null;
  outcomeMismatches?: readonly WonLostMismatchDeal[];
  plans?: PlansMonitorView | null;
}

export function buildHunterDebts(input: BuildDebtsInput): {
  buckets: HunterDebtBucket[];
  total: number;
  newPlanDealIds: ReadonlySet<string>;
} {
  const { portal, manager, reconciliation, register, outcomeMismatches = [], plans } = input;
  const debts = manager.debts;
  const topTaskByDeal = new Map((manager.topTasks ?? []).map((t) => [t.dealId, t]));

  // 1. Просроченные дела (сначала обогащённые из topTasks, затем overdueList и >30 дн.)
  const seenOverdue = new Set<string>();
  const overdueItems: HunterDebtItem[] = [];
  const pushOverdue = (
    dealId: string,
    title: string,
    amount: number,
    overdueDays: number | undefined,
    subject?: string,
    contactedNote?: string | null
  ) => {
    if (seenOverdue.has(dealId)) return;
    seenOverdue.add(dealId);
    overdueItems.push({
      id: `overdue:${dealId}`,
      dealId,
      title: cleanTaskTitle({ title }).title,
      subtitle: [subject || "Просроченное дело", contactedNote].filter(Boolean).join(" · "),
      amount,
      badge: overdueDays ? `просроч. ${pluralDays(overdueDays)}` : "просрочено",
      cls: "bad",
      dealUrl: buildDealUrl(portal, dealId),
      portalUrl: null
    });
  };

  for (const t of manager.topTasks ?? []) {
    if (t.isOverdue || t.kind === "overdue") {
      pushOverdue(t.dealId, t.title, t.amount, t.overdueDays, t.subject, t.contactedAfterDeadlineNote);
    }
  }
  for (const t of debts?.overdueList ?? []) {
    const rich = topTaskByDeal.get(t.dealId);
    pushOverdue(t.dealId, t.title, t.amount, t.overdueDays, rich?.subject, rich?.contactedAfterDeadlineNote);
  }
  for (const t of debts?.overdueOverMonthTasks ?? []) {
    pushOverdue(t.dealId, t.title, t.amount, t.overdueDays, t.subject);
  }
  const overdueTotal = Math.max(debts?.overdue ?? 0, overdueItems.length);

  // 2. Выигранные закупки без актуализации CRM
  const wonItems: HunterDebtItem[] = [];
  const seenWon = new Set<string>();
  for (const d of debts?.wonOnPortalNotClosedDeals ?? []) {
    if (seenWon.has(d.dealId)) continue;
    seenWon.add(d.dealId);
    wonItems.push({
      id: `won:${d.dealId}`,
      dealId: d.dealId,
      title: cleanTaskTitle({ title: d.title, planNumber: d.planNumber ?? undefined }).title,
      subtitle: d.portalSignDate ? `Договор на портале от ${d.portalSignDate}` : "Выиграно на портале — перевести в Успех",
      amount: d.amount,
      badge: "закрыть в CRM",
      cls: "bad",
      dealUrl: buildDealUrl(portal, d.dealId),
      portalUrl: null
    });
  }
  for (const m of outcomeMismatches) {
    if (seenWon.has(m.id)) continue;
    seenWon.add(m.id);
    wonItems.push({
      id: `mismatch:${m.id}`,
      dealId: m.id,
      title: cleanTaskTitle({ title: m.title }).title,
      subtitle: `Расхождение статуса CRM и портала (${m.outcome})`,
      amount: m.amount,
      badge: "проверить статус",
      cls: "bad",
      dealUrl: buildDealUrl(portal, m.id),
      portalUrl: null
    });
  }
  const wonTotal = Math.max(debts?.wonOnPortalNotClosed ?? 0, wonItems.length);

  // 3. Новые необработанные планы (собираем до noNextAction, чтобы исключить двойной учёт!)
  const newPlanDealIds = new Set<string>();
  const newPlanItems: HunterDebtItem[] = [];
  for (const t of debts?.newDealsList ?? []) {
    if (newPlanDealIds.has(t.dealId)) continue;
    newPlanDealIds.add(t.dealId);
    newPlanItems.push({
      id: `new:${t.dealId}`,
      dealId: t.dealId,
      title: cleanTaskTitle({ title: t.title, planNumber: t.planNumber ?? undefined }).title,
      subtitle: t.ageDays > 1 ? `Без первого касания ${pluralDays(t.ageDays)}` : "Новый план — нужно первое касание",
      amount: t.amount,
      badge: t.ageDays > 1 ? `${t.ageDays} раб. дн.` : "новый",
      cls: t.ageDays > 1 ? "warn" : "idle",
      dealUrl: buildDealUrl(portal, t.dealId),
      portalUrl: null
    });
  }
  const allOpenPlans = [...(plans?.ip?.openPlans ?? []), ...(plans?.kt?.openPlans ?? [])];
  for (const p of allOpenPlans) {
    if (!p.isNewStage || newPlanDealIds.has(p.id)) continue;
    newPlanDealIds.add(p.id);
    newPlanItems.push({
      id: `plan-new:${p.id}`,
      dealId: p.id,
      title: `${p.customerName} — ${p.itemName}`,
      subtitle: `План ${p.planNumber || p.id} · ${p.month}`,
      amount: p.sum,
      badge: "новый план",
      cls: "warn",
      dealUrl: safeHttpsUrl(p.dealUrl) ?? buildDealUrl(portal, p.id),
      portalUrl: safeHttpsUrl(p.planUrl)
    });
  }
  const newPlansTotal = Math.max(debts?.newDeals ?? 0, newPlanItems.length);

  // 4. Отсутствие следующего действия (строго без сделок из newPlanDealIds, просроченных и выигранных!)
  const noNextItems: HunterDebtItem[] = [];
  const seenNoNext = new Set<string>();
  for (const d of manager.noNextActionDeals ?? []) {
    if (newPlanDealIds.has(d.id) || seenOverdue.has(d.id) || seenWon.has(d.id) || seenNoNext.has(d.id)) {
      continue;
    }
    seenNoNext.add(d.id);
    noNextItems.push({
      id: `nonext:${d.id}`,
      dealId: d.id,
      title: cleanTaskTitle({ title: d.title, planNumber: d.planNumber ?? undefined }).title,
      subtitle: d.planNumber ? `План ${d.planNumber} · нет запланированного дела` : "Открытая сделка без запланированного шага",
      amount: d.amount,
      badge: "нет шага",
      cls: "warn",
      dealUrl: buildDealUrl(portal, d.id),
      portalUrl: null
    });
  }

  // 5. Расхождения CRM ↔ ОП
  const crmOpItems: HunterDebtItem[] = [];
  const seenCrmOp = new Set<string>();
  for (const c of reconciliation?.closedNotInRegister ?? []) {
    const key = `crm:${c.dealId}`;
    if (seenCrmOp.has(key)) continue;
    seenCrmOp.add(key);
    crmOpItems.push({
      id: key,
      dealId: c.dealId,
      title: cleanTaskTitle({ title: c.title }).title,
      subtitle: `Закрыта в CRM (${c.date}), ещё нет в реестре ОП`,
      amount: c.amount,
      badge: "нет в ОП",
      cls: "warn",
      dealUrl: buildDealUrl(portal, c.dealId),
      portalUrl: null
    });
  }
  for (const dup of reconciliation?.possibleDuplicates ?? []) {
    const key = `dup:${dup.dealId}`;
    if (seenCrmOp.has(key)) continue;
    seenCrmOp.add(key);
    crmOpItems.push({
      id: key,
      dealId: dup.dealId,
      title: cleanTaskTitle({ title: dup.title }).title,
      subtitle: "Возможный дубль в CRM (проверить сопоставление с ОП)",
      badge: "дубль?",
      cls: "warn",
      dealUrl: buildDealUrl(portal, dup.dealId),
      portalUrl: null
    });
  }
  for (const miss of register?.missing ?? []) {
    const key = `regmiss:${miss.date}:${miss.customer}:${miss.sale}`;
    if (seenCrmOp.has(key)) continue;
    seenCrmOp.add(key);
    crmOpItems.push({
      id: key,
      title: `${miss.customer} (${miss.products.slice(0, 2).join(", ") || "договор"})`,
      subtitle: `Есть в реестре ОП от ${miss.date} (${formatMoney(miss.sale)}), не найдено в CRM`,
      amount: miss.sale,
      badge: "нет в CRM",
      cls: "warn",
      dealUrl: null,
      portalUrl: null
    });
  }

  const makeBucket = (
    key: HunterDebtBucket["key"],
    label: string,
    items: HunterDebtItem[],
    totalCount: number,
    nonEmptyCls: HunterDebtBucket["cls"]
  ): HunterDebtBucket => ({
    key,
    label,
    count: totalCount,
    cls: totalCount > 0 ? nonEmptyCls : "good",
    items: items.slice(0, BUCKET_ITEM_LIMIT),
    overflow: Math.max(0, totalCount - Math.min(items.length, BUCKET_ITEM_LIMIT))
  });

  const buckets: HunterDebtBucket[] = [
    makeBucket("wonNoCrm", "Выиграно без CRM", wonItems, wonTotal, "bad"),
    makeBucket("overdue", "Просроченные дела", overdueItems, overdueTotal, "bad"),
    makeBucket("noNextAction", "Без след. шага", noNextItems, noNextItems.length, "warn"),
    makeBucket("crmOpMismatch", "Расхождения CRM ↔ ОП", crmOpItems, crmOpItems.length, "warn"),
    makeBucket("newPlans", "Новые планы", newPlanItems, newPlansTotal, "warn")
  ];

  const total = buckets.reduce((sum, b) => sum + b.count, 0);
  return { buckets, total, newPlanDealIds };
}
