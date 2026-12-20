import { describe, expect, it, vi } from "vitest";
import {
  attachPlanLotLinksForPult,
  buildPlanIndex,
  buildPlanLotTimelineComment,
  buildSafeDealLinkUpdate,
  comparePlanPriority,
  extractLotPlanPrefix,
  FORBIDDEN_DEAL_UPDATE_FIELDS,
  formatCrmDealRefs,
  hasExistingLotComment,
  isConsolidatedLotNumber,
  isLotTrulyActive,
  isTerminalLotStatus,
  LINKED_LOTS_FIELD,
  LINKED_PLANS_FIELD,
  parseCrmDealRef,
  parseLotAttemptNumber,
  PLAN_LOT_COMMENT_PREFIX,
  resolvePlanLotMatches,
  selectPrimaryLot,
  type LotLinkDeal,
  type PlanLinkDeal
} from "../src/bitrix/gzPlanLotLink.js";
import type { GzItemFamilies } from "../src/bitrix/gzDealOutcome.js";

const FAMILIES: GzItemFamilies = {
  groups: [
    ["262030.100.000021", "262030.100.000043", "279020"],
    ["262011", "262013", "262040.000.000267", "265152.790.000067"]
  ],
  wildcards: ["329959.900.000019", "329953.000"]
};

const AS_OF_MS = Date.parse("2026-12-20T12:00:00+05:00");

function makePlan(overrides: Partial<PlanLinkDeal> & { ID: string }): PlanLinkDeal {
  return {
    ORIGINATOR_ID: "scrape2lead-gz-plans",
    CATEGORY_ID: 9,
    STAGE_SEMANTIC_ID: "P",
    CLOSED: "N",
    COMPANY_ID: "100",
    UF_CRM_6A436D5A19612: "262013.000.000011",
    UF_CRM_6627AEBD54B8D: "Компьютер",
    OPPORTUNITY: "1000000",
    ...overrides
  };
}

function makeLot(overrides: Partial<LotLinkDeal> & { ID: string; lotNumber: string }): LotLinkDeal {
  return {
    COMPANY_ID: "100",
    OPPORTUNITY: "1000000",
    enstruCode: "262013.000.000011",
    itemName: "Компьютер",
    status: "Опубликован",
    ...overrides
  };
}

describe("parseCrmDealRef & formatCrmDealRefs", () => {
  it("parses plain, prefixed, numeric, and array deal references and ignores invalid values", () => {
    expect(parseCrmDealRef("60511")).toEqual(["60511"]);
    expect(parseCrmDealRef("D_60511")).toEqual(["60511"]);
    expect(parseCrmDealRef(60511)).toEqual(["60511"]);
    expect(parseCrmDealRef(["D_60511", "60511", 59353, "L_12", "C_9", "0", "", null, false])).toEqual([
      "60511",
      "59353"
    ]);
    expect(parseCrmDealRef(undefined)).toEqual([]);
  });

  it("formats unique IDs sorted numerically ascending in plain and prefixed modes", () => {
    expect(formatCrmDealRefs(["D_100", "20", "100", "3"])).toEqual(["3", "20", "100"]);
    expect(formatCrmDealRefs(["100", "3", "20"], "prefixed")).toEqual(["D_3", "D_20", "D_100"]);
  });
});

describe("comparePlanPriority", () => {
  it("orders won > open > hasTruCode > higher numeric ID", () => {
    const base = { id: "100", outcomeCategory: "open", isOpen: true, truCode: "262013.000.000011" };
    expect(comparePlanPriority({ ...base, outcomeCategory: "won", isOpen: false }, base)).toBeGreaterThan(0);
    expect(comparePlanPriority(base, { ...base, id: "999", isOpen: false })).toBeGreaterThan(0);
    expect(comparePlanPriority(base, { ...base, id: "999", truCode: "" })).toBeGreaterThan(0);
    expect(comparePlanPriority({ ...base, id: "1000" }, { ...base, id: "999" })).toBeGreaterThan(0);
  });
});

