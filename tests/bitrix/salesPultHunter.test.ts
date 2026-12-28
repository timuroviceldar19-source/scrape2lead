import { describe, expect, it } from "vitest";
import { fixture } from "../fixtures/sales-pult/contracts.js";
import { attachRegisterContracts } from "../../src/bitrix/salesPult/contracts.js";
import { buildRegisterView } from "../../src/bitrix/salesPult/register/buildView.js";
import { buildRegisterRisks } from "../../src/bitrix/salesPult/register/risks.js";
import { calculatePersonalPace, DEFAULT_HOLIDAYS, expandAbsenceDates } from "../../src/bitrix/salesPult/pace.js";
import { buildManagerVariant } from "../../src/bitrix/salesPult/variants/manager.js";
import { buildHunterDashboardPayload } from "../../src/bitrix/salesPult/hunter/buildHunterPayload.js";
import type { RegisterPagePayload } from "../../src/bitrix/salesPult/site.js";
import type { RegisterRow, RegisterSuccessView } from "../../src/bitrix/salesPult/register/types.js";
import type { NormalizedPlanDeal } from "../../src/bitrix/salesPult/plans/types.js";
import type { ManagerDebts } from "../../src/bitrix/salesPult/debts.js";

function regRow(manager: string, customer: string, sale: number, extra: Partial<RegisterRow> = {}): RegisterRow {
  return {
    date: "2026-10-15",
    manager,
    customer,
    sale,
    type: "зцп",
    product: "панель",
    qty: 1,
    cost: sale * 0.7,
    extras: 0,
    portal: Math.round(sale * 1.16),
    val: sale * 0.25,
    bonusMop: sale * 0.05,
    bonusRop: sale * 0.02,
    note: null,
    group: "ИП",
    kind: "Интерактивные панели",
    channel: "Запрос ценовых предложений",
    ...extra
  };
}

function planDeal(id: string, managerId: string, managerName: string, extra: Partial<NormalizedPlanDeal> = {}): NormalizedPlanDeal {
  return {
    id,
    dealUrl: `https://example.invalid/crm/deal/details/${id}/`,
    planNumber: `P-${id}`,
    planUrl: `https://zakup.gov.kz/plan-items/${id}`,
    month: "2026-11",
    customerName: `Заказчик ${id}`,
    customerBin: `00000000000${id}`.slice(-12),
    itemName: "Интерактивная панель 75\"",
    truCode: "262030.100.000021",
    kind: "Интерактивные панели",
    qty: 2,
    price: 1_500_000,
    sum: 3_000_000,
    method: "ЗЦП",
    portalStatus: "Утвержден",
    managerName,
    isNewStage: false,
    outcomeCategory: "open",
    group: "ИП",
    managerId,
    dateCreate: "2026-10-20T10:00:00+05:00",
    outcomeKey: "",
    isOpen: true,
    isWonCrm: false,
    isLostCrm: false,
    ...extra
  };
}

