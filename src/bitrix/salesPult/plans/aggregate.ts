import type {
  NormalizedPlanDeal,
  PlanCutView,
  PlanDealItem,
  PlanFormerManagersItem,
  PlanFunnelView,
  PlanLifecycleStage,
  PlanLostToView,
  PlanLotSummary,
  PlanShareSlice,
  PlansGroupSliceView,
  PlansGroupView,
  PlansMonitorView
} from "./types.js";

const sum = (deals: NormalizedPlanDeal[]) => deals.reduce((s, d) => s + d.sum, 0);
const largest = <T extends { sum: number }>(items: T[]) => items.sort((a, b) => b.sum - a.sum);
const customerKey = (d: NormalizedPlanDeal) => d.customerBin || d.customerName || `deal:${d.id}`;
function buckets(deals: NormalizedPlanDeal[], key: (d: NormalizedPlanDeal) => string): NormalizedPlanDeal[][] {
  const map = new Map<string, NormalizedPlanDeal[]>();
  for (const d of deals) { const k = key(d); const list = map.get(k) || []; list.push(d); map.set(k, list); }
  return [...map.values()];
}

/** План действительно опубликован на портале (без `contract-draft` и проектов договоров). */
export function isTrulyPublishedPlan(
  d: Pick<NormalizedPlanDeal, "outcomeCategory" | "outcomeKey" | "portalStatus">
): boolean {
  if (d.outcomeCategory !== "published") return false;
  if (d.outcomeKey.startsWith("contract-draft:")) return false;
  if (d.outcomeKey.startsWith("published:")) return true;
  const status = (d.portalStatus || "").toLowerCase().replace(/ё/g, "е");
  if (/проект договора|договор/.test(status) && !status.includes("опубликован")) return false;
  return status.includes("опубликован");
}

export function resolvePlanLifecycleStage(
  d: Pick<NormalizedPlanDeal, "outcomeCategory" | "outcomeKey" | "portalStatus" | "lotRefs">,
  lotIndex?: Readonly<Record<string, PlanLotSummary>>
): PlanLifecycleStage {
  if (d.outcomeCategory === "won") return "won";
  if (d.outcomeCategory === "lost") return "lost";
  if (d.outcomeCategory === "cancelled") return "cancelled";
  const refs = d.lotRefs ?? [];
  if (refs.length > 0) {
    const primary = lotIndex && Object.prototype.hasOwnProperty.call(lotIndex, refs[0]) ? lotIndex[refs[0]] : undefined;
    if (primary?.isActive) return "lot-active";
    if (primary?.isExpired) return "lot-expired";
    return "lot-closed";
  }
  if (isTrulyPublishedPlan(d)) return "published-no-lot";
  return "plan";
}

function compactLotSummary(entry: PlanLotSummary, inRadarLotNumbers?: ReadonlySet<string>): PlanLotSummary {
  const compact: PlanLotSummary = {
    lotNumber: entry.lotNumber,
    lotUrl: entry.lotUrl,
    status: entry.status,
    endAt: entry.endAt,
    isConsolidated: entry.isConsolidated,
    inRadar: inRadarLotNumbers ? inRadarLotNumbers.has(entry.lotNumber) : entry.inRadar
  };
  if (entry.isActive !== undefined) compact.isActive = entry.isActive;
  if (entry.isExpired !== undefined) compact.isExpired = entry.isExpired;
  if (entry.id !== undefined) compact.id = entry.id;
  if (entry.managerId !== undefined) compact.managerId = entry.managerId;
  return compact;
}

function buildGroupLotIndex(
  items: readonly NormalizedPlanDeal[],
  sourceLotIndex?: Readonly<Record<string, PlanLotSummary>>,
  inRadarLotNumbers?: ReadonlySet<string>
): Record<string, PlanLotSummary> {
  if (!sourceLotIndex) return {};
  const result: Record<string, PlanLotSummary> = {};
  for (const deal of items) {
    for (const lotNumber of deal.lotRefs ?? []) {
      if (Object.prototype.hasOwnProperty.call(result, lotNumber)) continue;
      if (!Object.prototype.hasOwnProperty.call(sourceLotIndex, lotNumber)) continue;
      result[lotNumber] = compactLotSummary(sourceLotIndex[lotNumber], inRadarLotNumbers);
    }
  }
  return result;
}

