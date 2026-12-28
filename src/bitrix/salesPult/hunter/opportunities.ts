import { cleanTaskTitle, formatMoney } from "../format.js";
import type { PultManagerView, PultMarketHints } from "../types.js";
import type { PlanDealItem, PlansMonitorView } from "../plans/types.js";
import type { RadarCard, RadarView } from "../radar/types.js";
import type {
  HunterCommercialSummary,
  HunterOpportunitiesAnalytics,
  HunterOpportunityItem
} from "./types.js";
import { buildDealUrl, safeHttpsUrl } from "./urls.js";

const MONTH_SHORT = ["Янв", "Фев", "Мар", "Апр", "Май", "Июн", "Июл", "Авг", "Сен", "Окт", "Ноя", "Дек"];

function formatMonthLabel(ym: string): string {
  const m = ym.match(/^(\d{4})-(\d{2})$/);
  if (!m) return ym;
  return `${MONTH_SHORT[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

function buildPastCustomerSet(hints?: PultMarketHints): Set<string> {
  const set = new Set<string>();
  for (const group of [hints?.ip, hints?.kt]) {
    for (const c of group?.customers ?? []) {
      if (c.us > 0 && c.bin) set.add(c.bin);
    }
  }
  return set;
}

export interface BuildOpportunitiesInput {
  portal: string;
  manager: PultManagerView;
  plans?: PlansMonitorView | null;
  radar?: RadarView | null;
  marketHints?: PultMarketHints;
  commercial: HunterCommercialSummary;
  newPlanDealIds: ReadonlySet<string>;
}

export function buildHunterOpportunities(input: BuildOpportunitiesInput): {
  hasKt: boolean;
  buckets: {
    new: HunterOpportunityItem[];
    inWork: HunterOpportunityItem[];
    upcoming: HunterOpportunityItem[];
    noNextAction: HunterOpportunityItem[];
  };
  analytics: HunterOpportunitiesAnalytics;
} {
  const { portal, manager, plans, radar, marketHints, commercial, newPlanDealIds } = input;
  const pastBins = buildPastCustomerSet(marketHints);

  const newItems: HunterOpportunityItem[] = [];
  const inWorkItems: HunterOpportunityItem[] = [];
  const upcomingItems: HunterOpportunityItem[] = [];
  const noNextItems: HunterOpportunityItem[] = [];

  const seenUpcoming = new Set<string>();
  const addRadarCard = (card: RadarCard, productGroup: "ИП" | "КТ", bucket: "upcoming" | "inWork") => {
    const key = `${bucket}:${card.lotNumber || card.id}`;
    if (bucket === "upcoming" && seenUpcoming.has(key)) return;
    if (bucket === "upcoming") seenUpcoming.add(key);

    const item: HunterOpportunityItem = {
      id: `radar:${card.lotNumber || card.id}`,
      bucket,
      kind: card.lotNumber ? "lot" : "plan",
      kindLabel: card.lotNumber ? "Лот" : "План",
      productGroup,
      title: card.itemName || card.title,
      customer: card.customerName,
      customerBin: card.customerBin || undefined,
      amount: card.sum,
      status: card.isToday ? "Подача сегодня" : card.isWithin48h ? "Подача ≤ 48 ч" : card.status || "На радаре",
      statusCls: card.isToday ? "bad" : card.isWithin48h ? "warn" : "idle",
      deadlineLabel: card.endAt ? card.endAt.slice(0, 16).replace("T", " ") : "—",
      endAtIso: card.endAt ?? null,
      planNumber: card.planNumber ?? null,
      lotNumber: card.lotNumber ?? null,
      dealUrl: safeHttpsUrl(card.dealUrl) ?? buildDealUrl(portal, card.id),
      portalUrl: safeHttpsUrl(card.lotUrl ?? card.announceUrl ?? card.linkedPlans?.[0]?.planUrl),
      portalLabel: card.lotUrl ? "Лот ЭГЗ" : "Портал ЭГЗ",
      boughtFromUsBefore: Boolean(card.customerBin && pastBins.has(card.customerBin))
    };
    if (bucket === "upcoming") upcomingItems.push(item);
    else inWorkItems.push(item);
  };

  if (radar && !radar.error) {
    for (const [grp, view] of [["ИП", radar.ip], ["КТ", radar.kt]] as const) {
      for (const c of view?.submitToday ?? []) addRadarCard(c, grp, "upcoming");
      for (const c of view?.discussion ?? []) addRadarCard(c, grp, "inWork");
      for (const c of view?.secondChance ?? []) addRadarCard(c, grp, "inWork");
    }
  }

  const seenPlanIds = new Set<string>();
  const addPlan = (p: PlanDealItem, productGroup: "ИП" | "КТ") => {
    if (seenPlanIds.has(p.id)) return;
    seenPlanIds.add(p.id);
    const isNew = Boolean(p.isNewStage || newPlanDealIds.has(p.id));
    const item: HunterOpportunityItem = {
      id: `plan:${p.id}`,
      bucket: isNew ? "new" : "inWork",
      kind: "plan",
      kindLabel: "План",
      productGroup,
      title: p.itemName,
      customer: p.customerName,
      customerBin: p.customerBin || undefined,
      amount: p.sum,
      status: p.portalStatus || (isNew ? "Новый" : "В работе"),
      statusCls: isNew ? "warn" : "idle",
      deadlineLabel: formatMonthLabel(p.month),
      planNumber: p.planNumber || null,
      lotNumber: p.lotRefs?.[0] ?? null,
      dealUrl: safeHttpsUrl(p.dealUrl) ?? buildDealUrl(portal, p.id),
      portalUrl: safeHttpsUrl(p.planUrl),
      portalLabel: "План ЭГЗ",
      boughtFromUsBefore: Boolean(p.customerBin && pastBins.has(p.customerBin))
    };
    if (isNew) newItems.push(item);
    else inWorkItems.push(item);
  };

  for (const [grp, groupView] of [["ИП", plans?.ip], ["КТ", plans?.kt]] as const) {
    for (const p of groupView?.openPlans ?? []) addPlan(p, grp);
  }

  const seenNoNext = new Set<string>();
  for (const d of manager.noNextActionDeals ?? []) {
    if (newPlanDealIds.has(d.id) || seenNoNext.has(d.id)) continue;
    seenNoNext.add(d.id);
    noNextItems.push({
      id: `deal:${d.id}`,
      bucket: "noNextAction",
      kind: "deal",
      kindLabel: "Сделка",
      title: cleanTaskTitle({ title: d.title, planNumber: d.planNumber ?? undefined }).title,
      customer: d.planNumber ? `План ${d.planNumber}` : "Открытая сделка",
      amount: d.amount,
      status: "Без след. шага",
      statusCls: "warn",
      deadlineLabel: d.planMonth || "—",
      planNumber: d.planNumber ?? null,
      dealUrl: buildDealUrl(portal, d.id),
      portalUrl: null
    });
  }

  // Сортировка: горящие по времени, остальные по сумме desc
  newItems.sort((a, b) => b.amount - a.amount);
  inWorkItems.sort((a, b) => b.amount - a.amount);
  noNextItems.sort((a, b) => b.amount - a.amount);
  upcomingItems.sort((a, b) => (a.endAtIso || "9").localeCompare(b.endAtIso || "9") || (b.amount - a.amount));

  const hasKt = Boolean(
    (plans?.kt?.openPlans?.length ?? 0) > 0 ||
    (radar?.kt?.submitToday?.length ?? 0) > 0 ||
    (radar?.kt?.discussion?.length ?? 0) > 0 ||
    (radar?.kt?.secondChance?.length ?? 0) > 0
  );

  // Аналитика обеспеченности, конверсии и будущих месяцев
  const allOpenPlans = [...(plans?.ip?.openPlans ?? []), ...(plans?.kt?.openPlans ?? [])];
  const openPipelineItems = new Map<string, number>();
  for (const item of [...upcomingItems, ...newItems, ...inWorkItems, ...noNextItems]) {
    const key = item.planNumber || item.lotNumber || item.id;
    openPipelineItems.set(key, Math.max(openPipelineItems.get(key) ?? 0, item.amount));
  }
  const openPipelineSum = Array.from(openPipelineItems.values()).reduce((s, v) => s + v, 0);
  const openPipelineCount = openPipelineItems.size;

  const coverageRatio = commercial.remaining > 0
    ? Math.round((openPipelineSum / commercial.remaining) * 10) / 10
    : null;
  const coverageLabel = commercial.remaining <= 0
    ? "План месяца уже закрыт"
    : coverageRatio !== null
      ? `${coverageRatio}× к остатку плана (${formatMoney(openPipelineSum)} при остатке ${formatMoney(commercial.remaining)})`
      : "Нет открытого пайплайна";

  const sumFunnel = (field: "plans" | "lots" | "won") => ({
    count: (plans?.ip?.funnel?.[field]?.count ?? 0) + (plans?.kt?.funnel?.[field]?.count ?? 0),
    sum: (plans?.ip?.funnel?.[field]?.sum ?? 0) + (plans?.kt?.funnel?.[field]?.sum ?? 0)
  });
  const fPlans = sumFunnel("plans");
  const fLots = sumFunnel("lots");
  const fWon = sumFunnel("won");
  const decidedCount =
    (plans?.ip?.total?.wonCount ?? 0) + (plans?.ip?.total?.lostCount ?? 0) +
    (plans?.kt?.total?.wonCount ?? 0) + (plans?.kt?.total?.lostCount ?? 0);

  const monthMap = new Map<string, { count: number; sum: number }>();
  for (const p of allOpenPlans) {
    if (!p.month) continue;
    const prev = monthMap.get(p.month) ?? { count: 0, sum: 0 };
    monthMap.set(p.month, { count: prev.count + 1, sum: prev.sum + p.sum });
  }
  const futureMonths = Array.from(monthMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, 6)
    .map(([month, data]) => ({
      month,
      label: formatMonthLabel(month),
      count: data.count,
      sum: data.sum
    }));

  const forecastSummary = commercial.hasForecast && commercial.forecastPct !== null
    ? `При текущем темпе к концу месяца ≈ ${formatMoney(commercial.forecastRevenue)} (${commercial.forecastPct}% от плана ${formatMoney(commercial.revenuePlan)}).`
    : commercial.revenuePlan > 0
      ? `Прогноз появится после 3 отработанных дней месяца. Осталось ${formatMoney(commercial.remaining)}.`
      : "Индивидуальный план в ОП не задан — прогноз по выручке недоступен.";

  return {
    hasKt,
    buckets: {
      new: newItems,
      inWork: inWorkItems,
      upcoming: upcomingItems,
      noNextAction: noNextItems
    },
    analytics: {
      openPipelineSum,
      openPipelineCount,
      coverageRatio,
      coverageLabel,
      funnel: {
        plansCount: fPlans.count,
        plansSum: fPlans.sum,
        lotsCount: fLots.count,
        lotsSum: fLots.sum,
        wonCount: fWon.count,
        wonSum: fWon.sum,
        decidedCount,
        planToLotPct: fPlans.count > 0 ? Math.round((fLots.count / fPlans.count) * 100) : null,
        lotToWinPct: fLots.count > 0 ? Math.round((fWon.count / fLots.count) * 100) : null,
        isSmallSample: decidedCount < 10
      },
      futureMonths,
      forecastSummary
    }
  };
}
