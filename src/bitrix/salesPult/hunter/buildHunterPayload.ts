import { calculatePersonalPace, DEFAULT_HOLIDAYS, isWorkDay } from "../pace.js";
import type { ManagerVariant } from "../variants/manager.js";
import type { PultManagerView } from "../types.js";
import type { RegisterRow, RegisterSuccessView } from "../register/types.js";
import type {
  HunterDailyDealDetail,
  HunterDailyPoint,
  HunterDashboardPayload,
  HunterMonthHistoryItem
} from "./types.js";
import { buildHunterActivities, buildHunterCommercialSummary, resolveManagerTargets } from "./pace.js";
import { buildHunterDebts } from "./debts.js";
import { buildHunterPriorities } from "./priorities.js";
import { buildHunterOpportunities } from "./opportunities.js";
import { buildHunterChatReport } from "./chatReport.js";

const SHORT_MONTHS = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

function findManager(variant: ManagerVariant): { manager: PultManagerView; groupId: string } {
  const viewerId = variant.pult.viewer?.kind === "manager" ? variant.pult.viewer.managerId : "";
  for (const g of variant.pult.groups) {
    const found = g.managers.find((m) => m.id === viewerId) ?? g.managers[0];
    if (found) return { manager: found, groupId: g.id };
  }
  throw new Error(`Manager ${viewerId} not found in filtered ManagerVariant`);
}

function toDealDetail(row: RegisterRow): HunterDailyDealDetail {
  return {
    customer: row.customer,
    product: row.product,
    sale: row.sale,
    val: row.val,
    bonusMop: row.bonusMop,
    channel: row.channel,
    partner: Boolean(row.partner)
  };
}

function buildDailyAndWeekly(
  asOfDate: string,
  generatedAt: string,
  holidays: readonly string[] | undefined,
  revenuePlan: number,
  manager: PultManagerView,
  register: RegisterSuccessView | null
): {
  daily: HunterDailyPoint[];
  weekly: HunterDashboardPayload["results"]["weekly"];
} {
  const [year, month, currentDay] = asOfDate.split("-").map(Number);
  const holidaysSet = holidays ? new Set(holidays) : DEFAULT_HOLIDAYS;
  const paceCtx = calculatePersonalPace(asOfDate, generatedAt, holidaysSet);
  const daysCount = Math.max(1, Math.min(currentDay, paceCtx.daysInMonth));

  const regByDate = new Map<string, RegisterRow[]>();
  for (const row of register?.rows ?? []) {
    if (row.partner) continue;
    const list = regByDate.get(row.date) ?? [];
    list.push(row);
    regByDate.set(row.date, list);
  }

  const dailyActByDate = new Map((manager.daily ?? []).map((d) => [d.date, d]));
  const totalWorkDays = Math.max(1, paceCtx.workDays.length);
  let workDaysPassed = 0;
  let cumSale = 0;
  let cumContracts = 0;

  const daily: HunterDailyPoint[] = [];
  for (let day = 1; day <= daysCount; day++) {
    const date = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const isWork = isWorkDay(year, month, day, holidaysSet);
    if (isWork) workDaysPassed++;
    const rows = regByDate.get(date) ?? [];
    const act = dailyActByDate.get(date);
    const sale = rows.reduce((s, r) => s + r.sale, 0);
    const contracts = rows.length > 0 ? rows.length : (act?.contracts ?? 0);
    cumSale += sale;
    cumContracts += contracts;
    const planLine = revenuePlan > 0 ? Math.round((revenuePlan * workDaysPassed) / totalWorkDays) : 0;

    daily.push({
      date,
      day,
      label: `${day} ${SHORT_MONTHS[month - 1] ?? ""}`.trim(),
      isWeekend: !isWork,
      calls: act?.calls ?? 0,
      attempts: act?.attempts ?? 0,
      proposals: act?.proposals ?? 0,
      contracts,
      sale,
      cumSale,
      cumContracts,
      planLine,
      deals: rows.map(toDealDetail)
    });
  }

  // Группировка по календарным неделям (Пн..Вс)
  const weekly: HunterDashboardPayload["results"]["weekly"] = [];
  let bucket: HunterDailyPoint[] = [];
  const flushWeek = () => {
    if (!bucket.length) return;
    const from = bucket[0];
    const to = bucket[bucket.length - 1];
    weekly.push({
      weekLabel: from.day === to.day ? from.label : `${from.day}–${to.label}`,
      from: from.date,
      to: to.date,
      sale: bucket.reduce((s, d) => s + d.sale, 0),
      cumSale: to.cumSale,
      contracts: bucket.reduce((s, d) => s + d.contracts, 0),
      calls: bucket.reduce((s, d) => s + d.calls, 0),
      deals: bucket.flatMap((d) => d.deals)
    });
    bucket = [];
  };

  for (const pt of daily) {
    const dow = new Date(Date.UTC(year, month - 1, pt.day)).getUTCDay();
    if (dow === 1 && bucket.length > 0) flushWeek();
    bucket.push(pt);
  }
  flushWeek();

  return { daily, weekly };
}