// Строгий allowlist полей карточки: внутренние поля (managerId, linkedLotIds, lostTo и др.) не утекают.
function planItem(d: NormalizedPlanDeal): PlanDealItem {
  const item: PlanDealItem = {
    id: d.id,
    dealUrl: d.dealUrl,
    planNumber: d.planNumber,
    planUrl: d.planUrl,
    month: d.month,
    customerName: d.customerName,
    customerBin: d.customerBin,
    itemName: d.itemName,
    truCode: d.truCode,
    kind: d.kind,
    qty: d.qty,
    price: d.price,
    sum: d.sum,
    method: d.method,
    portalStatus: d.portalStatus,
    managerName: d.managerName,
    isNewStage: d.isNewStage,
    outcomeCategory: d.outcomeCategory
  };
  if (d.lotRefs && d.lotRefs.length > 0) item.lotRefs = [...d.lotRefs];
  if (d.lifecycleStage) item.lifecycleStage = d.lifecycleStage;
  return item;
}
const planList = (deals: NormalizedPlanDeal[]) => largest([...deals]).slice(0, 20).map(planItem);

const LOST_TO_TOP = 15;
// Договор считается дешевле плана, если он меньше суммы плана больше чем на 0,5%.
const CHEAPER_THAN_PLAN = 0.995;
function lostToView(lost: NormalizedPlanDeal[]): PlanLostToView {
  const known = lost.filter((d) => d.lostTo);
  const competitors = buckets(known, (d) => d.lostTo!.bin).map((ds) => {
    const withSum = ds.filter((d) => d.lostTo!.contractSum !== null);
    return {
      bin: ds[0].lostTo!.bin, name: ds[0].lostTo!.name, count: ds.length, planSum: sum(ds),
      contractSum: withSum.reduce((s, d) => s + d.lostTo!.contractSum!, 0), knownSumCount: withSum.length,
      cheaperCount: withSum.filter((d) => d.sum > 0 && d.lostTo!.contractSum! < d.sum * CHEAPER_THAN_PLAN).length,
      deals: largest([...ds]).slice(0, 20).map((d) => ({
        id: d.id, dealUrl: d.dealUrl, planNumber: d.planNumber, planUrl: d.planUrl, month: d.month,
        customerName: d.customerName, customerBin: d.customerBin || undefined, itemName: d.itemName, managerName: d.managerName,
        planSum: d.sum, contractSum: d.lostTo!.contractSum
      }))
    };
  });
  competitors.sort((a, b) => b.count - a.count || b.planSum - a.planSum || a.bin.localeCompare(b.bin));
  return { lostCount: lost.length, companies: competitors.length, unknownCount: lost.length - known.length, competitors: competitors.slice(0, LOST_TO_TOP) };
}

// Ушедшие: строки в таблице менеджеров не получают, но их закупки остаются в итогах и списках.
function formerView(deals: NormalizedPlanDeal[]): PlanFormerManagersItem | undefined {
  if (!deals.length) return undefined;
  const open = deals.filter(d => d.isOpen);
  return { people: new Set(deals.map(d => d.managerId)).size, count: deals.length, sum: sum(deals), openCount: open.length, openSum: sum(open) };
}

const shareSlice = (deals: NormalizedPlanDeal[]): PlanShareSlice => ({ sum: sum(deals), count: deals.length });

/** Закупка не состоялась: явный ключ `failed:` или статус «Закупка не состоялась». */
function isFailedCancelled(d: NormalizedPlanDeal): boolean {
  const key = (d.outcomeKey || "").toLowerCase();
  const status = (d.portalStatus || "").toLowerCase().replace(/ё/g, "е");
  return key.startsWith("failed:") || /не состоялась|несостоявш/.test(status);
}

/**
 * Непересекающийся разрез: каждая закупка попадает ровно в одну часть верхнего уровня,
 * а внутри «В работе» — ровно в одну подплитку (опубликован > новая > прочая открытая).
 */