function buildTestSample() {
  const f = fixture();
  attachRegisterContracts(f.payload, f.register, f.deals, f.aliases);
  f.payload.proposalsTracked = false;
  f.payload.meetingsTracked = false;
  f.payload.targets = {
    daily: { calls: 15, meetings: 1, proposals: 3, contracts: 1 },
    weekly: { calls: 75, meetings: 5, proposals: 15, contracts: 5 },
    monthly: { calls: 300, meetings: 20, proposals: 60, contracts: 20 }
  };

  const alia = f.payload.groups[0].managers[0];
  alia.rollups.day.calls = { successful: 9, totalAttempts: 24, durationSeconds: 1260, durationMinutes: 21, status: "yellow" };
  alia.rollups.week.calls = { successful: 40, totalAttempts: 95, durationSeconds: 4800, durationMinutes: 80, status: "yellow" };
  alia.rollups.month.calls = { successful: 180, totalAttempts: 400, durationSeconds: 18000, durationMinutes: 300, status: "yellow" };
  alia.daily = [
    { date: "2026-10-15", calls: 14, attempts: 30, minutes: 25, proposals: 2, contracts: 1, amount: 100 },
    { date: "2026-10-28", calls: 9, attempts: 24, minutes: 21, proposals: 0, contracts: 0, amount: 0 }
  ];
  alia.noNextActionDeals = [
    { id: "501", title: "Сделка без шага", amount: 2_500_000, categoryId: 9, planNumber: "P-501" },
    { id: "502", title: "Новый план (уже в newPlans)", amount: 1_200_000, categoryId: 9, planNumber: "P-502" }
  ];

  const debts: ManagerDebts = {
    overdue: 1,
    overdueOverMonth: 0,
    overdueOverMonthTasks: [],
    overdueOngoing: 1,
    newDeals: 1,
    newStaleDeals: 1,
    newOldestAgeDays: 2,
    readyToCloseDealIds: [],
    readyToCloseDeals: [],
    wonOnPortalNotClosed: 1,
    overdueList: [
      { dealId: "601", title: "Просроченная сделка", amount: 1_800_000, overdueDays: 3 }
    ],
    newDealsList: [
      { dealId: "502", title: "Новый план (уже в newPlans)", amount: 1_200_000, ageDays: 2 }
    ],
    wonOnPortalNotClosedDeals: [
      { dealId: "701", title: "Выигранный лот без закрытия CRM", amount: 4_500_000, portalSignDate: "2026-10-27" }
    ]
  };
  alia.debts = debts;
  alia.topTasks = [
    { id: "a1", dealId: "601", title: "Просроченная сделка", deadline: "2026-10-25", amount: 1_800_000, isOverdue: true, overdueDays: 3, rank: 1, kind: "overdue", group: 1 },
    { id: "a2", dealId: "602", title: "Дело на сегодня", deadline: "2026-10-28", amount: 900_000, isOverdue: false, rank: 2, kind: "today", group: 3 }
  ];

  const regRows = [
    regRow("Алия", "Школа №1", 6_000_000, { date: "2026-10-10", val: 1_500_000, bonusMop: 300_000 }),
    regRow("Алия", "Лицей №2", 4_000_000, { date: "2026-10-20", val: 1_000_000, bonusMop: 200_000 }),
    regRow("Алия", "Колледж Партнёр", 2_000_000, { date: "2026-10-22", product: "Мультимедийная система", kind: "Мультимедийные системы", partner: true, val: 200_000, bonusMop: 0 }),
    regRow("Борис", "Чужой Клиент Борис", 9_000_000, { date: "2026-10-15", bonusRop: 999_999 })
  ];
  const regView = buildRegisterView({
    fileName: "ОП 28.10.26.xlsx",
    asOf: "2026-10-28",
    month: "2026-10",
    rows: regRows,
    plans: { Алия: 15_000_000, Борис: 20_000_000 },
    missing: [],
    extraDealsCount: 0
  }) as RegisterSuccessView;

  const reg: RegisterPagePayload = {
    asOfDate: "2026-10-28",
    generatedAt: "2026-10-28 14:00 (UTC+5)",
    portal: "https://example.invalid",
    register: regView,
    reconciliation: {
      closedNotInRegister: [
        { dealId: "801", title: "Закрыта в CRM, нет в ОП", manager: "Алия Тестовая", amount: 1_500_000, date: "2026-10-26" },
        { dealId: "802", title: "Чужая сверка Бориса", manager: "Борис Тестовый", amount: 500_000, date: "2026-10-26" }
      ],
      possibleDuplicates: []
    }
  };

  const planDeals: NormalizedPlanDeal[] = [
    planDeal("502", "s", "Алия Тестовая", { isNewStage: true, sum: 1_200_000 }),
    planDeal("910", "s", "Алия Тестовая", { isNewStage: false, sum: 5_000_000, month: "2026-11" }),
    planDeal("999", "t", "Борис Тестовый", { customerName: "Секретный Заказчик Бориса", sum: 7_777_777 })
  ];

  const variant = buildManagerVariant({
    pult: f.payload,
    reg,
    planDeals,
    managerId: "s",
    aliases: f.aliases
  })!;

  return { f, variant, reg, planDeals };
}

