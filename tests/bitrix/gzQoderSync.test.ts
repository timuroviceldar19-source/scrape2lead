import { describe, expect, it } from "vitest";
import {
  advanceQueue,
  buildLotDealFields,
  buildLotYears,
  buildPlanDealFields,
  buildPlanWindows,
  buildRevisionCandidates,
  checkWorkOrService,
  classifyLotArchiveAction,
  extractDealPlanYear,
  findLotDuplicate,
  findPlanDuplicate,
  formatMonthWithYear,
  formatRussianSyncSummary,
  getAlmatyNow,
  isAlmatyDateTimeExpired,
  matchesTruPrefixes,
  nextLotQueueAssignee,
  parseAlmatyDateTime,
  type ExistingLotDeal,
  type ExistingPlanDeal,
  type LotCandidate,
  type PlanCandidate
} from "../../src/bitrix/gzQoderSync.js";

describe("Almaty time & horizon windows", () => {
  it("computes Almaty UTC+5 time independent of process TZ", () => {
    const now = new Date("2026-12-25T09:10:00Z");
    const almaty = getAlmatyNow(now);
    expect(almaty.year).toBe(2026);
    expect(almaty.month).toBe(12);
    expect(almaty.day).toBe(25);
    expect(almaty.isoDate).toBe("2026-12-25");
    expect(almaty.isoDateTime).toBe("2026-12-25 14:10:00");
    expect(almaty.label).toContain("UTC+5");
  });

  it("builds plan windows covering current year (month-1..12) AND full next year (1..12)", () => {
    const almaty = getAlmatyNow(new Date("2026-12-25T09:10:00Z"));
    expect(buildPlanWindows(almaty)).toEqual([
      { year: 2026, months: [11, 12] },
      { year: 2027, months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }
    ]);
    expect(buildLotYears(almaty)).toEqual([2026, 2027]);
  });

  it("clamps month-1 to 1 in January", () => {
    const almaty = getAlmatyNow(new Date("2027-01-10T05:00:00Z"));
    expect(buildPlanWindows(almaty)[0]).toEqual({
      year: 2027,
      months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
    });
  });

  it("parses TZ-aware dates to UTC+5 and TZ-naive dates as Almaty local time", () => {
    expect(parseAlmatyDateTime("2026-12-28T06:00:00+00:00")).toBe("2026-12-28 11:00:00");
    expect(parseAlmatyDateTime("2026-12-28T04:00:00Z")).toBe("2026-12-28 09:00:00");
    expect(parseAlmatyDateTime("2026-12-25 14:00:00")).toBe("2026-12-25 14:00:00");
    expect(parseAlmatyDateTime("2026-12-25 14:00")).toBe("2026-12-25 14:00:00");
    expect(parseAlmatyDateTime(null)).toBeNull();

    const now = getAlmatyNow(new Date("2026-12-25T09:10:00Z")); // 14:10 Almaty
    expect(isAlmatyDateTimeExpired("2026-12-25 14:00:00", now)).toBe(true);
    expect(isAlmatyDateTimeExpired("2026-12-25 14:20:00", now)).toBe(false);
    expect(isAlmatyDateTimeExpired("2026-12-25T09:05:00Z", now)).toBe(true);
    expect(isAlmatyDateTimeExpired("2026-12-25T09:15:00Z", now)).toBe(false);
  });

  it("always formats planned month with a 4-digit year", () => {
    expect(formatMonthWithYear("Декабрь", 2026)).toBe("Декабрь 2026");
    expect(formatMonthWithYear("Апрель", 2027)).toBe("Апрель 2027");
    expect(formatMonthWithYear("Апрель 2027", 2027)).toBe("Апрель 2027");
    expect(formatMonthWithYear("Декабрь", 2027)).toBe("Декабрь 2027");
  });
});

