/**
 * Строгий allowlist-контракт личного дашборда менеджера (хантера).
 * Содержит только собственные данные сотрудника — никаких чужих имён, сделок, бонуса РОП или Финансов.
 */

export type HunterStatusCls = "good" | "warn" | "bad" | "idle";
export type HunterPeriodKey = "day" | "week" | "month";

export interface HunterFreshness {
  asOfDate: string;
  generatedAt: string;
  dateLabel: string;
  wdLabel: string;
  monthFillPct: number;
  registerAsOf: string | null;
  registerFile: string | null;
  radarAsOf: string | null;
  plansAsOf: string | null;
  callsAvailable: boolean;
  callsError?: string;
}

export interface HunterCommercialSummary {
  /** Источник коммерческих цифр: реестр ОП (основной) или CRM (если реестра за месяц ещё нет). */
  source: "register" | "crm";
  sourceLabel: string;
  monthLabel: string;
  /** Выручка (факт / план) в тенге без НДС из сверенного ОП. */
  revenueFact: number;
  revenuePlan: number;
  /** % выполнения полного месячного плана (null, если план не задан). */
  planPct: number | null;
  /** Плановая сумма на текущую дату с учётом личного календаря. */
  expectedToDate: number;
  /** Темп = факт / план на дату × 100% (null, если слишком рано или план 0). */
  pacePct: number | null;
  paceCls: HunterStatusCls;
  paceLabel: string;
  /** Остаток до плана и требуемый темп на оставшиеся рабочие дни. */
  remaining: number;
  daysLeft: number;
  workDaysDone: number;
  workDaysTotal: number;
  needPerDay: number;
  /** Прогноз по текущему темпу (при >= 3 отработанных днях). */
  hasForecast: boolean;
  forecastRevenue: number;
  forecastPct: number | null;
  /** Договоры (основные + отдельно партнёрские, чтобы не смешивать с выручкой). */
  contractsFact: number;
  contractsPlan: number;
  partnerContracts: number;
  partnerSale: number;
  /** Вал, маржа и предварительный бонус МОП (из сверенного ОП). */
  val: number | null;
  hasVal: boolean;
  marginPct: number | null;
  bonusMop: number;
  rowsMissingVal: number;
  /** Короткая человекопонятная подсказка на полосу темпа. */
  coachLine: string;
  coachSub: string;
  /** Бейдж отсутствия, если менеджер сегодня в отпуске/на больничном. */
  absenceNotice: string | null;
}

export interface HunterActivityMetric {
  key: "calls" | "meetings" | "proposals" | "contracts";
  label: string;
  fact: number;
  target: number;
  expected: number;
  cls: HunterStatusCls;
  statusText: string;
  tracked: boolean;
  untrackedReason?: string;
  /** Для звонков: попытки, % дозвона и минуты разговора. */
  attempts?: number;
  answerRatePct?: number;
  durationMinutes?: number;
  /** Для договоров: сумма и партнёрские (если есть). */
  amount?: number;
  partnerContracts?: number;
}

export interface HunterPeriodActivities {
  period: HunterPeriodKey;
  label: string;
  metrics: HunterActivityMetric[];
}

export interface HunterDebtItem {
  id: string;
  dealId?: string;
  title: string;
  subtitle: string;
  amount?: number;
  badge: string;
  cls: HunterStatusCls;
  dealUrl: string | null;
  portalUrl: string | null;
}

export interface HunterDebtBucket {
  key: "overdue" | "wonNoCrm" | "noNextAction" | "crmOpMismatch" | "newPlans";
  label: string;
  count: number;
  cls: HunterStatusCls;
  items: HunterDebtItem[];
  overflow: number;
}

