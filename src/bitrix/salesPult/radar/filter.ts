// «Радар» для вида менеджера: только его карточки, KPI по тем же правилам, что у полного Радара.
// Объект собирается заново из allowlist полей, поэтому посторонние и чужие поля в вид не попадают.

import { computeRadarKpis, emptyRadarGroup, type RadarColumns } from "./aggregate.js";
import type { RadarCard, RadarGroupView, RadarPlanOrigin, RadarView } from "./types.js";

type SanitizedPlanOrigin = Omit<RadarPlanOrigin, "managerId">;

function sanitizePlanOriginForManager(origin: RadarPlanOrigin): SanitizedPlanOrigin {
  const safe: SanitizedPlanOrigin = {
    id: origin.id,
    dealUrl: origin.dealUrl,
    planNumber: origin.planNumber,
    managerName: origin.managerName,
    sum: origin.sum
  };
  if (origin.planUrl !== undefined) safe.planUrl = origin.planUrl;
  if (origin.itemName !== undefined) safe.itemName = origin.itemName;
  return safe;
}

function sanitizeCardForManager(card: RadarCard, viewerId: string): RadarCard {
  const cloned: RadarCard = {
    id: card.id,
    dealUrl: card.dealUrl,
    sourceType: card.sourceType,
    title: card.title,
    itemName: card.itemName,
    qty: card.qty,
    sum: card.sum,
    method: card.method,
    status: card.status,
    group: card.group,
    kind: card.kind,
    customerName: card.customerName,
    customerBin: card.customerBin,
    managerId: card.managerId,
    managerName: card.managerName,
    startAt: card.startAt,
    endAt: card.endAt,
    hoursLeft: card.hoursLeft,
    isToday: card.isToday,
    isWithin48h: card.isWithin48h,
    column: card.column
  };
  if (card.lotNumber !== undefined) cloned.lotNumber = card.lotNumber;
  if (card.planNumber !== undefined) cloned.planNumber = card.planNumber;
  if (card.announceNumber !== undefined) cloned.announceNumber = card.announceNumber;
  if (card.announceName !== undefined) cloned.announceName = card.announceName;
  if (card.lotUrl !== undefined) cloned.lotUrl = card.lotUrl;
  if (card.announceUrl !== undefined) cloned.announceUrl = card.announceUrl;
  if (card.isNewStage !== undefined) cloned.isNewStage = card.isNewStage;
  if (card.isConsolidated !== undefined) cloned.isConsolidated = card.isConsolidated;

  const sourceOrigins = card.linkedPlans ?? [];
  const totalLinked = Math.max(sourceOrigins.length, card.linkedPlanCount ?? 0);
  if (sourceOrigins.length > 0 || totalLinked > 0) {
    const ownOrigins: SanitizedPlanOrigin[] = [];
    const foreignPlanNumbers = new Set<string>();
    for (const origin of sourceOrigins) {
      if (String(origin.managerId ?? "") === viewerId) {
        ownOrigins.push(sanitizePlanOriginForManager(origin));
      } else if (origin.planNumber) {
        foreignPlanNumbers.add(origin.planNumber);
      }
    }
    const foreignPlanCount = Math.max(0, totalLinked - ownOrigins.length);
    if (cloned.planNumber && foreignPlanNumbers.has(cloned.planNumber)) {
      delete cloned.planNumber;
    }
    cloned.linkedPlans = ownOrigins as RadarPlanOrigin[];
    cloned.linkedPlanCount = totalLinked;
    cloned.foreignPlanCount = foreignPlanCount;
    // Сводный лот в виде менеджера показывает только его планы: сумма карточки — сумма
    // собственных связанных планов, без сумм чужих менеджеров.
    if (cloned.isConsolidated && ownOrigins.length > 0) {
      const ownSum = ownOrigins.reduce(
        (acc, p) => acc + (Number.isFinite(p.sum) && p.sum > 0 ? p.sum : 0),
        0
      );
      if (ownSum > 0) cloned.sum = ownSum;
    }
  }

  return cloned;
}

export function filterRadarForManager(view: RadarView, managerId: string): RadarView {
  const id = String(managerId ?? "").trim();
  // Без ID не показываем ничего: у неназначенных лотов managerId тоже пустой.
  const mine = (cards: readonly RadarCard[] | undefined): RadarCard[] =>
    id
      ? (cards ?? [])
          .filter((c) => String(c.managerId) === id)
          .map((c) => sanitizeCardForManager(c, id))
      : [];

  const filterGroup = (source: RadarGroupView | undefined, group: "ИП" | "КТ"): RadarGroupView => {
    if (!source) return emptyRadarGroup(group);
    const columns: RadarColumns = {
      submitToday: mine(source.submitToday),
      discussion: mine(source.discussion),
      secondChance: mine(source.secondChance),
      missed: mine(source.missed)
    };
    return { group, kpis: computeRadarKpis(columns), ...columns };
  };

  return {
    asOf: view.asOf,
    ...(view.error !== undefined ? { error: view.error } : {}),
    ip: filterGroup(view.ip, "ИП"),
    kt: filterGroup(view.kt, "КТ")
  };
}