describe("smart work/service filter (purchase_subject_id)", () => {
  it("drops pure works (2) and services (3) even when name mentions goods", () => {
    expect(checkWorkOrService({ purchaseSubjectId: [2], truCode: "262030.100.000021", name: "Панель интерактивная" }).drop).toBe(true);
    expect(checkWorkOrService({ purchaseSubjectId: 3, truCode: "262011.100.000002", name: "Ноутбук" }).drop).toBe(true);
    expect(checkWorkOrService({ purchaseSubjectId: [2, 3], name: "Компьютер" }).drop).toBe(true);
  });

  it("keeps goods (1) with our TRU prefixes even if description mentions 'с монтажом / с установкой'", () => {
    expect(
      checkWorkOrService({
        purchaseSubjectId: [1],
        truCode: "262030.100.000021",
        name: "Панель интерактивная с монтажом и установкой"
      }).drop
    ).toBe(false);
    expect(
      checkWorkOrService({
        purchaseSubjectId: 1,
        truCode: "262011.100.000002",
        name: "Ноутбук с установкой ПО"
      }).drop
    ).toBe(false);
  });

  it("still drops goods row if the name itself starts with 'Услуги' or 'Работы'", () => {
    expect(
      checkWorkOrService({
        purchaseSubjectId: [1],
        truCode: "262011.100.000002",
        name: "Услуги по настройке ноутбуков"
      }).drop
    ).toBe(true);
    expect(
      checkWorkOrService({
        purchaseSubjectId: 1,
        truCode: "262030.100.000021",
        name: "Работы по монтажу панели"
      }).drop
    ).toBe(true);
  });

  it("falls back to phrase matching when purchase_subject_id is absent or TRU is outside our prefixes", () => {
    expect(checkWorkOrService({ purchaseSubjectId: null, truCode: "999999.000.000001", name: "Ремонт компьютера" }).drop).toBe(true);
    expect(checkWorkOrService({ purchaseSubjectId: [1], truCode: "262099.000.000001", name: "Аренда оборудования" }).drop).toBe(true);
    expect(checkWorkOrService({ purchaseSubjectId: null, truCode: "262011.100.000002", name: "Ноутбук" }).drop).toBe(false);
  });

  it("enforces includeTruCodePrefixes when configured (e.g. PK plans 262011./262013.)", () => {
    expect(matchesTruPrefixes("262011.100.000002", ["262011.", "262013."])).toBe(true);
    expect(matchesTruPrefixes("262013.000.000011", ["262011.", "262013."])).toBe(true);
    expect(matchesTruPrefixes("262017.100.000001", ["262011.", "262013."])).toBe(false);
    expect(matchesTruPrefixes("262040.000.000001", ["262011.", "262013."])).toBe(false);
    expect(matchesTruPrefixes(null, ["262011.", "262013."])).toBe(false);
    expect(matchesTruPrefixes("262030.100.000021", [])).toBe(true);
  });
});

