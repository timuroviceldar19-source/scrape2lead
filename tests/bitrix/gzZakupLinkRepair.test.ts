import { describe, expect, it } from "vitest";
import {
  buildPlanLinkUpdateFields,
  resolveLiveZakupPlanUrl,
  rewriteBrokenLotCommentUrls,
  rewriteBrokenZakupOrgUrl
} from "../../src/bitrix/gzZakupLinkRepair.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function mockZakupFetch(handlers: {
  details?: Record<string, { status: number; body?: unknown }>;
  searches?: Record<string, { status: number; results: unknown[] }>;
}): typeof fetch {
  return (async (input: string | URL) => {
    const url = new URL(String(input));
    const detailMatch = /\/public\/plan-items\/(\d+)\/$/.exec(url.pathname);
    if (detailMatch) {
      const hit = handlers.details?.[detailMatch[1]];
      if (!hit) return json({ detail: "Страница не найдена." }, 404);
      return json(hit.body ?? { id: Number(detailMatch[1]) }, hit.status);
    }
    if (url.pathname.endsWith("/public/plan-items/")) {
      const q = url.searchParams.get("q") ?? "";
      const hit = handlers.searches?.[q];
      if (!hit) return json({ count: 0, results: [] }, 200);
      return json({ count: hit.results.length, results: hit.results }, hit.status);
    }
    throw new Error(`Unexpected URL: ${url.href}`);
  }) as typeof fetch;
}

describe("resolveLiveZakupPlanUrl", () => {
  it("leaves a live 200 /plan-items/:id unchanged", async () => {
    const fetchFn = mockZakupFetch({ details: { "320159283": { status: 200 } } });
    const res = await resolveLiveZakupPlanUrl("89414433", {
      currentUrl: "https://zakup.gov.kz/plan-items/320159283",
      fetchFn
    });
    expect(res.status).toBe("already_ok");
    expect(res.newUrl).toBeNull();
  });

  it("repairs broken /ru/plans/view/:staleId to live exact /plan-items/:liveId", async () => {
    const fetchFn = mockZakupFetch({
      details: {
        "320159285": { status: 404 },
        "320159283": { status: 200, body: { id: 320159283, external_id: 89414433 } }
      },
      searches: {
        "89414433": {
          status: 200,
          results: [
            { id: 320159285, external_id: "89414433" },
            { id: 320159283, external_id: "89414433" }
          ]
        }
      }
    });
    const res = await resolveLiveZakupPlanUrl("89414433", {
      currentUrl: "https://zakup.gov.kz/ru/plans/view/320159285",
      fetchFn
    });
    expect(res.status).toBe("repaired_exact");
    expect(res.newUrl).toBe("https://zakup.gov.kz/plan-items/320159283");
  });

  it("repairs 404 /plan-items/:id to live newer revision only when BIN matches", async () => {
    const fetchFn = mockZakupFetch({
      details: {
        "318974587": { status: 404 },
        "319569995": {
          status: 200,
          body: { id: 319569995, external_id: 89003636, organization: { iin_bin: "123456789012" } }
        }
      },
      searches: {
        "88722790": {
          status: 200,
          results: [{ id: 319569995, external_id: "89003636" }]
        }
      }
    });

    const matched = await resolveLiveZakupPlanUrl("88722790", {
      currentUrl: "https://zakup.gov.kz/plan-items/318974587",
      customerBin: "123456789012",
      fetchFn
    });
    expect(matched.status).toBe("repaired_revision");
    expect(matched.newUrl).toBe("https://zakup.gov.kz/plan-items/319569995");

    const mismatched = await resolveLiveZakupPlanUrl("88722790", {
      currentUrl: "https://zakup.gov.kz/plan-items/318974587",
      customerBin: "999999999999",
      fetchFn
    });
    expect(mismatched.status).toBe("repaired_search_fallback");
    expect(mismatched.newUrl).toBe("https://zakup.gov.kz/home/plan-items?q=88722790&system_id__in=1");
  });

  it("falls back to /home/plan-items?q=:planNumber when detail returns 404 and no live row exists", async () => {
    const fetchFn = mockZakupFetch({
      details: { "319748441": { status: 404 } },
      searches: {
        "89125477": {
          status: 200,
          results: [{ id: 319748441, external_id: "89125477" }]
        }
      }
    });
    const res = await resolveLiveZakupPlanUrl("89125477", {
      currentUrl: "https://zakup.gov.kz/plan-items/319748441",
      fetchFn
    });
    expect(res.status).toBe("repaired_search_fallback");
    expect(res.newUrl).toBe("https://zakup.gov.kz/home/plan-items?q=89125477&system_id__in=1");
  });

  it("repairs legacy goszakup.gov.kz/ru/registry/show_plan/:id to live zakup /plan-items/:id", async () => {
    const fetchFn = mockZakupFetch({
      details: {
        "321234567": { status: 200, body: { id: 321234567, external_id: 90466494 } }
      },
      searches: {
        "90466494": {
          status: 200,
          results: [{ id: 321234567, external_id: "90466494" }]
        }
      }
    });
    const res = await resolveLiveZakupPlanUrl("90466494", {
      currentUrl: "https://goszakup.gov.kz/ru/registry/show_plan/90466494",
      fetchFn
    });
    expect(res.status).toBe("repaired_exact");
    expect(res.newUrl).toBe("https://zakup.gov.kz/plan-items/321234567");
  });

  it("skips updates on transient 502 error instead of overwriting a valid link", async () => {
    const fetchFn = mockZakupFetch({ details: { "320159283": { status: 502 } } });
    const res = await resolveLiveZakupPlanUrl("89414433", {
      currentUrl: "https://zakup.gov.kz/plan-items/320159283",
      fetchFn
    });
    expect(res.status).toBe("skipped");
    expect(res.newUrl).toBeNull();
  });
});