describe("lot number & status helpers", () => {
  it("detects consolidated -ОЛ- / -ОЛ lots case-insensitively", () => {
    expect(isConsolidatedLotNumber("44097736-ОЛ-ОИ2")).toBe(true);
    expect(isConsolidatedLotNumber("44097736-ол")).toBe(true);
    expect(isConsolidatedLotNumber("44097736-ОЛ2")).toBe(true);
    expect(isConsolidatedLotNumber("89541760-ЗЦП1")).toBe(false);
    expect(isConsolidatedLotNumber("89541760-ОИ5")).toBe(false);
  });

  it("extracts numeric plan prefix only for non-consolidated lots", () => {
    expect(extractLotPlanPrefix("89541760-ЗЦП1")).toBe("89541760");
    expect(extractLotPlanPrefix("44097736-ОЛ-ОИ2")).toBeNull();
    expect(extractLotPlanPrefix("invalid")).toBeNull();
  });

  it("parses numeric trailing attempt suffix cleanly", () => {
    expect(parseLotAttemptNumber("89541760-ЗЦП10")).toBe(10);
    expect(parseLotAttemptNumber("89541760-ЗЦП2")).toBe(2);
    expect(parseLotAttemptNumber("89541760-ОИ5")).toBe(5);
    expect(parseLotAttemptNumber("44097736-ОЛ-ОИ2")).toBe(2);
    expect(parseLotAttemptNumber("89541760-ОИ")).toBe(0);
    expect(parseLotAttemptNumber("89541760")).toBe(0);
  });

  it("recognizes terminal statuses including ё/е variants", () => {
    expect(isTerminalLotStatus("Закупка состоялась")).toBe(true);
    expect(isTerminalLotStatus("Закупка не состоялась")).toBe(true);
    expect(isTerminalLotStatus("Отменён")).toBe(true);
    expect(isTerminalLotStatus("Отменен")).toBe(true);
    expect(isTerminalLotStatus("Отказ от закупки")).toBe(true);
    expect(isTerminalLotStatus("Договор заключён")).toBe(true);
    expect(isTerminalLotStatus("Договор действует")).toBe(true);
    expect(isTerminalLotStatus("Завершено")).toBe(true);
    expect(isTerminalLotStatus("Завершён")).toBe(true);
    expect(isTerminalLotStatus("Опубликован")).toBe(false);
    expect(isTerminalLotStatus("Опубликован (прием заявок)")).toBe(false);
  });
});

describe("isLotTrulyActive & selectPrimaryLot", () => {
  it("treats stale Опубликован lots with past endAt as inactive (C7 bug fix)", () => {
    expect(
      isLotTrulyActive(
        {
          stageSemanticId: "P",
          status: "Опубликован",
          endAt: "2026-12-19T18:00:00+05:00"
        },
        AS_OF_MS
      )
    ).toBe(false);
    expect(
      isLotTrulyActive(
        {
          stageSemanticId: "P",
          status: "Опубликован",
          endAt: "2026-12-22T18:00:00+05:00"
        },
        AS_OF_MS
      )
    ).toBe(true);
    expect(
      isLotTrulyActive(
        {
          stageSemanticId: "P",
          status: "Отменен",
          endAt: "2026-12-22T18:00:00+05:00"
        },
        AS_OF_MS
      )
    ).toBe(false);
    expect(
      isLotTrulyActive(
        {
          closed: "Y",
          status: "Опубликован",
          endAt: "2026-12-22T18:00:00+05:00"
        },
        AS_OF_MS
      )
    ).toBe(false);
  });

  it("picks truly active lot over expired higher attempt, and prefers ЗЦП10 over ЗЦП2 (H6)", () => {
    const expiredHigherAttempt = {
      id: "900",
      lotNumber: "56805-ЗЦП10",
      stageSemanticId: "P",
      status: "Опубликован",
      endAt: "2026-12-15T18:00:00+05:00"
    };
    const activeLowerAttempt = {
      id: "850",
      lotNumber: "56805-ЗЦП2",
      stageSemanticId: "P",
      status: "Опубликован",
      endAt: "2026-12-23T18:00:00+05:00"
    };
    expect(selectPrimaryLot([expiredHigherAttempt, activeLowerAttempt], AS_OF_MS)?.id).toBe("850");

    const bothExpired = [
      { id: "10", lotNumber: "56805-ЗЦП2", stageSemanticId: "P", status: "Опубликован", endAt: "2026-12-15T18:00:00+05:00" },
      { id: "9", lotNumber: "56805-ЗЦП10", stageSemanticId: "P", status: "Опубликован", endAt: "2026-12-15T18:00:00+05:00" }
    ];
    expect(selectPrimaryLot(bothExpired, AS_OF_MS)?.lotNumber).toBe("56805-ЗЦП10");
    expect(selectPrimaryLot([], AS_OF_MS)).toBeNull();
  });

  it("prefers latest endAt when active status matches, without mutating input", () => {
    const lots = [
      { id: "1", lotNumber: "100-ЗЦП10", stageSemanticId: "P", status: "Опубликован", endAt: "2026-12-21T10:00:00+05:00" },
      { id: "2", lotNumber: "100-ЗЦП2", stageSemanticId: "P", status: "Опубликован", endAt: "2026-12-25T10:00:00+05:00" }
    ];
    const snapshot = [...lots];
    expect(selectPrimaryLot(lots, AS_OF_MS)?.id).toBe("2");
    expect(lots).toEqual(snapshot);
  });
});