export function buildPlanCut(deals: NormalizedPlanDeal[]): PlanCutView {
  const won = deals.filter(d => d.outcomeCategory === "won");
  const lost = deals.filter(d => d.outcomeCategory === "lost");
  const cancelled = deals.filter(d => d.outcomeCategory === "cancelled");
  const inWork = deals.filter(d => d.outcomeCategory !== "won" && d.outcomeCategory !== "lost" && d.outcomeCategory !== "cancelled");
  // «Опубликовано» — только реально вышедшие на портал планы; черновики «Проект договора» остаются в прочих открытых.
  const published = inWork.filter(isTrulyPublishedPlan);
  const publishedWithLot = published.filter(d => (d.lotRefs?.length ?? 0) > 0);
  const publishedWithoutLot = published.filter(d => (d.lotRefs?.length ?? 0) === 0);
  // Явное правило приоритета: опубликованный план не считается «Ждут разбора», даже если стадия ещё «Новая».
  const fresh = inWork.filter(d => d.isNewStage && !isTrulyPublishedPlan(d));
  const other = inWork.filter(d => !isTrulyPublishedPlan(d) && !d.isNewStage);
  const failed = cancelled.filter(isFailedCancelled);
  const cancelledOther = cancelled.filter(d => !isFailedCancelled(d));
  return {
    inWork: shareSlice(inWork),
    won: shareSlice(won),
    lost: shareSlice(lost),
    cancelled: shareSlice(cancelled),
    cancelledFailed: shareSlice(failed),
    cancelledOther: shareSlice(cancelledOther),
    inWorkNew: shareSlice(fresh),
    inWorkPublished: shareSlice(published),
    inWorkWithLot: shareSlice(publishedWithLot),
    inWorkWithoutLot: shareSlice(publishedWithoutLot),
    inWorkOther: shareSlice(other)
  };
}

/** Воронка «План → Лот → Победа»: все планы → опубликованные с лотом → победы. */
export function buildPlanFunnel(cut: PlanCutView, deals: NormalizedPlanDeal[]): PlanFunnelView {
  return {
    plans: shareSlice(deals),
    lots: { ...cut.inWorkWithLot },
    won: { ...cut.won }
  };
}

export function buildSingleSliceView(deals: NormalizedPlanDeal[], asOfDate: string, formerManagerIds: ReadonlySet<string> = new Set()): PlansGroupSliceView {
  const open = deals.filter(d => d.isOpen);
  const fresh = open.filter(d => d.isNewStage);
  const won = deals.filter(d => d.outcomeCategory === "won");
  const lost = deals.filter(d => d.outcomeCategory === "lost");
  const cancelled = deals.filter(d => d.outcomeCategory === "cancelled");
  // «Опубликовано» — только реально вышедшие на портал планы: черновики «Проект договора» (contract-draft) не считаем,
  // чтобы доля «вышли в лот» считалась от той же базы, что и плитка «Опубликовано / Договор».
  const published = deals.filter(isTrulyPublishedPlan);
  const withLot = deals.filter(d => (d.lotRefs?.length ?? 0) > 0);
  const publishedWithoutLot = deals.filter(d => isTrulyPublishedPlan(d) && (d.lotRefs?.length ?? 0) === 0);
  const cut = buildPlanCut(deals);
  const funnel = buildPlanFunnel(cut, deals);
  const from = new Date(`${asOfDate}T00:00:00+05:00`).getTime() - 6 * 86400000;
  const to = new Date(`${asOfDate}T23:59:59.999+05:00`).getTime();
  const recent = deals.filter(d => {
    const date = new Date(d.dateCreate.length === 10 ? `${d.dateCreate}T00:00:00+05:00` : d.dateCreate).getTime();
    return date >= from && date <= to;
  });
  const formerManagers = formerView(deals.filter(d => formerManagerIds.has(d.managerId)));
  return {
    total: { sum: sum(deals), count: deals.length, qty: deals.reduce((s, d) => s + d.qty, 0), customers: new Set(deals.map(customerKey)).size,
      openSum: sum(open), openCount: open.length, newSum: sum(fresh), newCount: fresh.length,
      publishedSum: sum(published), publishedCount: published.length, wonSum: sum(won), wonCount: won.length,
      lostSum: sum(lost), lostCount: lost.length, cancelledSum: sum(cancelled), cancelledCount: cancelled.length,
      withLotCount: withLot.length, withLotSum: sum(withLot),
      publishedWithoutLotCount: publishedWithoutLot.length, publishedWithoutLotSum: sum(publishedWithoutLot),
      createdLast7dSum: sum(recent), createdLast7dCount: recent.length },
    cut,
    funnel,
    managers: largest(buckets(deals.filter(d => !formerManagerIds.has(d.managerId)), d => d.managerId).map(ds => ({
      id: ds[0].managerId, name: ds[0].managerName, sum: sum(ds), count: ds.length,
      openSum: sum(ds.filter(d => d.isOpen)), openCount: ds.filter(d => d.isOpen).length,
      newCount: ds.filter(d => d.isNewStage).length, wonSum: sum(ds.filter(d => d.outcomeCategory === "won")),
      wonCount: ds.filter(d => d.outcomeCategory === "won").length, lostCount: ds.filter(d => d.outcomeCategory === "lost").length,
      planList: planList(ds.filter(d => d.isOpen))
    }))),
    ...(formerManagers ? { formerManagers } : {}),
    methods: largest(buckets(deals, d => d.method).map(ds => ({ name: ds[0].method, sum: sum(ds), count: ds.length, openCount: ds.filter(d => d.isOpen).length }))),
    kinds: largest(buckets(deals, d => d.kind).map(ds => {
      const qty = ds.reduce((s, d) => s + d.qty, 0);
      return { kind: ds[0].kind, sum: sum(ds), count: ds.length, qty, avgPrice: qty > 0 ? sum(ds) / qty : 0 };
    })),
    statuses: largest(buckets(deals, d => d.portalStatus).map(ds => ({ status: ds[0].portalStatus, sum: sum(ds), count: ds.length }))),
    customers: largest(buckets(deals, customerKey).map(ds => ({
      bin: ds[0].customerBin, name: ds[0].customerName, sum: sum(ds), count: ds.length,
      openSum: sum(ds.filter(d => d.isOpen)), openCount: ds.filter(d => d.isOpen).length, planList: planList(ds)
    }))).slice(0, 15),
    lostTo: lostToView(lost)
  };
}