describe("year-aware plan deduplication", () => {
  const lost2026Deal: ExistingPlanDeal = {
    ID: "56139",
    CATEGORY_ID: "41",
    STAGE_ID: "C41:LOSE",
    CLOSED: "Y",
    ORIGINATOR_ID: "scrape2lead-gz-plans",
    ORIGIN_ID: "gz-plan:88457424",
    OPPORTUNITY: "8000000.00",
    DATE_CREATE: "2026-11-03T10:44:23+03:00",
    UF_CRM_MONTH: "Ноябрь",
    UF_CRM_PLAN_ID: "82502192",
    UF_CRM_6A436D5A3614C: "88457424",
    UF_CRM_6627AEBD7C2D2: "150940008463",
    UF_CRM_6A436D5A19612: "262030.100.000021"
  };

  it("extracts plan year from month fields first, then DATE_CREATE", () => {
    expect(extractDealPlanYear(lost2026Deal)).toBe(2026);
    expect(extractDealPlanYear({ ID: "1", UF_CRM_MONTH: "Апрель 2027", DATE_CREATE: "2026-12-25T10:00:00Z" })).toBe(2027);
  });

  it("NEVER lets a closed 2026 deal (like 56139) block a 2027 plan (like 89945949) with the same BIN and amount", () => {
    const match = findPlanDuplicate(
      { externalId: "89945949", zakupId: 321031856, customerBin: "150940008463", amount: 8_000_000, year: 2027 },
      [lost2026Deal]
    );
    expect(match).toBeNull();
    expect(buildRevisionCandidates({ customerBin: "150940008463", truCode: "262030.100.000021", year: 2027 }, [lost2026Deal])).toEqual([]);
  });

  it("still flags BIN + amount (±1 ₸) duplicate within the SAME year", () => {
    const match = findPlanDuplicate(
      { externalId: "89999999", zakupId: 999999, customerBin: "150940008463", amount: 8_000_000.5, year: 2026 },
      [lost2026Deal]
    );
    expect(match).toMatchObject({ kind: "duplicate", deal: { ID: "56139" }, reason: "BIN+amount(2026)" });
  });

  it("matches exact ORIGIN_ID, UF_CRM_PLAN_ID, UF_CRM_6A436D5A3614C, and UF_CRM_PLAN_LINK", () => {
    expect(
      findPlanDuplicate({ externalId: "88457424", zakupId: 1, customerBin: null, amount: 100, year: 2027 }, [lost2026Deal])
    ).toMatchObject({ kind: "existing", reason: "ORIGIN_ID" });
    expect(
      findPlanDuplicate({ externalId: "82502192", zakupId: 1, customerBin: null, amount: 100, year: 2027 }, [lost2026Deal])
    ).toMatchObject({ kind: "existing", reason: "UF_CRM_PLAN_ID" });

    const withLink: ExistingPlanDeal = { ID: "99", UF_CRM_PLAN_LINK: "https://zakup.gov.kz/plan-items/321031856" };
    expect(
      findPlanDuplicate({ externalId: "89945949", zakupId: 321031856, customerBin: null, amount: 100, year: 2027 }, [withLink])
    ).toMatchObject({ kind: "existing", reason: "UF_CRM_PLAN_LINK" });
  });
});

describe("lot deduplication & 50/50 queue rotation", () => {
  it("rotates strictly between 559 and 2417 based on latest cat=43 deal", () => {
    const deals: ExistingLotDeal[] = [
      { ID: "61100", ASSIGNED_BY_ID: "559" },
      { ID: "61123", ASSIGNED_BY_ID: "2417" },
      { ID: "61124", ASSIGNED_BY_ID: "147" } // ignored (not in queue)
    ];
    expect(nextLotQueueAssignee(deals)).toBe(559);
    expect(advanceQueue(559)).toBe(2417);
    expect(advanceQueue(2417)).toBe(559);
    expect(nextLotQueueAssignee([])).toBe(559);
  });

  it("deduplicates lots by ORIGIN_ID or normalized TITLE", () => {
    const existing: ExistingLotDeal[] = [
      {
        ID: "61123",
        ORIGIN_ID: "gz-lot:88509317-ЗЦП1",
        TITLE: '[GZ лот 88509317-ЗЦП1 | 18122015-1] РГКП "ДРС" — Компьютер'
      }
    ];
    expect(findLotDuplicate({ lotNumber: "88509317-ЗЦП1", announceNumber: "x", customerName: "y", lotName: "z" }, existing)?.ID).toBe("61123");
    expect(findLotDuplicate({ lotNumber: "OTHER", announceNumber: "18122015-1", customerName: "РГКП \"ДРС\"", lotName: "Компьютер" }, existing)).toBeNull();
    expect(findLotDuplicate({ lotNumber: "88509317-ЗЦП1", announceNumber: "18122015-1", customerName: "РГКП \"ДРС\"", lotName: "Компьютер" }, existing)?.ID).toBe("61123");
  });
});

