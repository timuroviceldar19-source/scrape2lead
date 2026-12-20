import { describe, expect, it } from "vitest";
import { attachPlanLotLinksForPult } from "../src/bitrix/gzPlanLotLink.js";
import { buildPlansMonitorView, isTrulyPublishedPlan } from "../src/bitrix/salesPult/plans/aggregate.js";
import { normalizePlanDeal, parsePlanMonth, type CollectedPlanDeal } from "../src/bitrix/salesPult/plans/collect.js";
import { buildRadarView, toPultLinkLotInput, type RadarRawDeal } from "../src/bitrix/salesPult/radar/aggregate.js";

const AS_OF_DATE = "2026-12-20";
const AS_OF_TIME = "2026-12-20T12:00:00+05:00";
const PORTAL = "https://crm.example.test";
const NAMES = new Map([["101", "Алия"]]);

const MONTHS_15 = [
  "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
  "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
  "2027-01", "2027-02", "2027-03"
];

function makeRawPlan(id: string, month: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ID: id,
    TITLE: `[GZ ${id}] Интерактивная панель — Школа`,
    CATEGORY_ID: "41",
    ORIGINATOR_ID: "scrape2lead-gz-plans",
    ORIGIN_ID: `gz-plan:${id}`,
    ASSIGNED_BY_ID: "101",
    DATE_CREATE: `${month}-05T10:00:00+05:00`,
    STAGE_ID: "C41:PREPARATION",
    STAGE_SEMANTIC_ID: "P",
    CLOSED: "N",
    OPPORTUNITY: "1000000",
    UF_CRM_PLAN_ID: id,
    UF_CRM_MONTH: month,
    UF_CRM_COUNT: "1",
    UF_CRM_PRICE_PER_UNIT: "1000000",
    UF_CRM_ENSTRU_NAME: "Интерактивная панель 75",
    UF_CRM_REF_ENSTRU_CODE: "262030.100.000021",
    UF_CRM_6627AEBD72587: "КГУ «Школа»",
    UF_CRM_6627AEBD7C2D2: "123456789012",
    UF_CRM_6627AEBD4503E: "ЗЦП",
    UF_CRM_PLAN_STATUS: "Утвержден",
    ...extra
  };
}

function makeRawLot(id: string, lotNumber: string, extra: Partial<RadarRawDeal> = {}): RadarRawDeal {
  return {
    ID: id,
    TITLE: `GZ ${lotNumber} — Интерактивная панель 75`,
    STAGE_ID: "C43:PREPARATION",
    STAGE_SEMANTIC_ID: "P",
    CLOSED: "N",
    ASSIGNED_BY_ID: "101",
    DATE_CREATE: "2026-12-10T10:00:00+05:00",
    BEGINDATE: "2026-12-10",
    CLOSEDATE: "2026-12-28",
    OPPORTUNITY: "1000000",
    ORIGIN_ID: `gz-lot:${lotNumber}`,
    COMMENTS: [
      `GZ лот: ${lotNumber} (Интерактивная панель 75)`,
      "Приём заявок: 2026-12-10 09:00 — 2026-12-28 18:00 (время Алматы)",
      "Статус: Опубликован (прием заявок)",
      `Лот: https://procurement.gov.kz/ru/registry/lots/${lotNumber}`
    ].join("\n"),
    UF_CRM_6627AEBD4503E: "ЗЦП",
    UF_CRM_6627AEBD54B8D: "Интерактивная панель 75",
    UF_CRM_6627AEBD67FFF: "1",
    UF_CRM_6627AEBD72587: "КГУ «Школа»",
    UF_CRM_6627AEBD85B4D: "Опубликован (прием заявок)",
    ...extra
  };
}