describe("buildPlanIndex", () => {
  it("excludes lot deals in cat=9 and resolves duplicate UF_CRM_PLAN_ID groups via comparePlanPriority", () => {
    const index = buildPlanIndex([
      makePlan({ ID: "100", UF_CRM_PLAN_ID: "888001", UF_CRM_6A436D5A3614C: "999001", STAGE_SEMANTIC_ID: "F", CLOSED: "Y" }),
      makePlan({ ID: "101", UF_CRM_PLAN_ID: "888001", ORIGIN_ID: "gz-plan:999002", STAGE_SEMANTIC_ID: "P", CLOSED: "N" }),
      makePlan({ ID: "102", UF_CRM_PLAN_ID: "888001", STAGE_SEMANTIC_ID: "S", CLOSED: "Y" }),
      makePlan({ ID: "200", ORIGINATOR_ID: "scrape2lead-gz-lots", ORIGIN_ID: "gz-lot:12345", UF_CRM_PLAN_ID: "888002" }),
      makePlan({ ID: "201", ORIGIN_ID: "gz-lot:12346", UF_CRM_PLAN_ID: "888003" }),
      makePlan({ ID: "300", TITLE: "Монитор [GZ 777001] — Акимат", UF_CRM_1782386293000_IU_XLS: "777002" })
    ]);

    expect(index.excludedLotIds).toEqual(["200", "201"]);
    expect(index.byRootRecordId.get("888001")).toBe("102");
    expect(index.byPointId.get("999001")).toBe("102");
    expect(index.byPointId.get("999002")).toBe("102");
    expect(index.duplicateGroups["888001"]).toEqual({
      rootRecordId: "888001",
      canonicalId: "102",
      duplicateIds: ["101", "100"]
    });
    expect(index.byRootRecordId.get("777001")).toBe("300");
    expect(index.byRootRecordId.get("777002")).toBe("300");
  });
});

