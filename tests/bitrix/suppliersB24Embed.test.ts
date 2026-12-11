import { describe, expect, it } from "vitest";
import { handleB24SuppliersRequest } from "../../src/bitrix/suppliers/b24Embed.js";

const PORTAL_DOMAIN = "ft3.bitrix24.kz";
const SESSION_SECRET = "test-session-secret-only-for-unit-tests";
const WEBHOOK_URL = "https://ft3.bitrix24.kz/rest/1/testtok/";
const NOW = 1_800_000_000_000;

function makeAssets(files: Record<string, string>) {
  return {
    fetch: async (input: Request | string | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname in files) {
        const ct = url.pathname.endsWith(".json")
          ? "application/json; charset=utf-8"
          : "text/html; charset=utf-8";
        return new Response(files[url.pathname], { status: 200, headers: { "content-type": ct } });
      }
      return new Response("not found", { status: 404 });
    }
  };
}

const SAMPLE_HTML = `<!doctype html><html><head><title>Test</title></head><body><!--__B24_EMBED__--><main>OK</main></body></html>`;
const SAMPLE_JSON = JSON.stringify({ offers: [{ id: "a:1", name: "Ноутбук Demo", priceKzt: 250000 }] });

const baseAssets = () =>
  makeAssets({
    "/_data/suppliers.html": SAMPLE_HTML,
    "/_data/suppliers.json": SAMPLE_JSON
  });

function b24PostRequest(form: Record<string, string>, query = "") {
  const body = new URLSearchParams(form).toString();
  return new Request(`https://f3-b24-suppliers.pages.dev/${query}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body
  });
}

describe("handleB24SuppliersRequest: встроенная вкладка «Поставщики» внутри Bitrix24 (без email)", () => {
  it("закрывает прямой доступ из браузера (GET /, GET /suppliers.json, /_data/*) без сессии Bitrix24", async () => {
    const deps = {
      allowedDomain: PORTAL_DOMAIN,
      sessionSecret: SESSION_SECRET,
      webhookUrl: WEBHOOK_URL,
      assets: baseAssets(),
      now: () => NOW
    };

    const getRoot = await handleB24SuppliersRequest(new Request("https://f3-b24-suppliers.pages.dev/"), deps);
    expect(getRoot.status).toBe(403);
    expect(await getRoot.text()).toContain("Bitrix24");

    const getJson = await handleB24SuppliersRequest(new Request("https://f3-b24-suppliers.pages.dev/suppliers.json"), deps);
    expect(getJson.status).toBe(403);

    const directData = await handleB24SuppliersRequest(
      new Request("https://f3-b24-suppliers.pages.dev/_data/suppliers.json"),
      deps
    );
    expect(directData.status).toBe(404);
  });

  it("отклоняет чужой домен Bitrix24 и невалидный AUTH_ID", async () => {
    const fetchFn = (async () =>
      new Response(JSON.stringify({ error: "expired_token" }), { status: 401 })) as typeof fetch;

    const wrongDomain = await handleB24SuppliersRequest(
      b24PostRequest({ DOMAIN: "evil.bitrix24.kz", AUTH_ID: "abc", PLACEMENT_OPTIONS: '{"ID":"59412"}' }),
      { allowedDomain: PORTAL_DOMAIN, sessionSecret: SESSION_SECRET, assets: baseAssets(), fetchFn, now: () => NOW }
    );
    expect(wrongDomain.status).toBe(403);

    const badAuth = await handleB24SuppliersRequest(
      b24PostRequest({ DOMAIN: PORTAL_DOMAIN, AUTH_ID: "bad-token", PLACEMENT_OPTIONS: '{"ID":"59412"}' }),
      { allowedDomain: PORTAL_DOMAIN, sessionSecret: SESSION_SECRET, assets: baseAssets(), fetchFn, now: () => NOW }
    );
    expect(badAuth.status).toBe(403);
  });

  it("проверяет AUTH_ID через profile.json, подставляет dealId и выдаёт токен для /suppliers.json и /api/deal-add-products", async () => {
    const bitrixCalls: Array<{ url: string; body: unknown }> = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`https://${PORTAL_DOMAIN}/rest/profile.json`)) {
        return new Response(JSON.stringify({ result: { ID: "2405", NAME: "Максат", LAST_NAME: "Маликов" } }));
      }
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : null;
      bitrixCalls.push({ url, body: parsedBody });
      if (url.includes("crm.deal.productrows.get")) {
        return new Response(JSON.stringify({ result: [] }));
      }
      if (url.includes("crm.deal.productrows.set")) {
        return new Response(JSON.stringify({ result: true }));
      }
      return new Response("unexpected", { status: 404 });
    }) as typeof fetch;

    const deps = {
      allowedDomain: PORTAL_DOMAIN,
      sessionSecret: SESSION_SECRET,
      webhookUrl: WEBHOOK_URL,
      assets: baseAssets(),
      fetchFn,
      now: () => NOW
    };

    // 1. Bitrix24 открывает вкладку сделки POST-запросом с AUTH_ID и PLACEMENT_OPTIONS.
    const postRes = await handleB24SuppliersRequest(
      b24PostRequest(
        {
          AUTH_ID: "valid-b24-oauth-token",
          PLACEMENT: "CRM_DEAL_DETAIL_TAB",
          PLACEMENT_OPTIONS: JSON.stringify({ ID: "59412" })
        },
        `?DOMAIN=${PORTAL_DOMAIN}&PROTOCOL=1`
      ),
      deps
    );
    expect(postRes.status).toBe(200);
    expect(postRes.headers.get("content-security-policy")).toContain(`frame-ancestors https://${PORTAL_DOMAIN}`);
    const html = await postRes.text();
    expect(html).toContain('"dealId":59412');
    expect(html).toContain('"userName":"Максат Маликов"');

    const tokenMatch = html.match(/"token":"([^"]+)"/);
    expect(tokenMatch).not.toBeNull();
    const token = tokenMatch![1];

    // 2. С этим токеном открывается /suppliers.json.
    const jsonRes = await handleB24SuppliersRequest(
      new Request("https://f3-b24-suppliers.pages.dev/suppliers.json", {
        headers: { authorization: `Bearer ${token}` }
      }),
      deps
    );
    expect(jsonRes.status).toBe(200);
    expect(await jsonRes.text()).toBe(SAMPLE_JSON);

    // 3. И работает POST /api/deal-add-products с НДС 16%.
    const addRes = await handleB24SuppliersRequest(
      new Request("https://f3-b24-suppliers.pages.dev/api/deal-add-products", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ dealId: 59412, rows: [{ name: "Ноутбук Demo", price: 310000, quantity: 2 }] })
      }),
      deps
    );
    expect(addRes.status).toBe(200);
    expect(await addRes.json()).toEqual({ ok: true, dealId: 59412, addedCount: 1, totalRows: 1 });
    expect(bitrixCalls).toHaveLength(2);

    // 4. Просроченный или поддельный токен отклоняется.
    const expiredRes = await handleB24SuppliersRequest(
      new Request("https://f3-b24-suppliers.pages.dev/suppliers.json", {
        headers: { authorization: `Bearer ${token}` }
      }),
      { ...deps, now: () => NOW + 10 * 3600 * 1000 }
    );
    expect(expiredRes.status).toBe(403);

    const tamperedRes = await handleB24SuppliersRequest(
      new Request("https://f3-b24-suppliers.pages.dev/suppliers.json", {
        headers: { authorization: `Bearer ${token}x` }
      }),
      deps
    );
    expect(tamperedRes.status).toBe(403);
  });
});