export interface BuildPlansMonitorOptions {
  asOfDate: string;
  formerManagerIds?: Iterable<string>;
  lotIndex?: Readonly<Record<string, PlanLotSummary>>;
  planLotRefsById?: ReadonlyMap<string, readonly string[]>;
  inRadarLotNumbers?: ReadonlySet<string>;
}

function enrichDealWithLinks(
  deal: NormalizedPlanDeal,
  options: BuildPlansMonitorOptions
): NormalizedPlanDeal {
  const mappedRefs = options.planLotRefsById?.get(deal.id);
  const refs = mappedRefs ? [...mappedRefs] : (deal.lotRefs ? [...deal.lotRefs] : undefined);
  const next: NormalizedPlanDeal = refs && refs.length > 0 ? { ...deal, lotRefs: refs } : { ...deal };
  if (refs === undefined || refs.length === 0) delete next.lotRefs;
  next.lifecycleStage = resolvePlanLifecycleStage(next, options.lotIndex);
  return next;
}

function buildGroupView(
  group: "ИП" | "КТ",
  deals: NormalizedPlanDeal[],
  asOfDate: string,
  former: ReadonlySet<string>,
  sourceLotIndex?: Readonly<Record<string, PlanLotSummary>>,
  inRadarLotNumbers?: ReadonlySet<string>
): PlansGroupView {
  const items = deals.filter(d => d.group === group);
  const lotIndex = buildGroupLotIndex(items, sourceLotIndex, inRadarLotNumbers);
  const all = buildSingleSliceView(items, asOfDate, former);
  const monthViews: Record<string, PlansGroupSliceView> = { all };
  const months = [...new Set(items.map(d => d.month))].sort().map(m => {
    const ds = items.filter(d => d.month === m);
    monthViews[m] = buildSingleSliceView(ds, asOfDate, former);
    return { m, sum: sum(ds), count: ds.length, activeSum: sum(ds.filter(d => d.isOpen || d.outcomeCategory === "won")),
      wonSum: monthViews[m].total.wonSum, newCount: monthViews[m].total.newCount };
  });
  const wonCustomers = buckets(items.filter(d => d.outcomeCategory === "won"), customerKey)
    .map(([d]) => ({ bin: d.customerBin, name: d.customerName }));
  const openPlans = largest(items.filter(d => d.isOpen)).map(d => ({
    ...planItem(d), managerId: d.managerId, isFormerManager: former.has(d.managerId) || undefined
  }));
  return {
    group,
    ...all,
    months,
    monthViews,
    wonCustomers,
    openPlans,
    ...(Object.keys(lotIndex).length > 0 ? { lotIndex } : {})
  };
}

/** `formerManagerIds` — ушедшие сотрудники: из таблицы менеджеров убираются, итоги не меняются. */
export function buildPlansMonitorView(deals: NormalizedPlanDeal[], options: BuildPlansMonitorOptions): PlansMonitorView {
  const former = new Set([...(options.formerManagerIds ?? [])].map(String));
  const prepared = deals.map((d) => enrichDealWithLinks(d, options));
  return {
    asOf: options.asOfDate,
    ip: buildGroupView("ИП", prepared, options.asOfDate, former, options.lotIndex, options.inRadarLotNumbers),
    kt: buildGroupView("КТ", prepared, options.asOfDate, former, options.lotIndex, options.inRadarLotNumbers)
  };
}