describe("strict C43:NEW archiving rules", () => {
  it("NEVER archives deals in EXECUTING, FINAL_INVOICE, UC_6E4E9Z, UC_K8HQF6 or already closed", () => {
    for (const stageId of ["C43:EXECUTING", "C43:FINAL_INVOICE", "C43:UC_6E4E9Z", "C43:UC_K8HQF6"]) {
      const action = classifyLotArchiveAction(
        { ID: "100", STAGE_ID: stageId, CLOSED: "N", CLOSEDATE: "2026-06-01" },
        "2026-12-25",
        "Закупка не состоялась"
      );
      expect(action).toBeNull();
    }
    expect(
      classifyLotArchiveAction(
        { ID: "101", STAGE_ID: "C43:NEW", CLOSED: "Y", CLOSEDATE: "2026-06-01" },
        "2026-12-25",
        "Отменен"
      )
    ).toBeNull();
  });

  it("maps expired and terminal C43:NEW deals to live DEAL_STAGE_43 stages", () => {
    const cancelled = classifyLotArchiveAction(
      { ID: "1", STAGE_ID: "C43:NEW", CLOSED: "N", ORIGIN_ID: "gz-lot:1-ОК1", CLOSEDATE: "2026-12-30" },
      "2026-12-25",
      "Отменен"
    );
    expect(cancelled?.targetStageId).toBe("C43:UC_305ZC0");

    const failed = classifyLotArchiveAction(
      { ID: "2", STAGE_ID: "C43:NEW", CLOSED: "N", ORIGIN_ID: "gz-lot:2-ОК1", CLOSEDATE: "2026-12-30" },
      "2026-12-25",
      "Закупка не состоялась"
    );
    expect(failed?.targetStageId).toBe("C43:UC_8KK2ZM");

    const completed = classifyLotArchiveAction(
      { ID: "3", STAGE_ID: "C43:NEW", CLOSED: "N", ORIGIN_ID: "gz-lot:3-ОК1", CLOSEDATE: "2026-12-20" },
      "2026-12-25",
      "Закупка состоялась"
    );
    expect(completed?.targetStageId).toBe("C43:UC_ARCHIVE");

    const expired = classifyLotArchiveAction(
      { ID: "4", STAGE_ID: "C43:NEW", CLOSED: "N", ORIGIN_ID: "gz-lot:4-ОК1", CLOSEDATE: "2026-07-01" },
      "2026-12-25",
      "Опубликован (прием заявок)"
    );
    expect(expired?.targetStageId).toBe("C43:UC_ARCHIVE");

    const active = classifyLotArchiveAction(
      { ID: "5", STAGE_ID: "C43:NEW", CLOSED: "N", ORIGIN_ID: "gz-lot:5-ОК1", CLOSEDATE: "2026-12-28" },
      "2026-12-25",
      "Опубликован (прием ценовых предложений)"
    );
    expect(active).toBeNull();
  });
});

