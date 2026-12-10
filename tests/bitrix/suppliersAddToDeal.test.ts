import { describe, expect, it } from "vitest";
import { handleAddProductsToDeal } from "../../src/bitrix/suppliers/addToDeal.js";
import { parseGateConfig } from "../../src/bitrix/salesPult/gate/config.js";
import { clearJwksCache } from "../../src/bitrix/salesPult/gate/accessJwt.js";

const TEAM = "example-team";
const AUD = "b".repeat(64);
const ISS = `https://${TEAM}.cloudflareaccess.com`;
const NOW = 1_800_000_000_000;

const b64url = (data: Uint8Array | string) =>
  Buffer.from(typeof data === "string" ? new TextEncoder().encode(data) : data).toString("base64url");

async function signedToken(email: string) {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const head = b64url(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
  const body = b64url(JSON.stringify({
    iss: ISS,
    aud: [AUD],
    email,
    iat: NOW / 1000 - 60,
    nbf: NOW / 1000 - 60,
    exp: NOW / 1000 + 3600
  }));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${head}.${body}`)));
  return { token: `${head}.${body}.${b64url(sig)}`, jwk };
}

describe("handleAddProductsToDeal: добавление товаров поставщика в сделку Bitrix24", () => {
  const gateConfig = parseGateConfig(JSON.stringify({
    team: TEAM,
    aud: AUD,
    users: {
      "manager@example.test": "manager:725",
      "boss@example.test": "all",
      "tv@example.test": "tv"
    }
  }));

  it("отклоняет не-POST, неавторизованных и роль ТВ", async () => {
    const getRes = await handleAddProductsToDeal(
      new Request("https://pult.example.test/api/deal-add-products", { method: "GET" }),
      { gateConfig, webhookUrl: "https://bitrix.example.test/rest/1/tok/" }
    );
    expect(getRes.status).toBe(405);

    const anonRes = await handleAddProductsToDeal(
      new Request("https://pult.example.test/api/deal-add-products", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dealId: 59000, rows: [{ name: "Ноутбук A15", price: 320000, quantity: 2 }] })
      }),
      { gateConfig, webhookUrl: "https://bitrix.example.test/rest/1/tok/" }
    );
    expect(anonRes.status).toBe(403);

    clearJwksCache();
    const tv = await signedToken("tv@example.test");
    const tvRes = await handleAddProductsToDeal(
      new Request("https://pult.example.test/api/deal-add-products", {
        method: "POST",
        headers: { "content-type": "application/json", "Cf-Access-Jwt-Assertion": tv.token },
        body: JSON.stringify({ dealId: 59000, rows: [{ name: "Ноутбук A15", price: 320000, quantity: 2 }] })
      }),
      {
        gateConfig,
        webhookUrl: "https://bitrix.example.test/rest/1/tok/",
        now: () => NOW,
        fetchFn: (async () => new Response(JSON.stringify({ keys: [tv.jwk] }))) as typeof fetch
      }
    );
    expect(tvRes.status).toBe(403);
  });

  it("сохраняет существующие товары сделки и дописывает новые с НДС 16% и PRODUCT_ID=0", async () => {
    clearJwksCache();
    const mgr = await signedToken("manager@example.test");
    const bitrixCalls: Array<{ url: string; body: unknown }> = [];

    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/cdn-cgi/access/certs")) {
        return new Response(JSON.stringify({ keys: [mgr.jwk] }));
      }
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : null;
      bitrixCalls.push({ url, body: parsedBody });
      if (url.includes("crm.deal.productrows.get")) {
        return new Response(JSON.stringify({
          result: [
            {
              ID: "10",
              OWNER_ID: "59000",
              OWNER_TYPE: "D",
              PRODUCT_ID: 445,
              PRODUCT_NAME: "Складская позиция F3",
              PRICE: 500000,
              QUANTITY: 1,
              TAX_RATE: 16,
              TAX_INCLUDED: "Y",
              MEASURE_NAME: "шт",
              STORE_ID: 3
            }
          ]
        }));
      }
      if (url.includes("crm.deal.productrows.set")) {
        return new Response(JSON.stringify({ result: true }));
      }
      return new Response("unexpected", { status: 404 });
    }) as typeof fetch;

    const res = await handleAddProductsToDeal(
      new Request("https://pult.example.test/api/deal-add-products", {
        method: "POST",
        headers: { "content-type": "application/json", "Cf-Access-Jwt-Assertion": mgr.token },
        body: JSON.stringify({
          dealId: 59000,
          rows: [
            { name: "Ноутбук DemoBook 15.6 i5/16/512", price: 345000, quantity: 3, sku: "NB-001", supplier: "Al-Style" }
          ]
        })
      }),
      {
        gateConfig,
        webhookUrl: "https://bitrix.example.test/rest/1/tok/",
        now: () => NOW,
        fetchFn
      }
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; dealId: number; addedCount: number; totalRows: number };
    expect(json).toEqual({ ok: true, dealId: 59000, addedCount: 1, totalRows: 2 });

    expect(bitrixCalls).toHaveLength(2);
    const setPayload = bitrixCalls[1].body as { id: number; rows: Array<Record<string, unknown>> };
    expect(setPayload.id).toBe(59000);
    expect(setPayload.rows).toHaveLength(2);
    expect(setPayload.rows[0]).toMatchObject({
      PRODUCT_ID: 445,
      PRODUCT_NAME: "Складская позиция F3",
      PRICE: 500000,
      QUANTITY: 1,
      STORE_ID: 3
    });
    expect(setPayload.rows[0]).not.toHaveProperty("ID");
    expect(setPayload.rows[1]).toEqual({
      PRODUCT_ID: 0,
      PRODUCT_NAME: "Ноутбук DemoBook 15.6 i5/16/512",
      PRICE: 345000,
      QUANTITY: 3,
      TAX_RATE: 16,
      TAX_INCLUDED: "Y",
      MEASURE_NAME: "шт"
    });
    // Ни закупочная цена, ни название поставщика не утекают в название товара для клиента.
    expect(String(setPayload.rows[1].PRODUCT_NAME)).not.toContain("Al-Style");
  });

  it("отклоняет невалидную цену, пустой список или неверный dealId (400)", async () => {
    const res = await handleAddProductsToDeal(
      new Request("https://pult.example.test/api/deal-add-products", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dealId: -1, rows: [{ name: "Товар", price: 0, quantity: 1 }] })
      }),
      { gateConfig: null, webhookUrl: "https://bitrix.example.test/rest/1/tok/" }
    );
    expect(res.status).toBe(400);
  });
});
