import { describe, expect, it } from "vitest";
import { attachPlanLotLinksForPult } from "../src/bitrix/gzPlanLotLink.js";
import { buildPlansMonitorView } from "../src/bitrix/salesPult/plans/aggregate.js";
import type { CollectedPlanDeal } from "../src/bitrix/salesPult/plans/collect.js";
import type { PlanLotSummary } from "../src/bitrix/salesPult/plans/types.js";
import { buildRadarView, toPultLinkLotInput, type RadarRawDeal } from "../src/bitrix/salesPult/radar/aggregate.js";
import { filterRadarForManager } from "../src/bitrix/salesPult/radar/filter.js";
import { buildManagerVariant, renderManagerVariant } from "../src/bitrix/salesPult/variants/manager.js";
import { fixture } from "./fixtures/sales-pult/contracts.js";
import type { RegisterPagePayload } from "../src/bitrix/salesPult/site.js";
import type { SalesPultPayload } from "../src/bitrix/salesPult/types.js";

const AS_OF_DATE = "2026-12-20";
const AS_OF_TIME = "2026-12-20T12:00:00+05:00";
const PORTAL = "https://crm.example.test";

const MANAGER_A = { id: "101", name: "Алия Тестовая" };
const MANAGER_B = { id: "202", name: "Борис Секретный" };
const NAMES = new Map([
  [MANAGER_A.id, MANAGER_A.name],
  [MANAGER_B.id, MANAGER_B.name]
]);

function makePlan(overrides: Partial<CollectedPlanDeal> & { id: string; planNumber: string; managerId: string; managerName: string }): CollectedPlanDeal {
  return {
    dealUrl: `${PORTAL}/crm/deal/details/${overrides.id}/`,
    planUrl: `https://procurement.gov.kz/ru/registry/show_plan/${overrides.planNumber}`,
    month: "2026-12",
    customerName: "КГУ «Школа №1»",
    customerBin: "123456789012",
    itemName: "Интерактивная панель 75",
    truCode: "262030.100.000021",
    kind: "Интерактивные панели",
    qty: 2,
    price: 1_500_000,
    sum: 3_000_000,
    method: "Запрос ценовых предложений",
    portalStatus: "Опубликован",
    isNewStage: false,
    outcomeCategory: "published",
    group: "ИП",
    dateCreate: "2026-12-01T10:00:00+05:00",
    outcomeKey: `published:${overrides.planNumber}`,
    isOpen: true,
    isWonCrm: false,
    isLostCrm: false,
    ...overrides
  };
}

function makeRawLot(overrides: Partial<RadarRawDeal> & { ID: string; lotNumber: string }): RadarRawDeal {
  const { lotNumber, ...rest } = overrides;
  return {
    TITLE: `GZ ${lotNumber} — Интерактивная панель 75`,
    STAGE_ID: "C43:NEW",
    STAGE_SEMANTIC_ID: "P",
    CLOSED: "N",
    ASSIGNED_BY_ID: MANAGER_A.id,
    DATE_CREATE: "2026-12-10T10:00:00+05:00",
    BEGINDATE: "2026-12-10",
    CLOSEDATE: "2026-12-25",
    OPPORTUNITY: "5000000",
    ORIGIN_ID: `gz-lot:${lotNumber}`,
    COMMENTS: [
      `GZ лот: ${lotNumber} (Интерактивная панель 75)`,
      "Приём заявок: 2026-12-10 09:00 — 2026-12-25 18:00 (время Алматы)",
      "Статус: Опубликован (прием заявок)",
      `Лот: https://procurement.gov.kz/ru/registry/lots/${lotNumber}`
    ].join("\n"),
    UF_CRM_6627AEBD4503E: "Запрос ценовых предложений",
    UF_CRM_6627AEBD54B8D: "Интерактивная панель 75",
    UF_CRM_6627AEBD67FFF: "2",
    UF_CRM_6627AEBD72587: "КГУ «Школа №1»",
    UF_CRM_6627AEBD85B4D: "Опубликован (прием заявок)",
    ...rest
  };
}

