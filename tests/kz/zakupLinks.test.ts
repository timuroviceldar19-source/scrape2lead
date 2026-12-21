import { describe, expect, it } from "vitest";
import {
  normalizeZakupPortalUrl,
  zakupAnnouncementUrl,
  zakupLotSearchUrl,
  zakupOrganizationUrl,
  zakupPlanItemUrl,
  zakupPlanSearchUrl
} from "../../src/kz/zakupLinks.js";

describe("zakup.gov.kz URL builders", () => {
  it("builds valid SPA routes verified against zakup.gov.kz PublicApp", () => {
    expect(zakupPlanItemUrl(320159283)).toBe("https://zakup.gov.kz/plan-items/320159283");
    expect(zakupPlanSearchUrl("89125477")).toBe("https://zakup.gov.kz/home/plan-items?q=89125477&system_id__in=1");
    expect(zakupOrganizationUrl(554741)).toBe("https://zakup.gov.kz/registry/pipp/554741");
    expect(zakupAnnouncementUrl(41862539)).toBe("https://zakup.gov.kz/announcement/41862539");
    expect(zakupAnnouncementUrl(41862539, 62226382)).toBe("https://zakup.gov.kz/announcement/41862539#lot-62226382");
    expect(zakupLotSearchUrl("88362802-ЗЖ2")).toBe("https://zakup.gov.kz/home/lots?q=88362802-%D0%97%D0%962&system_id__in=1");
  });
});

describe("normalizeZakupPortalUrl", () => {
  it("rewrites nonexistent /ru/plans/view/:id to plan search when planNumber is known", () => {
    expect(
      normalizeZakupPortalUrl("https://zakup.gov.kz/ru/plans/view/320159285", { planNumber: "89414433" })
    ).toBe("https://zakup.gov.kz/home/plan-items?q=89414433&system_id__in=1");
  });

  it("rewrites nonexistent /ru/plans/view/:id to /plan-items/:id when planNumber is absent", () => {
    expect(normalizeZakupPortalUrl("https://zakup.gov.kz/ru/plans/view/320159283")).toBe(
      "https://zakup.gov.kz/plan-items/320159283"
    );
  });

  it("rewrites nonexistent organization URLs to /registry/pipp/:id", () => {
    expect(normalizeZakupPortalUrl("https://zakup.gov.kz/ru/organizations/view/554741")).toBe(
      "https://zakup.gov.kz/registry/pipp/554741"
    );
    expect(normalizeZakupPortalUrl("https://zakup.gov.kz/organizations/7094")).toBe(
      "https://zakup.gov.kz/registry/pipp/7094"
    );
  });

  it("rewrites plural /announcements/:id and /lots/:id to valid routes", () => {
    expect(normalizeZakupPortalUrl("https://zakup.gov.kz/announcements/41862539")).toBe(
      "https://zakup.gov.kz/announcement/41862539"
    );
    expect(
      normalizeZakupPortalUrl("https://zakup.gov.kz/lots/62226382", { lotNumber: "88362802-ЗЖ2" })
    ).toBe("https://zakup.gov.kz/home/lots?q=88362802-%D0%97%D0%962&system_id__in=1");
  });

  it("rewrites legacy goszakup filter plan URL to zakup plan search", () => {
    expect(
      normalizeZakupPortalUrl("https://goszakup.gov.kz/ru/registry/plan?filter%5Bplan_number%5D=88996133")
    ).toBe("https://zakup.gov.kz/home/plan-items?q=88996133&system_id__in=1");
  });

  it("preserves valid zakup.gov.kz URLs and delegates legacy show_plan URLs to toCurrentPortalUrl", () => {
    expect(normalizeZakupPortalUrl("https://zakup.gov.kz/plan-items/320159283")).toBe(
      "https://zakup.gov.kz/plan-items/320159283"
    );
    expect(normalizeZakupPortalUrl("https://zakup.gov.kz/home/plan-items?q=89125477&system_id__in=1")).toBe(
      "https://zakup.gov.kz/home/plan-items?q=89125477&system_id__in=1"
    );
    expect(normalizeZakupPortalUrl("https://goszakup.gov.kz/ru/registry/show_plan/84671831/4573761")).toBe(
      "https://procurement.gov.kz/ru/registry/show_plan/84671831/4573761"
    );
    expect(normalizeZakupPortalUrl("javascript:alert(1)")).toBe("javascript:alert(1)");
  });
});