describe("resolvePlanLotMatches (4-tier)", () => {
  it("resolves Tier 1 prefix, Tier 2 N:1 -ОЛ- points, Tier 3 rootrecord with item check, and Tier 4 advisory", async () => {
    const planIndex = buildPlanIndex([
      makePlan({ ID: "501", UF_CRM_PLAN_ID: "89541760", UF_CRM_6A436D5A3614C: "89541799", COMPANY_ID: "10" }),
      makePlan({ ID: "502", UF_CRM_PLAN_ID: "59353", UF_CRM_6A436D5A3614C: "70001", COMPANY_ID: "20" }),
      makePlan({ ID: "503", UF_CRM_PLAN_ID: "59495", UF_CRM_6A436D5A3614C: "70002", COMPANY_ID: "20" }),
      makePlan({ ID: "504", UF_CRM_PLAN_ID: "59583", UF_CRM_6A436D5A19612: "262030.100.000021", UF_CRM_6627AEBD54B8D: "Панель", COMPANY_ID: "30" }),
      makePlan({ ID: "505", UF_CRM_PLAN_ID: "60000", COMPANY_ID: "40", OPPORTUNITY: "2500000" }),
      makePlan({ ID: "506", UF_CRM_PLAN_ID: "60001", UF_CRM_6A436D5A19612: "262013.000.000011", COMPANY_ID: "50", OPPORTUNITY: "3000000" })
    ]);

    const fetchOwsLots = vi.fn(async () => [
      { lotNumber: "44097736-ОЛ-ОИ2", pointList: [70001, 70002], status: "Опубликован" },
      { lotNumber: "44098565-ОЛ-ОИ2", pointList: [90001], status: "Опубликован" },
      { lotNumber: "44099999-ЗЦП1", pointList: [90002], status: "Опубликован" },
      { lotNumber: "44100000-ЗЦП1", pointList: [90003], status: "Опубликован" }
    ]);
    const fetchOwsPlans = vi.fn(async () => [
      { id: 90001, rootrecordId: 59583, refEnstruCode: "279020.000.000001", nameRu: "LCD панель" },
      // Mismatched item class (skirting board vs panel) -> MUST NOT link in Tier 3!
      { id: 90002, rootrecordId: 59583, refEnstruCode: "222319.900.000001", nameRu: "Плинтус" },
      // Missing item info -> isSameGzItem returns null -> MUST NOT link in Tier 3!
      { id: 90003, rootrecordId: 59583, refEnstruCode: "", nameRu: "" }
    ]);

    const lots: LotLinkDeal[] = [
      makeLot({ ID: "1", lotNumber: "89541760-ЗЦП1" }),
      makeLot({ ID: "2", lotNumber: "44097736-ОЛ-ОИ2", COMPANY_ID: "20" }),
      makeLot({ ID: "3", lotNumber: "44098565-ОЛ-ОИ2", COMPANY_ID: "30" }),
      makeLot({ ID: "4", lotNumber: "44099999-ЗЦП1", COMPANY_ID: "99" }),
      makeLot({ ID: "5", lotNumber: "44100000-ЗЦП1", COMPANY_ID: "99" }),
      makeLot({ ID: "6", lotNumber: "77700000-ЗЦП1", COMPANY_ID: "40", OPPORTUNITY: "2500000.5" })
    ];

    const results = await resolvePlanLotMatches(lots, planIndex, {
      fetchOwsLots,
      fetchOwsPlans,
      itemFamilies: FAMILIES,
      allowHeuristic: false
    });

    expect(fetchOwsLots).toHaveBeenCalledTimes(1);
    expect(fetchOwsLots).toHaveBeenCalledWith([
      "44097736-ОЛ-ОИ2",
      "44098565-ОЛ-ОИ2",
      "44099999-ЗЦП1",
      "44100000-ЗЦП1",
      "77700000-ЗЦП1"
    ]);
    expect(fetchOwsPlans).toHaveBeenCalledTimes(1);

    expect(results[0]).toMatchObject({ lotId: "1", tier: 1, planIds: ["501"], confidence: "high", shouldWriteCrm: true });
    expect(results[1]).toMatchObject({ lotId: "2", tier: 2, isConsolidated: true, planIds: ["502", "503"], shouldWriteCrm: true });
    expect(results[2]).toMatchObject({ lotId: "3", tier: 3, isConsolidated: true, planIds: ["504"], shouldWriteCrm: true });
    expect(results[3]).toMatchObject({ lotId: "4", tier: null, planIds: [], shouldWriteCrm: false });
    expect(results[4]).toMatchObject({ lotId: "5", tier: null, planIds: [], shouldWriteCrm: false });
    expect(results[5]).toMatchObject({
      lotId: "6",
      tier: 4,
      confidence: "medium",
      planIds: ["505"],
      advisoryOnly: true,
      shouldWriteCrm: false
    });
  });

  it("refuses Tier 3 when isSameGzItem returns false or null even if rootrecordId matches", async () => {
    const planIndex = buildPlanIndex([
      makePlan({ ID: "601", UF_CRM_PLAN_ID: "888888", UF_CRM_6A436D5A19612: "262013.000.000011", UF_CRM_6627AEBD54B8D: "Компьютер" })
    ]);
    const results = await resolvePlanLotMatches(
      [makeLot({ ID: "77", lotNumber: "555555-ОЛ-ОИ1", COMPANY_ID: "999" })],
      planIndex,
      {
        fetchOwsLots: async () => [{ lotNumber: "555555-ОЛ-ОИ1", pointList: [111] }],
        fetchOwsPlans: async () => [{ id: 111, rootrecordId: 888888, refEnstruCode: "999999.000.000001", nameRu: "Услуги" }],
        itemFamilies: FAMILIES
      }
    );
    expect(results[0].planIds).toEqual([]);
    expect(results[0].tier).toBeNull();
  });

  it("skips Tier 4 heuristic when multiple plans match, and allows write only with allowHeuristic=true", async () => {
    const planIndex = buildPlanIndex([
      makePlan({ ID: "701", UF_CRM_PLAN_ID: "1", COMPANY_ID: "70", OPPORTUNITY: "500000" }),
      makePlan({ ID: "702", UF_CRM_PLAN_ID: "2", COMPANY_ID: "70", OPPORTUNITY: "500000" }),
      makePlan({ ID: "703", UF_CRM_PLAN_ID: "3", COMPANY_ID: "71", OPPORTUNITY: "500000" })
    ]);
    const results = await resolvePlanLotMatches(
      [
        makeLot({ ID: "81", lotNumber: "900001-ЗЦП1", COMPANY_ID: "70", OPPORTUNITY: "500000" }),
        makeLot({ ID: "82", lotNumber: "900002-ЗЦП1", COMPANY_ID: "71", OPPORTUNITY: "500000" })
      ],
      planIndex,
      { itemFamilies: FAMILIES, allowHeuristic: true }
    );
    expect(results[0].planIds).toEqual([]);
    expect(results[1]).toMatchObject({ tier: 4, planIds: ["703"], advisoryOnly: false, shouldWriteCrm: true });
  });
});