function buildMonthlyHistory(register: RegisterSuccessView | null): HunterMonthHistoryItem[] {
  if (!register) return [];
  const history = register.history?.months ?? [];
  const items: HunterMonthHistoryItem[] = history.map((m) => ({
    month: m.month,
    label: m.label,
    sale: m.sale,
    plan: m.plan,
    planPct: m.planPct !== null ? Math.round(m.planPct) : null,
    val: m.val,
    marginPct: m.margin !== null ? Math.round(m.margin * 1000) / 10 : null,
    contracts: m.contracts
  }));

  if (!items.some((i) => i.month === register.month)) {
    const plan = register.total.plan;
    const sale = register.total.sale;
    const val = register.total.hasVal ? register.total.val : null;
    items.push({
      month: register.month,
      label: register.month,
      sale,
      plan,
      planPct: plan > 0 ? Math.round((sale / plan) * 100) : null,
      val,
      marginPct: val !== null && sale > 0 ? Math.round((val / sale) * 1000) / 10 : null,
      contracts: register.total.contracts
    });
  }

  return items.sort((a, b) => a.month.localeCompare(b.month)).slice(-6);
}

/**
 * Собирает строго санитизированный allowlist-payload личного дашборда хантера.
 * Никаких `...rest`-спредов, чужих имён, бонуса РОП, Финансов или Конкурентов.
 */
export function buildHunterDashboardPayload(variant: ManagerVariant): HunterDashboardPayload {
  const { manager, groupId } = findManager(variant);
  const pult = variant.pult;
  const view = variant.view;
  const register: RegisterSuccessView | null =
    variant.reg.register && !("error" in variant.reg.register && variant.reg.register.error !== undefined)
      ? (variant.reg.register as RegisterSuccessView)
      : null;

  const absences = pult.hunterConfig?.absences?.[manager.id];
  const targets = resolveManagerTargets(pult.targets, pult.hunterConfig?.managerTargets?.[manager.id]);

  const { commercial, paceCtx } = buildHunterCommercialSummary({
    asOfDate: pult.asOfDate,
    generatedAt: pult.generatedAt,
    holidays: pult.holidays,
    absences,
    manager,
    targets,
    register
  });

  const activities = buildHunterActivities({
    manager,
    targets,
    paceCtx,
    callsAvailable: pult.callsAvailable,
    proposalsTracked: Boolean(pult.proposalsTracked),
    meetingsTracked: Boolean(pult.meetingsTracked),
    monthContractsOverride: register ? register.total.contracts : undefined,
    monthPartnerContracts: register?.partner?.contracts ?? 0,
    monthRevenueOverride: register ? register.total.sale : undefined
  });

  const { buckets: debts, total: debtsTotal, newPlanDealIds } = buildHunterDebts({
    portal: pult.portal,
    manager,
    reconciliation: variant.reg.reconciliation ?? pult.contractSource?.reconciliation,
    register,
    outcomeMismatches: pult.outcomeMismatches,
    plans: pult.plans
  });

  const { top3, moreActions, totalActions } = buildHunterPriorities({
    portal: pult.portal,
    manager,
    debts,
    radar: pult.radar
  });

  const { daily, weekly } = buildDailyAndWeekly(
    pult.asOfDate,
    pult.generatedAt,
    pult.holidays,
    commercial.revenuePlan,
    manager,
    register
  );

  const monthly = buildMonthlyHistory(register);
  const rows = (register?.rows ?? []).map(toDealDetail);

  const opportunities = buildHunterOpportunities({
    portal: pult.portal,
    manager,
    plans: pult.plans,
    radar: pult.radar,
    marketHints: pult.marketHints,
    commercial,
    newPlanDealIds
  });

  const chatReport = buildHunterChatReport({
    asOfDate: pult.asOfDate,
    managerName: manager.name,
    commercial,
    dayActivities: activities.day,
    debts,
    top3
  });

  return {
    viewer: {
      kind: "manager",
      managerId: manager.id,
      name: manager.name,
      group: groupId
    },
    portal: pult.portal,
    freshness: {
      asOfDate: pult.asOfDate,
      generatedAt: pult.generatedAt,
      dateLabel: view.dateLabel,
      wdLabel: view.wdLabel,
      monthFillPct: view.monthFillPct,
      registerAsOf: register?.asOf ?? null,
      registerFile: register?.file ?? null,
      radarAsOf: pult.radar?.asOf ?? null,
      plansAsOf: pult.plans?.asOf ?? null,
      callsAvailable: pult.callsAvailable,
      ...(pult.callsError ? { callsError: pult.callsError } : {})
    },
    commercial,
    day: {
      activities,
      debts,
      debtsTotal,
      top3,
      moreActions,
      totalActions
    },
    results: {
      daily,
      weekly,
      monthly,
      rows,
      chatReport
    },
    opportunities
  };
}