describe("календарь 2027 и личные отсутствия", () => {
  it("DEFAULT_HOLIDAYS включает праздники РК на 2027 год", () => {
    expect(DEFAULT_HOLIDAYS.has("2027-01-01")).toBe(true);
    expect(DEFAULT_HOLIDAYS.has("2027-01-07")).toBe(true);
    expect(DEFAULT_HOLIDAYS.has("2027-03-22")).toBe(true);
    expect(DEFAULT_HOLIDAYS.has("2027-12-16")).toBe(true);
  });

  it("calculatePersonalPace вычитает дни отпуска только из личного календаря", () => {
    const dates = expandAbsenceDates([{ from: "2026-10-05", to: "2026-10-09", kind: "vacation" }]);
    expect(dates.size).toBe(5);
    const base = calculatePersonalPace("2026-10-28", "2026-10-28 14:00 (UTC+5)");
    const withVacation = calculatePersonalPace("2026-10-28", "2026-10-28 14:00 (UTC+5)", undefined, [
      { from: "2026-10-05", to: "2026-10-09", kind: "vacation" }
    ]);
    expect(withVacation.monthTotal).toBe(base.monthTotal - 5);
    expect(withVacation.wdBefore).toBe(base.wdBefore - 5);
  });
});

describe("НДС 16% в рисках реестра", () => {
  it("не считает 16% НДС (2026+) расхождением суммы портала", () => {
    const risks = buildRegisterRisks([regRow("Алия", "Школа №1", 1_000_000, { portal: 1_160_000 })], true);
    expect(risks.portalMismatch.count).toBe(0);
  });
});