function buildScenario() {
  const plans: CollectedPlanDeal[] = [
    // Manager A plan inside consolidated -ОЛ- lot owned by Manager A
    makePlan({
      id: "51001",
      planNumber: "88417460",
      managerId: MANAGER_A.id,
      managerName: MANAGER_A.name,
      sum: 11_111_111,
      linkedLotIds: ["71001"]
    }),
    // Manager B plan inside the SAME consolidated -ОЛ- lot owned by Manager A
    makePlan({
      id: "52002",
      planNumber: "99528571",
      managerId: MANAGER_B.id,
      managerName: MANAGER_B.name,
      sum: 98_765_432,
      linkedLotIds: ["71001"]
    }),
    // Manager A plan linked to a lot assigned to Manager B
    makePlan({
      id: "51003",
      planNumber: "88417461",
      managerId: MANAGER_A.id,
      managerName: MANAGER_A.name,
      sum: 4_444_444,
      linkedLotIds: ["72002"]
    }),
    // Manager A failed plan covered by Manager B's consolidated secondChance lot (M4)
    makePlan({
      id: "51004",
      planNumber: "88417462",
      managerId: MANAGER_A.id,
      managerName: MANAGER_A.name,
      sum: 6_666_666,
      portalStatus: "Закупка не состоялась",
      outcomeCategory: "cancelled",
      outcomeKey: "failed:закупка не состоялась",
      isOpen: false,
      linkedLotIds: ["72004"]
    }),
    // Manager B failed plan inside the same consolidated secondChance lot
    makePlan({
      id: "52004",
      planNumber: "99528573",
      managerId: MANAGER_B.id,
      managerName: MANAGER_B.name,
      sum: 77_777_777,
      portalStatus: "Закупка не состоялась",
      outcomeCategory: "cancelled",
      outcomeKey: "failed:закупка не состоялась",
      isOpen: false,
      linkedLotIds: ["72004"]
    })
  ];

  const rawLots: RadarRawDeal[] = [
    // Consolidated -ОЛ- lot owned by Manager A, linked to A's 51001 and B's 52002
    makeRawLot({
      ID: "71001",
      lotNumber: "44097736-ОЛ-ОИ2",
      ASSIGNED_BY_ID: MANAGER_A.id,
      OPPORTUNITY: "20000000",
      UF_CRM_S2L_LINKED_PLANS: ["51001", "52002"]
    }),
    // Lot assigned to Manager B, linked to Manager A's plan 51003
    makeRawLot({
      ID: "72002",
      lotNumber: "88417461-ЗЦП1",
      ASSIGNED_BY_ID: MANAGER_B.id,
      OPPORTUNITY: "45678999",
      UF_CRM_S2L_LINKED_PLANS: ["51003"]
    }),
    // Manager B's completely separate lot (not referenced by A)
    makeRawLot({
      ID: "72009",
      lotNumber: "99528572-ЗЦП1",
      ASSIGNED_BY_ID: MANAGER_B.id,
      OPPORTUNITY: "33333333"
    }),
    // Consolidated -ОЛ- failed lot owned by Manager B, linking BOTH A's 51004 and B's 52004
    makeRawLot({
      ID: "72004",
      lotNumber: "44097799-ОЛ-ОИ2",
      ASSIGNED_BY_ID: MANAGER_B.id,
      OPPORTUNITY: "84444443",
      UF_CRM_6627AEBD85B4D: "Закупка не состоялась",
      COMMENTS: [
        "GZ лот: 44097799-ОЛ-ОИ2 (Интерактивная панель 75)",
        "Статус: Закупка не состоялась",
        "Лот: https://procurement.gov.kz/ru/registry/lots/44097799-ОЛ-ОИ2"
      ].join("\n"),
      UF_CRM_S2L_LINKED_PLANS: ["51004", "52004"]
    })
  ];

  const links = attachPlanLotLinksForPult(
    plans.map((p) => ({
      id: p.id,
      dealUrl: p.dealUrl,
      planNumber: p.planNumber,
      planUrl: p.planUrl,
      pointId: p.pointId,
      managerId: p.managerId,
      managerName: p.managerName,
      sum: p.sum,
      itemName: p.itemName,
      linkedLotIds: p.linkedLotIds
    })),
    rawLots.map((r) => toPultLinkLotInput(r, { managerNames: NAMES, portal: PORTAL })),
    Date.parse(AS_OF_TIME)
  );

  const radar = buildRadarView({
    lotDeals: rawLots,
    planDeals: plans,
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

  const enrichedPlanDeals = plans.map(({ linkedLotIds: _l, pointId: _p, ...d }) => ({
    ...d,
    lotRefs: links.planLotRefsById.get(d.id)
  }));

  const plansView = buildPlansMonitorView(enrichedPlanDeals, {
    asOfDate: AS_OF_DATE,
    lotIndex: links.lotIndex,
    planLotRefsById: links.planLotRefsById,
    inRadarLotNumbers
  });

  const f = fixture();
  const pult: SalesPultPayload = {
    ...f.payload,
    asOfDate: AS_OF_DATE,
    portal: PORTAL,
    groups: [
      {
        id: "g1",
        name: "Продажи",
        managers: [
          { ...f.payload.groups[0].managers[0], id: MANAGER_A.id, name: MANAGER_A.name },
          { ...f.payload.groups[1].managers[0], id: MANAGER_B.id, name: MANAGER_B.name }
        ]
      }
    ],
    plans: plansView,
    radar
  };
  const reg: RegisterPagePayload = { asOfDate: AS_OF_DATE, generatedAt: pult.generatedAt, portal: PORTAL, register: f.register };
  return { pult, reg, enrichedPlanDeals, plans, radar };
}

describe("strict role isolation for manager variant (C6 & M4)", () => {
  it("strips all foreign IDs, dealUrls, managerNames, planNumbers, sums, and extra fields from Manager A JSON and HTML", () => {
    const s = buildScenario();
    // Inject accidental extra secret fields on full payload to verify allowlist stripping.
    (s.pult.radar!.ip.submitToday[0] as unknown as Record<string, unknown>).secretCardExtra = "SECRET_CARD_EXTRA";
    (s.pult.plans!.ip!.lotIndex!["88417461-ЗЦП1"] as PlanLotSummary & Record<string, unknown>).secretLotExtra = "SECRET_LOT_EXTRA";
    (s.pult.plans!.ip!.lotIndex!["88417461-ЗЦП1"] as PlanLotSummary).dealUrl = `${PORTAL}/crm/deal/details/72002/`;
    (s.pult.plans!.ip!.lotIndex!["88417461-ЗЦП1"] as PlanLotSummary).managerName = MANAGER_B.name;
    (s.pult.plans!.ip!.lotIndex!["88417461-ЗЦП1"] as PlanLotSummary).sum = 45_678_999;
    (s.pult.plans!.ip!.lotIndex!["88417461-ЗЦП1"] as PlanLotSummary).stageId = "C43:NEW";

    const radarSnapshot = JSON.stringify(s.pult.radar);
    const variant = buildManagerVariant({
      pult: s.pult,
      reg: s.reg,
      planDeals: s.enrichedPlanDeals,
      managerId: MANAGER_A.id
    })!;
    expect(variant).not.toBeNull();
    // Verify original radar was NOT mutated.
    expect(JSON.stringify(s.pult.radar)).toBe(radarSnapshot);

    const rendered = renderManagerVariant(variant);
    const json = JSON.stringify(variant);

    const forbidden = [
      MANAGER_B.name,
      "52002",
      "52004",
      "72002",
      "72004",
      "72009",
      "99528571",
      "99528573",
      "99528572-ЗЦП1",
      "98765432",
      "77777777",
      "45678999",
      "33333333",
      "84444443",
      "/crm/deal/details/52002/",
      "/crm/deal/details/52004/",
      "/crm/deal/details/72002/",
      "/crm/deal/details/72004/",
      "/crm/deal/details/72009/",
      "SECRET_CARD_EXTRA",
      "SECRET_LOT_EXTRA"
    ];

    for (const token of forbidden) {
      expect(json, `JSON leaked ${token}`).not.toContain(token);
      expect(rendered.index, `HTML leaked ${token}`).not.toContain(token);
    }

    // Consolidated lot owned by Manager A keeps ONLY Manager A's plan, strips managerId, counts foreignPlanCount === 1.
    const consolidatedCard = variant.pult.radar!.ip.submitToday.find((c) => c.lotNumber === "44097736-ОЛ-ОИ2")!;
    expect(consolidatedCard).toBeDefined();
    expect(consolidatedCard.isConsolidated).toBe(true);
    expect(consolidatedCard.linkedPlanCount).toBe(2);
    expect(consolidatedCard.foreignPlanCount).toBe(1);
    expect(consolidatedCard.linkedPlans).toHaveLength(1);
    expect(consolidatedCard.linkedPlans![0]).toMatchObject({
      id: "51001",
      planNumber: "88417460",
      managerName: MANAGER_A.name,
      sum: 11_111_111
    });
    expect(consolidatedCard.linkedPlans![0]).not.toHaveProperty("managerId");

    // Foreign-owned lot referenced by Manager A's plan keeps ONLY public portal attributes.
    const foreignLot = variant.pult.plans!.ip!.lotIndex!["88417461-ЗЦП1"];
    expect(foreignLot).toBeDefined();
    expect(Object.keys(foreignLot).sort()).toEqual([
      "endAt",
      "inRadar",
      "isActive",
      "isConsolidated",
      "isExpired",
      "lotNumber",
      "lotUrl",
      "status"
    ]);
    expect(foreignLot.inRadar).toBe(true);
    expect(foreignLot).not.toHaveProperty("id");
    expect(foreignLot).not.toHaveProperty("dealUrl");
    expect(foreignLot).not.toHaveProperty("managerId");
    expect(foreignLot).not.toHaveProperty("managerName");
    expect(foreignLot).not.toHaveProperty("sum");
    expect(foreignLot).not.toHaveProperty("stageId");

    // Own lot referenced by Manager A's plan keeps id (and no redundant dealUrl/managerName/sum/stageId).
    const ownLot = variant.pult.plans!.ip!.lotIndex!["44097736-ОЛ-ОИ2"];
    expect(ownLot).toBeDefined();
    expect(ownLot.id).toBe("71001");
    expect(ownLot).not.toHaveProperty("dealUrl");
    expect(ownLot).not.toHaveProperty("managerName");
    expect(ownLot).not.toHaveProperty("sum");

    // Unreferenced lot is excluded from Manager A's lotIndex.
    expect(variant.pult.plans!.ip!.lotIndex).not.toHaveProperty("99528572-ЗЦП1");
    // Foreign-owned consolidated lot linked to Manager A's failed plan 51004 keeps ONLY public portal fields in lotIndex
    // and NEVER appears as a radar card (only Manager A's own plan card is restored).
    const foreignConsolidatedLot = variant.pult.plans!.ip!.lotIndex!["44097799-ОЛ-ОИ2"];
    expect(foreignConsolidatedLot).toBeDefined();
    expect(Object.keys(foreignConsolidatedLot).sort()).toEqual([
      "endAt",
      "inRadar",
      "isActive",
      "isConsolidated",
      "isExpired",
      "lotNumber",
      "lotUrl",
      "status"
    ]);
    expect(JSON.stringify(variant.pult.radar)).not.toContain("44097799-ОЛ-ОИ2");

    // M4: Manager A's own failed plan 88417462 is NOT hidden by Manager B's consolidated secondChance lot.
    expect(s.radar.ip.secondChance.map((c) => c.lotNumber)).toEqual(["44097799-ОЛ-ОИ2"]);
    expect(variant.pult.radar!.ip.secondChance).toHaveLength(1);
    expect(variant.pult.radar!.ip.secondChance[0]).toMatchObject({
      sourceType: "plan",
      id: "51004",
      planNumber: "88417462",
      managerId: MANAGER_A.id
    });
    expect(variant.pult.radar!.ip.kpis.secondChanceCount).toBe(1);
    expect(variant.pult.radar!.ip.kpis.secondChanceSum).toBe(6_666_666);

    // planItem allowlist never leaks internal keys into openPlans or managers[].planList.
    for (const item of variant.pult.plans!.ip!.managers[0].planList) {
      expect(item).not.toHaveProperty("linkedLotIds");
      expect(item).not.toHaveProperty("pointId");
      expect(item).not.toHaveProperty("managerId");
      expect(item).not.toHaveProperty("outcomeKey");
      expect(item).not.toHaveProperty("lostTo");
    }
  });

  it("filterRadarForManager strips foreign planNumber even if erroneously present on card and never mutates input", () => {
    const base = buildScenario().radar;
    const tampered = {
      ...base,
      ip: {
        ...base.ip,
        submitToday: base.ip.submitToday.map((c) =>
          c.lotNumber === "44097736-ОЛ-ОИ2" ? { ...c, planNumber: "99528571" } : c
        )
      }
    };
    const filtered = filterRadarForManager(tampered, MANAGER_A.id);
    const card = filtered.ip.submitToday.find((c) => c.lotNumber === "44097736-ОЛ-ОИ2")!;
    expect(card.planNumber).toBeUndefined();
    expect(card.foreignPlanCount).toBe(1);
    expect(card.linkedPlans!.map((p) => p.planNumber)).toEqual(["88417460"]);
    expect(tampered.ip.submitToday.find((c) => c.lotNumber === "44097736-ОЛ-ОИ2")!.planNumber).toBe("99528571");
  });
});