describe("2026-2027 rollover, lot linkage, compact lotIndex, and secondChance dedupe", () => {
  it("handles 15 months, closed/stale/active lots, contract-draft exclusion, 1:N ordering, and -ОЛ- dedupe", () => {
    const rawPlans: Record<string, unknown>[] = [];
    // 1 baseline approved plan in every month 2026-01..2027-03 (15 plans)
    MONTHS_15.forEach((m, idx) => {
      rawPlans.push(makeRawPlan(String(1000 + idx), m, { OPPORTUNITY: "1000000" }));
    });

    // 2026-12 special plans:
    // 1) Active linked plan with 1:N re-announcements (ЗЦП1 stale + ЗЦП10 active -> ЗЦП10 must be primary!)
    rawPlans.push(makeRawPlan("2001", "2026-12", {
      OPPORTUNITY: "2000000",
      UF_CRM_PLAN_STATUS: "Опубликован",
      UF_CRM_S2L_GZ_OUTCOME: "published:2001",
      UF_CRM_S2L_LINKED_LOTS: ["9001", "9002"]
    }));
    // 2) Linked to a CLOSED lot (inRadar must be false!)
    rawPlans.push(makeRawPlan("2002", "2026-12", {
      OPPORTUNITY: "3000000",
      UF_CRM_PLAN_STATUS: "Опубликован",
      UF_CRM_S2L_GZ_OUTCOME: "published:2002",
      UF_CRM_S2L_LINKED_LOTS: ["9003"]
    }));
    // 3) Linked to a STALE "Опубликован" lot whose endAt is in the past (isActive must be false, isExpired true!)
    rawPlans.push(makeRawPlan("2003", "2026-12", {
      OPPORTUNITY: "4000000",
      UF_CRM_PLAN_STATUS: "Опубликован",
      UF_CRM_S2L_GZ_OUTCOME: "published:2003",
      UF_CRM_S2L_LINKED_LOTS: ["9004"]
    }));
    // 4) contract-draft plan (outcomeCategory stays "published", MUST NOT count in publishedWithoutLotCount!)
    rawPlans.push(makeRawPlan("2004", "2026-12", {
      OPPORTUNITY: "5000000",
      UF_CRM_PLAN_STATUS: "Проект договора",
      UF_CRM_S2L_GZ_OUTCOME: "contract-draft:2004"
    }));
    // 5) Truly published plan WITHOUT any lot (MUST count in publishedWithoutLotCount!)
    rawPlans.push(makeRawPlan("2005", "2027-01", {
      OPPORTUNITY: "6000000",
      UF_CRM_PLAN_STATUS: "Опубликован",
      UF_CRM_S2L_GZ_OUTCOME: "published:2005"
    }));
    // 6) Two failed plans covered by a single consolidated -ОЛ- secondChance lot
    rawPlans.push(makeRawPlan("2006", "2027-02", {
      OPPORTUNITY: "7000000",
      UF_CRM_PLAN_STATUS: "Закупка не состоялась",
      UF_CRM_S2L_GZ_OUTCOME: "failed:2006",
      STAGE_SEMANTIC_ID: "F",
      CLOSED: "Y"
    }));
    rawPlans.push(makeRawPlan("2007", "2027-03", {
      OPPORTUNITY: "8000000",
      UF_CRM_PLAN_STATUS: "Закупка не состоялась",
      UF_CRM_S2L_GZ_OUTCOME: "failed:2007",
      STAGE_SEMANTIC_ID: "F",
      CLOSED: "Y"
    }));

    const planDeals = rawPlans
      .map((r) => normalizePlanDeal(r, { asOfDate: AS_OF_DATE, portal: PORTAL, managerNames: NAMES }))
      .filter((d): d is CollectedPlanDeal => d !== null);

    expect(planDeals.find((d) => d.id === "2004")?.outcomeCategory).toBe("published");
    expect(isTrulyPublishedPlan(planDeals.find((d) => d.id === "2004")!)).toBe(false);
    expect(isTrulyPublishedPlan(planDeals.find((d) => d.id === "2005")!)).toBe(true);

    const rawLots: RadarRawDeal[] = [
      // 1:N older attempt (stale)
      makeRawLot("9001", "2001-ЗЦП1", {
        COMMENTS: [
          "GZ лот: 2001-ЗЦП1",
          "Приём заявок: 2026-12-01 09:00 — 2026-12-05 18:00 (время Алматы)",
          "Статус: Опубликован (прием заявок)"
        ].join("\n"),
        CLOSEDATE: "2026-12-05"
      }),
      // 1:N newer active attempt (ЗЦП10 > ЗЦП1 and future endAt)
      makeRawLot("9002", "2001-ЗЦП10", {
        COMMENTS: [
          "GZ лот: 2001-ЗЦП10",
          "Приём заявок: 2026-12-15 09:00 — 2026-12-30 18:00 (время Алматы)",
          "Статус: Опубликован (прием заявок)",
          "Лот: https://procurement.gov.kz/ru/registry/lots/2001-ЗЦП10"
        ].join("\n"),
        CLOSEDATE: "2026-12-30"
      }),
      // Closed lot (never in radar)
      makeRawLot("9003", "2002-ЗЦП1", {
        STAGE_ID: "C43:WON",
        STAGE_SEMANTIC_ID: "S",
        CLOSED: "Y",
        UF_CRM_6627AEBD85B4D: "Закупка состоялась"
      }),
      // Stale Опубликован lot with past endAt in work stage (excluded from radar -> inRadar: false, isActive: false)
      makeRawLot("9004", "2003-ЗЦП1", {
        STAGE_ID: "C43:EXECUTING",
        STAGE_SEMANTIC_ID: "P",
        CLOSED: "N",
        COMMENTS: [
          "GZ лот: 2003-ЗЦП1",
          "Приём заявок: 2026-12-01 09:00 — 2026-12-10 18:00 (время Алматы)",
          "Статус: Опубликован"
        ].join("\n"),
        CLOSEDATE: "2026-12-10",
        UF_CRM_6627AEBD85B4D: "Опубликован"
      }),
      // Consolidated -ОЛ- secondChance lot covering BOTH 2006 and 2007
      makeRawLot("9005", "55000001-ОЛ-ОИ2", {
        STAGE_ID: "C43:NEW",
        STAGE_SEMANTIC_ID: "P",
        CLOSED: "N",
        OPPORTUNITY: "15000000",
        UF_CRM_6627AEBD85B4D: "Закупка не состоялась",
        COMMENTS: [
          "GZ лот: 55000001-ОЛ-ОИ2",
          "Статус: Закупка не состоялась",
          "Лот: https://procurement.gov.kz/ru/registry/lots/55000001-ОЛ-ОИ2"
        ].join("\n"),
        UF_CRM_S2L_LINKED_PLANS: ["2006", "2007"]
      })
    ];

    const links = attachPlanLotLinksForPult(
      planDeals.map((d) => ({
        id: d.id,
        dealUrl: d.dealUrl,
        planNumber: d.planNumber,
        planUrl: d.planUrl,
        pointId: d.pointId,
        managerId: d.managerId,
        managerName: d.managerName,
        sum: d.sum,
        itemName: d.itemName,
        linkedLotIds: d.linkedLotIds
      })),
      rawLots.map((r) => toPultLinkLotInput(r, { managerNames: NAMES, portal: PORTAL })),
      Date.parse(AS_OF_TIME)
    );

    const radar = buildRadarView({
      lotDeals: rawLots,
      planDeals,
      asOfDate: AS_OF_DATE,
      asOfTime: AS_OF_TIME,
      portal: PORTAL,
      managerNames: NAMES,
      lotLinkedPlansById: links.lotLinkedPlansById,
      lotLinkedPlansByNumber: links.lotLinkedPlansByNumber
    });

    const inRadarLotNumbers = new Set<string>();
    for (const g of [radar.ip, radar.kt]) {
      for (const col of [g.submitToday, g.discussion, g.secondChance, g.missed]) {
        for (const c of col) if (c.sourceType === "lot" && c.lotNumber) inRadarLotNumbers.add(c.lotNumber);
      }
    }

    const plansSnapshot = JSON.stringify(planDeals);
    const view = buildPlansMonitorView(planDeals, {
      asOfDate: AS_OF_DATE,
      lotIndex: links.lotIndex,
      planLotRefsById: links.planLotRefsById,
      inRadarLotNumbers
    });
    expect(JSON.stringify(planDeals)).toBe(plansSnapshot);

    const ip = view.ip!;
    // All 15 months from 2026-01 through 2027-03 are present in order.
    expect(ip.months.map((m) => m.m)).toEqual(MONTHS_15);

    // 5 plans have linked lots: 2001 (2M), 2002 (3M), 2003 (4M), 2006 (7M), 2007 (8M) => sum 24M.
    expect(ip.total.withLotCount).toBe(5);
    expect(ip.total.withLotSum).toBe(24_000_000);

    // Only plan 2005 (6M) is truly published without a lot! contract-draft (2004, 5M) is EXCLUDED!
    expect(ip.total.publishedWithoutLotCount).toBe(1);
    expect(ip.total.publishedWithoutLotSum).toBe(6_000_000);
    // Month slices are independently accurate.
    expect(ip.monthViews["2026-12"].total.publishedWithoutLotCount).toBe(0);
    expect(ip.monthViews["2027-01"].total.publishedWithoutLotCount).toBe(1);
    expect(ip.monthViews["2027-01"].total.publishedWithoutLotSum).toBe(6_000_000);
    expect(ip.monthViews["2027-02"].total.withLotCount).toBe(1);
    expect(ip.monthViews["2027-03"].total.withLotCount).toBe(1);

    // 1:N ordering: active ЗЦП10 is first in lotRefs, stale ЗЦП1 is second.
    const plan2001 = ip.openPlans.find((p) => p.id === "2001")!;
    expect(plan2001.lotRefs).toEqual(["2001-ЗЦП10", "2001-ЗЦП1"]);
    expect(plan2001.lifecycleStage).toBe("lot-active");

    // Closed lot -> inRadar: false, lifecycleStage: "lot-closed".
    const plan2002 = ip.openPlans.find((p) => p.id === "2002")!;
    expect(plan2002.lifecycleStage).toBe("lot-closed");
    expect(ip.lotIndex!["2002-ЗЦП1"].inRadar).toBe(false);
    expect(ip.lotIndex!["2002-ЗЦП1"].isActive).toBe(false);

    // Stale Опубликован lot -> isActive: false, isExpired: true, inRadar: false, lifecycleStage: "lot-expired".
    const plan2003 = ip.openPlans.find((p) => p.id === "2003")!;
    expect(plan2003.lifecycleStage).toBe("lot-expired");
    expect(ip.lotIndex!["2003-ЗЦП1"].isActive).toBe(false);
    expect(ip.lotIndex!["2003-ЗЦП1"].isExpired).toBe(true);
    expect(ip.lotIndex!["2003-ЗЦП1"].inRadar).toBe(false);

    // contract-draft -> lifecycleStage: "plan" (NOT "published-no-lot").
    expect(ip.openPlans.find((p) => p.id === "2004")!.lifecycleStage).toBe("plan");
    // Truly published without lot -> lifecycleStage: "published-no-lot".
    expect(ip.openPlans.find((p) => p.id === "2005")!.lifecycleStage).toBe("published-no-lot");

    // Active lot is in radar.
    expect(ip.lotIndex!["2001-ЗЦП10"].inRadar).toBe(true);
    expect(ip.lotIndex!["2001-ЗЦП10"].isActive).toBe(true);

    // Compact lotIndex: no redundant dealUrl, managerName, sum, stageId.
    for (const summary of Object.values(ip.lotIndex!)) {
      expect(summary).not.toHaveProperty("dealUrl");
      expect(summary).not.toHaveProperty("managerName");
      expect(summary).not.toHaveProperty("sum");
      expect(summary).not.toHaveProperty("stageId");
    }

    // Consolidated -ОЛ- secondChance lot deduplicates BOTH plans 2006 and 2007!
    expect(radar.ip.secondChance).toHaveLength(1);
    expect(radar.ip.secondChance[0].lotNumber).toBe("55000001-ОЛ-ОИ2");
    expect(radar.ip.secondChance[0].isConsolidated).toBe(true);
    expect(radar.ip.secondChance[0].linkedPlanCount).toBe(2);
    expect(radar.ip.secondChance[0].linkedPlans!.map((p) => p.planNumber).sort()).toEqual(["2006", "2007"]);
  });

  it("rolls bare Jan-Jun plan months created in Nov-Dec into next year without breaking explicit years or Oct imports", () => {
    expect(parsePlanMonth("Январь", "2026-12-01T07:00:00+03:00", "2026-12-20")).toBe("2027-01");
    expect(parsePlanMonth("Март", "2026-12-20T07:19:36+03:00", "2026-12-20")).toBe("2027-03");
    expect(parsePlanMonth("Июнь", "2026-12-20T07:19:36+03:00", "2026-12-20")).toBe("2027-06");
    expect(parsePlanMonth("Февраль", "2026-11-15T10:00:00+03:00", "2026-12-20")).toBe("2027-02");
    expect(parsePlanMonth("Декабрь", "2026-12-20T07:19:36+03:00", "2026-12-20")).toBe("2026-12");
    expect(parsePlanMonth("Ноябрь", "2026-12-20T07:19:36+03:00", "2026-12-20")).toBe("2026-11");
    expect(parsePlanMonth("Март 2027", "2026-12-20T07:19:36+03:00", "2026-12-20")).toBe("2027-03");
    expect(parsePlanMonth("Март 2026", "2026-12-20T07:19:36+03:00", "2026-12-20")).toBe("2026-03");
    expect(parsePlanMonth("Март", "2026-10-20T07:00:00+03:00", "2026-12-20")).toBe("2026-03");
    expect(parsePlanMonth("02", "", "2025-11-03")).toBe("2025-02");
  });
});