describe("buildHunterDashboardPayload", () => {
  it("строит allowlist-дашборд хантера без утечек чужих данных и бонуса РОП", () => {
    const { variant } = buildTestSample();
    const hunter = buildHunterDashboardPayload(variant);
    const json = JSON.stringify(hunter);

    expect(json).not.toContain("Борис");
    expect(json).not.toContain("Секретный Заказчик");
    expect(json).not.toContain("999999");
    expect(json).not.toContain("bonusRop");
    expect(hunter.viewer.managerId).toBe("s");
  });

  it("считает план/факт выручки, темп отдельно от плана, вал, маржу, бонус МОП и партнёрские отдельно", () => {
    const { variant } = buildTestSample();
    const hunter = buildHunterDashboardPayload(variant);

    expect(hunter.commercial.source).toBe("register");
    expect(hunter.commercial.revenueFact).toBe(10_000_000);
    expect(hunter.commercial.revenuePlan).toBe(15_000_000);
    expect(hunter.commercial.planPct).toBe(67);
    expect(hunter.commercial.pacePct).not.toBeNull();
    expect(hunter.commercial.remaining).toBe(5_000_000);
    expect(hunter.commercial.needPerDay).toBeGreaterThan(0);
    expect(hunter.commercial.val).toBe(2_500_000);
    expect(hunter.commercial.marginPct).toBe(25);
    expect(hunter.commercial.bonusMop).toBe(500_000);
    expect(hunter.commercial.contractsFact).toBe(2);
    expect(hunter.commercial.partnerContracts).toBe(1);
    expect(hunter.commercial.partnerSale).toBe(2_000_000);
    expect(hunter.commercial.coachLine).toContain("Осталось");
  });

  it("показывает успешные дозвоны + попытки + % дозвона, и честный статус untracked для встреч и КП", () => {
    const { variant } = buildTestSample();
    const hunter = buildHunterDashboardPayload(variant);

    const dayCalls = hunter.day.activities.day.metrics.find((m) => m.key === "calls")!;
    expect(dayCalls.fact).toBe(9);
    expect(dayCalls.attempts).toBe(24);
    expect(dayCalls.answerRatePct).toBe(38);
    expect(dayCalls.durationMinutes).toBe(21);
    expect(dayCalls.tracked).toBe(true);

    const dayMeetings = hunter.day.activities.day.metrics.find((m) => m.key === "meetings")!;
    expect(dayMeetings.tracked).toBe(false);
    expect(dayMeetings.cls).toBe("idle");

    const dayProposals = hunter.day.activities.day.metrics.find((m) => m.key === "proposals")!;
    expect(dayProposals.tracked).toBe(false);
    expect(dayProposals.cls).toBe("idle");
  });

  it("разводит долги по 5 корзинам без двойного учёта между newPlans и noNextAction", () => {
    const { variant } = buildTestSample();
    const hunter = buildHunterDashboardPayload(variant);

    const byKey = Object.fromEntries(hunter.day.debts.map((b) => [b.key, b]));
    expect(byKey.wonNoCrm.count).toBe(1);
    expect(byKey.overdue.count).toBe(1);
    expect(byKey.crmOpMismatch.count).toBe(1);
    expect(byKey.newPlans.count).toBe(1);
    // Сделка 502 уже в newPlans — в noNextAction остаётся только 501!
    expect(byKey.noNextAction.count).toBe(1);
    expect(byKey.noNextAction.items[0].dealId).toBe("501");
  });

  it("ранжирует Топ-3 действий по приоритету без дублей dealId и выносит остальное в moreActions", () => {
    const { variant } = buildTestSample();
    const hunter = buildHunterDashboardPayload(variant);

    expect(hunter.day.top3).toHaveLength(3);
    expect(hunter.day.top3[0].category).toBe("won_no_crm");
    expect(hunter.day.top3[0].dealId).toBe("701");
    expect(hunter.day.top3[0].dealUrl).toBe("https://example.invalid/crm/deal/details/701/");
    expect(hunter.day.top3[1].category).toBe("overdue");
    expect(hunter.day.top3[2].category).toBe("crm_op_mismatch");

    const allIds = [...hunter.day.top3, ...hunter.day.moreActions].map((a) => a.dealId).filter(Boolean);
    expect(new Set(allIds).size).toBe(allIds.length);
    expect(hunter.day.moreActions.length).toBeGreaterThan(0);
  });

  it("формирует накопительную динамику с привязкой сделок по дням и готовый отчёт для чата", () => {
    const { variant } = buildTestSample();
    const hunter = buildHunterDashboardPayload(variant);

    const oct10 = hunter.results.daily.find((d) => d.date === "2026-10-10")!;
    const oct20 = hunter.results.daily.find((d) => d.date === "2026-10-20")!;
    expect(oct10.sale).toBe(6_000_000);
    expect(oct10.cumSale).toBe(6_000_000);
    expect(oct10.deals).toHaveLength(1);
    expect(oct20.cumSale).toBe(10_000_000);
    expect(hunter.results.weekly.length).toBeGreaterThan(0);

    expect(hunter.results.chatReport).toContain("Алия Тестовая");
    expect(hunter.results.chatReport).toContain("67%");
    expect(hunter.results.chatReport).toContain("9/15");
    expect(hunter.results.chatReport).toContain("24 поп.");
  });

  it("строит 4 корзины возможностей и аналитику обеспеченности плана", () => {
    const { variant } = buildTestSample();
    const hunter = buildHunterDashboardPayload(variant);

    expect(hunter.opportunities.buckets.new.length).toBe(1);
    expect(hunter.opportunities.buckets.inWork.length).toBe(1);
    expect(hunter.opportunities.buckets.noNextAction.length).toBe(1);
    expect(hunter.opportunities.analytics.openPipelineSum).toBeGreaterThan(0);
    expect(hunter.opportunities.analytics.coverageRatio).not.toBeNull();
    expect(hunter.opportunities.analytics.futureMonths.length).toBeGreaterThan(0);
  });

  it("корректно обрабатывает нулевой план и день в отпуске без NaN и красного отставания", () => {
    const { f, reg, planDeals } = buildTestSample();
    f.payload.hunterConfig = {
      absences: { s: [{ from: "2026-10-28", to: "2026-10-30", kind: "vacation" }] }
    };
    const zeroReg = buildRegisterView({
      fileName: "ОП 28.10.26.xlsx",
      asOf: "2026-10-28",
      month: "2026-10",
      rows: [],
      plans: { Алия: 0 },
      missing: [],
      extraDealsCount: 0
    }) as RegisterSuccessView;
    const v = buildManagerVariant({
      pult: f.payload,
      reg: { ...reg, register: zeroReg },
      planDeals,
      managerId: "s",
      aliases: f.aliases
    })!;
    const hunter = buildHunterDashboardPayload(v);

    expect(hunter.commercial.planPct).toBeNull();
    expect(hunter.commercial.pacePct).toBeNull();
    expect(hunter.commercial.paceCls).toBe("idle");
    expect(hunter.commercial.absenceNotice).toContain("Отпуск");
  });
});