describe("Bitrix payload builders & Russian summary", () => {
  it("populates all required lot fields including tags, direction, interest, tender URLs, and Almaty window", () => {
    const lot: LotCandidate = {
      zakupId: 62248744,
      lotNumber: "89221938-ОК1",
      announceId: 41876379,
      announceNumber: "18119187-1",
      announceName: "Закуп ноутбуков",
      lotName: "Ноутбук",
      truCode: "262011.100.000002",
      query: "262011.100.000002",
      customerName: 'ТОО "Қарағанды Су"',
      customerId: 2323,
      customerBin: "040640005089",
      quantity: 1,
      amount: 5600981.25,
      method: "Открытый конкурс",
      status: "Опубликован",
      startAlmaty: "2026-12-28 11:00:00",
      endAlmaty: "2027-01-06 11:00:00",
      announceUrl: "https://zakup.gov.kz/announcement/41876379",
      lotUrl: "https://zakup.gov.kz/announcement/41876379#lot-62248744",
      customerUrl: "https://zakup.gov.kz/registry/pipp/2323",
      purchaseSubjectId: [1],
      planYearIds: [13]
    };
    const fields = buildLotDealFields(lot, null, { companyId: "10", contactId: "20" }, 559);
    expect(fields).toMatchObject({
      CATEGORY_ID: 43,
      STAGE_ID: "C43:NEW",
      ASSIGNED_BY_ID: 559,
      COMPANY_ID: "10",
      CONTACT_ID: "20",
      ORIGINATOR_ID: "scrape2lead-gz-lots",
      ORIGIN_ID: "gz-lot:89221938-ОК1",
      UF_CRM_1780635868018: "18119187-1",
      UF_CRM_1721625409804: "18119187-1",
      UF_CRM_1780635978250: "https://zakup.gov.kz/announcement/41876379",
      UF_CRM_1780987134: [1899, 2179, 1653, 29, 1981, 2255, 67],
      UF_CRM_1705406174976: 57,
      UF_CRM_S2L_CUSTOMER_INTEREST: 765,
      BEGINDATE: "2026-12-28",
      CLOSEDATE: "2027-01-06"
    });
    expect(String(fields.COMMENTS)).toContain("Приём заявок: 2026-12-28 11:00 — 2027-01-06 11:00 (время Алматы)");
  });

  it("populates plan deal fields with 4-digit month year and valid zakup link", () => {
    const plan: PlanCandidate = {
      sourceConfig: "main",
      zakupId: 321031856,
      externalId: "89945949",
      year: 2027,
      monthId: 4,
      plannedMonth: "Апрель 2027",
      status: "На проверке камерального контроля",
      quantity: 5,
      unitPrice: 1_600_000,
      amount: 8_000_000,
      unit: "Штука",
      purchaseMethod: "Запрос ценовых предложений",
      keyword: "Панель интерактивная",
      truCode: "262030.100.000021",
      itemName: "Панель интерактивная",
      shortSpec: null,
      extraDescription: null,
      deliveryPlace: null,
      organizationId: 10924,
      customerName: "КГУ Школа",
      customerBin: "150940008463",
      planUrl: "https://zakup.gov.kz/plan-items/321031856",
      customerUrl: "https://zakup.gov.kz/registry/pipp/10924",
      purchaseSubjectId: 1
    };
    const fields = buildPlanDealFields(plan, null, { categoryId: 41, stageId: "C41:NEW", ruleName: "panels-21-43" }, { companyId: "1", contactId: null }, 2301);
    expect(fields.CATEGORY_ID).toBe(41);
    expect(fields.STAGE_ID).toBe("C41:NEW");
    expect(fields.UF_CRM_MONTH).toBe("Апрель 2027");
    expect(fields.UF_CRM_1715597726664).toBe("Апрель 2027");
    expect(fields.UF_CRM_1782386433277_IU_XLS).toBe("Апрель 2027");
    expect(fields.UF_CRM_PLAN_LINK).toBe("https://zakup.gov.kz/plan-items/321031856");
  });

  it("formats a concise Russian summary with failedQueries count", () => {
    const summary = formatRussianSyncSummary({
      mode: "dry-run",
      checkedAtAlmaty: "2026-12-25 14:10:00 (Алматы, UTC+5)",
      planWindows: [{ year: 2026, months: [11, 12] }, { year: 2027, months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }],
      lotYears: [2026, 2027],
      plans: {
        fetchedRaw: 100, droppedWorkService: 5, droppedQuantityRule: 2, droppedStatusOws: 1,
        droppedSuperseded: 3, skippedExisting: 80, skippedDuplicate: 1, skippedRevision: 0,
        skippedInvalid: 0, candidates: [], created: [], duplicates: []
      },
      lots: {
        fetchedRaw: 50, droppedExpired: 2, droppedWorkService: 1, droppedQuantityRule: 4,
        skippedExisting: 40, nextAssigneeStart: 559, candidates: [], created: []
      },
      archive: { scannedNewDeals: 30, candidates: [], archived: [] },
      failedQueries: [{ scope: "plans", key: "k", reason: "timeout" }]
    });
    expect(summary).toContain("отсеяно(работы/услуги)=5");
    expect(summary).toContain("2027[1..12]");
    expect(summary).toContain("failedQueries");
  });
});