describe("buildSafeDealLinkUpdate", () => {
  it("merges existing and added IDs idempotently and never includes forbidden fields", () => {
    const first = buildSafeDealLinkUpdate(["D_500"], ["600", "500"], {
      targetField: LINKED_LOTS_FIELD
    });
    expect(first).not.toBeNull();
    expect(first?.fields).toEqual({ [LINKED_LOTS_FIELD]: ["500", "600"] });
    for (const forbidden of FORBIDDEN_DEAL_UPDATE_FIELDS) {
      expect(first?.fields).not.toHaveProperty(forbidden);
    }

    const noop = buildSafeDealLinkUpdate(["500", "600"], ["D_500"], {
      targetField: LINKED_LOTS_FIELD
    });
    expect(noop).toBeNull();
  });

  it("writes scalar UF_CRM_PLAN_ID and UF_CRM_PLAN_LINK only for 1:1 lot updates with empty existing fields", () => {
    const oneToOne = buildSafeDealLinkUpdate([], ["100"], {
      isLot: true,
      targetField: LINKED_PLANS_FIELD,
      planIdValue: "89541760",
      planLinkValue: "https://procurement.gov.kz/ru/registry/show_plan/89541760"
    });
    expect(oneToOne?.wroteScalarPlanFields).toBe(true);
    expect(oneToOne?.fields).toEqual({
      [LINKED_PLANS_FIELD]: ["100"],
      UF_CRM_PLAN_ID: "89541760",
      UF_CRM_PLAN_LINK: "https://procurement.gov.kz/ru/registry/show_plan/89541760"
    });

    const consolidated = buildSafeDealLinkUpdate([], ["100", "200"], {
      isLot: true,
      targetField: LINKED_PLANS_FIELD,
      planIdValue: "89541760",
      planLinkValue: "https://procurement.gov.kz/ru/registry/show_plan/89541760"
    });
    expect(consolidated?.wroteScalarPlanFields).toBe(false);
    expect(consolidated?.fields).toEqual({
      [LINKED_PLANS_FIELD]: ["100", "200"]
    });
  });

  it("does not overwrite existing scalar UF_CRM_PLAN_ID on a lot", () => {
    const update = buildSafeDealLinkUpdate(["100"], ["100"], {
      isLot: true,
      existingPlanId: "12345",
      existingPlanLink: "https://procurement.gov.kz/ru/registry/show_plan/12345",
      planIdValue: "99999",
      planLinkValue: "https://procurement.gov.kz/ru/registry/show_plan/99999"
    });
    expect(update).toBeNull();
  });
});