describe("organization and lot comment link repairs", () => {
  it("rewrites /ru/organizations/view/:id and /organizations/:id to /registry/pipp/:id", () => {
    expect(rewriteBrokenZakupOrgUrl("https://zakup.gov.kz/ru/organizations/view/554741")).toBe(
      "https://zakup.gov.kz/registry/pipp/554741"
    );
    expect(rewriteBrokenZakupOrgUrl("https://zakup.gov.kz/organizations/7094")).toBe(
      "https://zakup.gov.kz/registry/pipp/7094"
    );
    expect(rewriteBrokenZakupOrgUrl("https://zakup.gov.kz/registry/pipp/554741")).toBeNull();
  });

  it("rewrites broken zakup links inside Bitrix BB-code lot comments without corrupting tags", () => {
    const input =
      "Объявление: [url=https://zakup.gov.kz/announcements/41862539]https://zakup.gov.kz/announcements/41862539[/url]\n" +
      "Заказчик: [url=https://zakup.gov.kz/organizations/7094]https://zakup.gov.kz/organizations/7094[/url]";
    const res = rewriteBrokenLotCommentUrls(input);
    expect(res.replacements).toBe(4);
    expect(res.updated).toBe(
      "Объявление: [url=https://zakup.gov.kz/announcement/41862539]https://zakup.gov.kz/announcement/41862539[/url]\n" +
      "Заказчик: [url=https://zakup.gov.kz/registry/pipp/7094]https://zakup.gov.kz/registry/pipp/7094[/url]"
    );
  });

  it("builds minimal Bitrix update fields for broken plan and org fields", () => {
    const fields = buildPlanLinkUpdateFields(
      {
        UF_CRM_PLAN_LINK: "https://zakup.gov.kz/ru/plans/view/320159285",
        UF_CRM_1782386571874_IU_XLS: "https://zakup.gov.kz/ru/plans/view/320159285",
        UF_CRM_1782386080157_IU_XLS: "",
        UF_CRM_1782274598760: "https://zakup.gov.kz/ru/organizations/view/554741",
        UF_CRM_6A436D5A5700E: "https://zakup.gov.kz/ru/organizations/view/554741"
      },
      "https://zakup.gov.kz/plan-items/320159283"
    );
    expect(fields).toEqual({
      UF_CRM_PLAN_LINK: "https://zakup.gov.kz/plan-items/320159283",
      UF_CRM_1782386571874_IU_XLS: "https://zakup.gov.kz/plan-items/320159283",
      UF_CRM_1782274598760: "https://zakup.gov.kz/registry/pipp/554741",
      UF_CRM_6A436D5A5700E: "https://zakup.gov.kz/registry/pipp/554741"
    });
  });
});