export interface HunterPriorityAction {
  rank: number;
  id: string;
  dealId?: string;
  category: "won_no_crm" | "deadline_hot" | "overdue" | "crm_op_mismatch" | "new_plan" | "no_next_action" | "today";
  categoryLabel: string;
  severity: "bad" | "warn" | "idle";
  title: string;
  subtitle: string;
  amount: number;
  dueLabel: string;
  dealUrl: string | null;
  portalUrl: string | null;
  portalLabel?: string;
  /** ISO-дедлайн для живого таймера, если это лот радара. */
  endAtIso?: string | null;
}

export interface HunterDailyDealDetail {
  customer: string;
  product: string;
  sale: number;
  val: number | null;
  bonusMop: number;
  channel: string;
  partner: boolean;
}

export interface HunterDailyPoint {
  date: string;
  day: number;
  label: string;
  isWeekend: boolean;
  calls: number;
  attempts: number;
  proposals: number;
  contracts: number;
  sale: number;
  cumSale: number;
  cumContracts: number;
  planLine: number;
  deals: HunterDailyDealDetail[];
}

export interface HunterMonthHistoryItem {
  month: string;
  label: string;
  sale: number;
  plan: number;
  planPct: number | null;
  val: number | null;
  marginPct: number | null;
  contracts: number;
}

export interface HunterOpportunityItem {
  id: string;
  bucket: "new" | "inWork" | "upcoming" | "noNextAction";
  kind: "plan" | "lot" | "deal";
  kindLabel: string;
  productGroup?: "ИП" | "КТ";
  title: string;
  customer: string;
  customerBin?: string;
  amount: number;
  status: string;
  statusCls: HunterStatusCls;
  deadlineLabel: string;
  endAtIso?: string | null;
  planNumber?: string | null;
  lotNumber?: string | null;
  dealUrl: string | null;
  portalUrl: string | null;
  portalLabel?: string;
  boughtFromUsBefore?: boolean;
}

export interface HunterOpportunitiesAnalytics {
  openPipelineSum: number;
  openPipelineCount: number;
  /** Обеспеченность остатка месячного плана открытым пайплайном (в разах, например 3.2×). */
  coverageRatio: number | null;
  coverageLabel: string;
  /** Воронка планов: планы → лоты → победы (из личных планов). */
  funnel: {
    plansCount: number;
    plansSum: number;
    lotsCount: number;
    lotsSum: number;
    wonCount: number;
    wonSum: number;
    decidedCount: number;
    planToLotPct: number | null;
    lotToWinPct: number | null;
    isSmallSample: boolean;
  };
  /** Распределение открытых планов по ближайшим месяцам поставки. */
  futureMonths: Array<{
    month: string;
    label: string;
    count: number;
    sum: number;
  }>;
  /** Прогноз выручки при текущем темпе. */
  forecastSummary: string;
}

export interface HunterDashboardPayload {
  viewer: {
    kind: "manager";
    managerId: string;
    name: string;
    group: "sales" | "tenders" | string;
  };
  portal: string;
  freshness: HunterFreshness;
  commercial: HunterCommercialSummary;
  day: {
    activities: Record<HunterPeriodKey, HunterPeriodActivities>;
    debts: HunterDebtBucket[];
    debtsTotal: number;
    top3: HunterPriorityAction[];
    moreActions: HunterPriorityAction[];
    totalActions: number;
  };
  results: {
    daily: HunterDailyPoint[];
    weekly: Array<{
      weekLabel: string;
      from: string;
      to: string;
      sale: number;
      cumSale: number;
      contracts: number;
      calls: number;
      deals: HunterDailyDealDetail[];
    }>;
    monthly: HunterMonthHistoryItem[];
    rows: HunterDailyDealDetail[];
    chatReport: string;
  };
  opportunities: {
    hasKt: boolean;
    buckets: {
      new: HunterOpportunityItem[];
      inWork: HunterOpportunityItem[];
      upcoming: HunterOpportunityItem[];
      noNextAction: HunterOpportunityItem[];
    };
    analytics: HunterOpportunitiesAnalytics;
  };
}