describe("timeline comment helpers", () => {
  it("builds comment with standard prefix and deduplicates by lot number", () => {
    const comment = buildPlanLotTimelineComment({
      lotNumber: "89541760-ЗЦП1",
      status: "Опубликован",
      endAt: "2026-12-22 18:00",
      lotDealId: "60511"
    });
    expect(comment.startsWith(PLAN_LOT_COMMENT_PREFIX)).toBe(true);
    expect(hasExistingLotComment([{ COMMENT: comment }], "89541760-ЗЦП1")).toBe(true);
    expect(hasExistingLotComment([{ COMMENT: comment }], "89541760-ЗЦП2")).toBe(false);
    expect(hasExistingLotComment(["Обычный комментарий про 89541760-ЗЦП1"], "89541760-ЗЦП1")).toBe(false);
  });
});

describe("attachPlanLotLinksForPult", () => {
  it("combines explicit UF links and Tier 1 prefix fallback into normalized lotIndex + maps", () => {
    const result = attachPlanLotLinksForPult(
      [
        {
          id: "501",
          dealUrl: "https://ft3.bitrix24.kz/crm/deal/details/501/",
          planNumber: "89541760",
          managerId: "11",
          managerName: "Иван Иванов",
          sum: 1_000_000,
          UF_CRM_S2L_LINKED_LOTS: ["D_9001"]
        },
        {
          id: "502",
          dealUrl: "https://ft3.bitrix24.kz/crm/deal/details/502/",
          planNumber: "59495",
          managerId: "12",
          managerName: "Алия Серикова",
          sum: 2_000_000
        }
      ],
      [
        {
          id: "9001",
          lotNumber: "89541760-ЗЦП1",
          lotUrl: "https://goszakup.gov.kz/ru/announce/index/1",
          status: "Опубликован",
          stageSemanticId: "P",
          endAt: "2026-12-18T18:00:00+05:00",
          inRadar: false
        },
        {
          id: "9002",
          lotNumber: "89541760-ЗЦП2",
          lotUrl: "https://procurement.gov.kz/ru/announce/index/2",
          status: "Опубликован",
          stageSemanticId: "P",
          endAt: "2026-12-25T18:00:00+05:00",
          inRadar: true
        },
        {
          id: "9003",
          lotNumber: "44097736-ОЛ-ОИ2",
          lotUrl: "https://procurement.gov.kz/ru/announce/index/3",
          status: "Опубликован",
          stageSemanticId: "P",
          endAt: "2026-12-24T18:00:00+05:00",
          inRadar: true,
          UF_CRM_S2L_LINKED_PLANS: ["501", "502"]
        }
      ],
      AS_OF_MS
    );

    expect(result.planLotRefsById.get("501")).toEqual([
      "89541760-ЗЦП2",
      "44097736-ОЛ-ОИ2",
      "89541760-ЗЦП1"
    ]);
    expect(result.lotIndex["89541760-ЗЦП1"]).toMatchObject({
      lotUrl: "https://procurement.gov.kz/ru/announce/index/1",
      isActive: false,
      isExpired: true,
      inRadar: false,
      isConsolidated: false
    });
    expect(result.lotIndex["89541760-ЗЦП2"]).toMatchObject({
      isActive: true,
      isExpired: false,
      inRadar: true
    });
    expect(result.lotLinkedPlansById.get("9003")?.map((p) => p.id)).toEqual(["502", "501"]);
    expect(result.stats).toEqual({
      explicitLinks: 3,
      prefixLinks: 1,
      linkedPlans: 2,
      linkedLots: 3
    });
  });
});
