import {
  calculatePersonalPace,
  DEFAULT_HOLIDAYS,
  formatMoney,
  judgeMetricStatus,
  plural
} from "../pace.js";
import type { ManagerAbsence, PaceContext, PultManagerView, TargetsConfig } from "../types.js";
import type { RegisterSuccessView } from "../register/types.js";
import type {
  HunterActivityMetric,
  HunterCommercialSummary,
  HunterPeriodActivities,
  HunterPeriodKey,
  HunterStatusCls
} from "./types.js";

const MONTH_NAMES = [
  "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"
];

function formatShortDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}.${m[2]}` : iso;
}

function findActiveAbsence(asOfDate: string, absences?: readonly ManagerAbsence[]): string | null {
  if (!absences?.length) return null;
  for (const item of absences) {
    if (asOfDate >= item.from && asOfDate <= item.to) {
      const label = item.kind === "sick" ? "Больничный" : "Отпуск";
      return `${label} до ${formatShortDate(item.to)}`;
    }
  }
  return null;
}

export function resolveManagerTargets(
  base: TargetsConfig,
  override?: Partial<TargetsConfig>
): TargetsConfig {
  if (!override) return base;
  return {
    daily: { ...base.daily, ...override.daily },
    weekly: { ...base.weekly, ...override.weekly },
    monthly: { ...base.monthly, ...override.monthly }
  };
}

export interface CommercialSummaryInput {
  asOfDate: string;
  generatedAt: string;
  holidays?: readonly string[];
  absences?: readonly ManagerAbsence[];
  manager: PultManagerView;
  targets: TargetsConfig;
  register: RegisterSuccessView | null;
}

export function buildHunterCommercialSummary(input: CommercialSummaryInput): {
  commercial: HunterCommercialSummary;
  paceCtx: PaceContext;
} {
  const { asOfDate, generatedAt, holidays, absences, manager, targets, register } = input;
  const paceCtx = calculatePersonalPace(
    asOfDate,
    generatedAt,
    holidays ? new Set(holidays) : DEFAULT_HOLIDAYS,
    absences
  );
  const absenceNotice = findActiveAbsence(asOfDate, absences);
  const monthLabel = `${MONTH_NAMES[(paceCtx.month - 1) % 12] ?? ""} ${paceCtx.year}`.trim();

  const hasRegister = Boolean(register && !register.error);
  const revenueFact = hasRegister
    ? register!.total.sale
    : manager.rollups.month.contracts.totalAmount;
  const revenuePlan = hasRegister ? register!.total.plan : 0;
  const contractsFact = hasRegister
    ? register!.total.contracts
    : manager.rollups.month.contracts.uniqueDealsCount;
  const contractsPlan = targets.monthly.contracts;
  const partnerContracts = hasRegister ? (register!.partner?.contracts ?? 0) : 0;
  const partnerSale = hasRegister ? (register!.partner?.sale ?? 0) : 0;
  const hasVal = hasRegister ? Boolean(register!.total.hasVal) : false;
  const val = hasRegister && hasVal ? register!.total.val : null;
  const marginPct = val !== null && revenueFact > 0 ? Math.round((val / revenueFact) * 1000) / 10 : null;
  const bonusMop = hasRegister ? register!.total.bonusMop : 0;
  const rowsMissingVal = hasRegister
    ? register!.rows.filter((r) => !r.partner && (r.val === null || r.val === 0)).length
    : 0;

  const planPct = revenuePlan > 0 ? Math.round((revenueFact / revenuePlan) * 100) : null;
  const expectedToDate = revenuePlan > 0 ? Math.round(revenuePlan * paceCtx.pace.month) : 0;
  const remaining = Math.max(0, revenuePlan - revenueFact);
  const daysLeft = Math.max(0, paceCtx.monthTotal - paceCtx.monthDone);
  const daysLeftCeil = Math.max(0, Math.ceil(daysLeft));
  const needPerDay = remaining > 0 && daysLeftCeil > 0 ? Math.round(remaining / daysLeftCeil) : 0;

  const hasForecast = paceCtx.monthDone >= 3 && revenuePlan > 0;
  const pacePerDay = paceCtx.monthDone > 0 ? revenueFact / paceCtx.monthDone : 0;
  const forecastRevenue = hasForecast ? Math.round(revenueFact + pacePerDay * daysLeft) : revenueFact;
  const forecastPct = hasForecast && revenuePlan > 0 ? Math.round((forecastRevenue / revenuePlan) * 100) : null;

  let pacePct: number | null = null;
  let paceCls: HunterStatusCls = "idle";
  let paceLabel = "План не задан";

  if (revenuePlan <= 0) {
    paceLabel = "Индивидуальный план не задан в ОП";
  } else if (revenueFact >= revenuePlan) {
    pacePct = expectedToDate > 0 ? Math.round((revenueFact / expectedToDate) * 100) : 100;
    paceCls = "good";
    paceLabel = "План выполнен";
  } else if (absenceNotice) {
    pacePct = expectedToDate > 0 ? Math.round((revenueFact / expectedToDate) * 100) : null;
    paceCls = "idle";
    paceLabel = absenceNotice;
  } else if (paceCtx.monthDone < 0.5 || expectedToDate <= 0) {
    paceCls = "idle";
    paceLabel = "Начало месяца";
  } else {
    pacePct = Math.round((revenueFact / expectedToDate) * 100);
    if (pacePct >= 100) {
      paceCls = "good";
      paceLabel = "В темпе";
    } else if (pacePct >= 80) {
      paceCls = "warn";
      paceLabel = "Рядом с темпом";
    } else {
      paceCls = "bad";
      paceLabel = "Ниже темпа";
    }
  }

  let coachLine: string;
  let coachSub: string;
  if (revenuePlan <= 0) {
    coachLine = `Факт месяца: ${formatMoney(revenueFact)} (${plural(contractsFact, ["договор", "договора", "договоров"])})`;
    coachSub = "Добавьте индивидуальный план в реестре ОП, чтобы видеть расчёт темпа и остатка.";
  } else if (remaining <= 0) {
    const over = revenueFact - revenuePlan;
    coachLine = over > 0
      ? `Месячный план выполнен (+${formatMoney(over)} сверху).`
      : "Месячный план выполнен на 100%.";
    coachSub = `Закрыто ${plural(contractsFact, ["договор", "договора", "договоров"])}${partnerContracts > 0 ? ` (+${partnerContracts} партн.)` : ""}.`;
  } else if (daysLeftCeil <= 0) {
    coachLine = `Рабочие дни месяца закончились: ${formatMoney(revenueFact)} из ${formatMoney(revenuePlan)} (${planPct ?? 0}%).`;
    coachSub = `Остаток до плана: ${formatMoney(remaining)}.`;
  } else {
    coachLine = `Осталось ${formatMoney(remaining)} за ${plural(daysLeftCeil, ["рабочий день", "рабочих дня", "рабочих дней"])} → нужно ${formatMoney(needPerDay)}/день`;
    const contractsLeft = Math.max(0, contractsPlan - contractsFact);
    const parts: string[] = [];
    if (pacePct !== null) parts.push(`Темп на дату: ${pacePct}%`);
    if (contractsLeft > 0) parts.push(`до нормы договоров ещё ${contractsLeft}`);
    if (hasForecast && forecastPct !== null) parts.push(`прогноз ≈ ${formatMoney(forecastRevenue)} (${forecastPct}%)`);
    coachSub = parts.join(" · ") || "Держим фокус на топ-3 действиях ниже.";
  }

  return {
    paceCtx,
    commercial: {
      source: hasRegister ? "register" : "crm",
      sourceLabel: hasRegister
        ? `Реестр ОП на ${formatShortDate(register!.asOf)}`
        : "CRM (реестр ОП за месяц ещё не загружен)",
      monthLabel,
      revenueFact,
      revenuePlan,
      planPct,
      expectedToDate,
      pacePct,
      paceCls,
      paceLabel,
      remaining,
      daysLeft: daysLeftCeil,
      workDaysDone: Math.round(paceCtx.monthDone * 10) / 10,
      workDaysTotal: paceCtx.monthTotal,
      needPerDay,
      hasForecast,
      forecastRevenue,
      forecastPct,
      contractsFact,
      contractsPlan,
      partnerContracts,
      partnerSale,
      val,
      hasVal,
      marginPct,
      bonusMop,
      rowsMissingVal,
      coachLine,
      coachSub,
      absenceNotice
    }
  };
}

export interface ActivitiesInput {
  manager: PultManagerView;
  targets: TargetsConfig;
  paceCtx: PaceContext;
  callsAvailable: boolean;
  proposalsTracked: boolean;
  meetingsTracked: boolean;
  monthContractsOverride?: number;
  monthPartnerContracts?: number;
  monthRevenueOverride?: number;
}

const PERIOD_LABELS: Record<HunterPeriodKey, string> = {
  day: "Сегодня",
  week: "Неделя",
  month: "Месяц"
};

const TARGET_KEY_MAP = {
  day: "daily",
  week: "weekly",
  month: "monthly"
} as const;

export function buildHunterActivities(input: ActivitiesInput): Record<HunterPeriodKey, HunterPeriodActivities> {
  const {
    manager,
    targets,
    paceCtx,
    callsAvailable,
    proposalsTracked,
    meetingsTracked,
    monthContractsOverride,
    monthPartnerContracts = 0,
    monthRevenueOverride
  } = input;

  const buildOne = (period: HunterPeriodKey): HunterPeriodActivities => {
    const rollup = manager.rollups[period];
    const targetBucket = targets[TARGET_KEY_MAP[period]];

    const callsFact = rollup.calls.successful;
    const callsTarget = targetBucket.calls;
    const callsAttempts = rollup.calls.totalAttempts;
    const callsAnswerPct = callsAttempts > 0 ? Math.round((callsFact / callsAttempts) * 100) : 0;
    const callsJudge = callsAvailable
      ? judgeMetricStatus(callsFact, callsTarget, period, "calls", paceCtx)
      : { cls: "idle" as const, text: "Телефония недоступна", expected: 0 };

    const callsMetric: HunterActivityMetric = {
      key: "calls",
      label: "Дозвоны",
      fact: callsFact,
      target: callsTarget,
      expected: Math.round(callsJudge.expected),
      cls: callsJudge.cls,
      statusText: callsJudge.text,
      tracked: callsAvailable,
      ...(!callsAvailable ? { untrackedReason: "Нет доступа к телефонии" } : {}),
      attempts: callsAttempts,
      answerRatePct: callsAnswerPct,
      durationMinutes: rollup.calls.durationMinutes
    };

    const meetingsTarget = targetBucket.meetings ?? 0;
    const meetingsMetric: HunterActivityMetric = {
      key: "meetings",
      label: "Встречи",
      fact: 0,
      target: meetingsTarget,
      expected: 0,
      cls: "idle",
      statusText: meetingsTracked ? "Сегодня пока нет" : "Не ведутся в CRM",
      tracked: meetingsTracked,
      ...(!meetingsTracked ? { untrackedReason: "В Bitrix24 встречи пока не отмечаются" } : {})
    };

    const kpFact = rollup.proposals.uniqueDealsCount;
    const kpTarget = targetBucket.proposals;
    const kpJudge = proposalsTracked
      ? judgeMetricStatus(kpFact, kpTarget, period, "proposals", paceCtx)
      : { cls: "idle" as const, text: "В CRM пока не отмечают", expected: 0 };

    const proposalsMetric: HunterActivityMetric = {
      key: "proposals",
      label: "ТС / КП",
      fact: kpFact,
      target: kpTarget,
      expected: Math.round(kpJudge.expected),
      cls: kpJudge.cls,
      statusText: kpJudge.text,
      tracked: proposalsTracked,
      ...(!proposalsTracked ? { untrackedReason: "Отметка КП в CRM отключена" } : {})
    };

    const contractsFact = period === "month" && monthContractsOverride !== undefined
      ? monthContractsOverride
      : rollup.contracts.uniqueDealsCount;
    const contractsAmount = period === "month" && monthRevenueOverride !== undefined
      ? monthRevenueOverride
      : rollup.contracts.totalAmount;
    const contractsTarget = targetBucket.contracts;
    const contractsJudge = judgeMetricStatus(contractsFact, contractsTarget, period, "contracts", paceCtx);

    const contractsMetric: HunterActivityMetric = {
      key: "contracts",
      label: "Договоры",
      fact: contractsFact,
      target: contractsTarget,
      expected: Math.round(contractsJudge.expected),
      cls: contractsJudge.cls,
      statusText: contractsJudge.text,
      tracked: true,
      amount: contractsAmount,
      ...(period === "month" && monthPartnerContracts > 0 ? { partnerContracts: monthPartnerContracts } : {})
    };

    return {
      period,
      label: PERIOD_LABELS[period],
      metrics: [callsMetric, contractsMetric, proposalsMetric, meetingsMetric]
    };
  };

  return {
    day: buildOne("day"),
    week: buildOne("week"),
    month: buildOne("month")
  };
}
