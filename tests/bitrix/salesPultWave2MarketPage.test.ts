import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import {
  buildMarketView
} from "../../src/kz/market/aggregate.js";
import { loadMarketConfig } from "../../src/kz/market/config.js";
import type { MarketUnit } from "../../src/kz/market/types.js";
import {
  renderMarketHtml,
  renderPultHtml,
  type MarketPagePayload,
  type RegisterPagePayload,
  type SalesPultPayload
} from "../../src/bitrix/salesPult/site.js";
import { parseGateConfig } from "../../src/bitrix/salesPult/gate/config.js";
import { clearJwksCache } from "../../src/bitrix/salesPult/gate/accessJwt.js";
import { handleGateRequest } from "../../src/bitrix/salesPult/gate/handler.js";
import { buildManagerVariant, renderManagerVariant } from "../../src/bitrix/salesPult/variants/manager.js";
import { deployPultVariants } from "../../scripts/pult-variants.mjs";

// Все компании, БИН, почты и суммы в этом файле выдуманные.
vi.setConfig({ testTimeout: 30_000 });

const cfg = loadMarketConfig();
const ourBin = typeof cfg.ourBins[0] === "string" ? cfg.ourBins[0] : cfg.ourBins[0].bin;

function makeUnits(): MarketUnit[] {
  return [
    {
      id: 101,
      month: "2026-09",
      date: "2026-09-10",
      group: "ИП",
      code: "262030.100.000021",
      kind: "Интерактивные панели",
      sum: 1_000_000,
      qty: 1,
      price: 1_000_000,
      supplier: ourBin,
      customer: "100000000101",
      supplierName: 'ТОО "Фейк Альфа"',
      customerName: "ФейкСенИП",
      method: "Открытый конкурс",
      us: true
    },
    {
      id: 102,
      month: "2026-10",
      date: "2026-10-12",
      group: "ИП",
      code: "262030.100.000021",
      kind: "Интерактивные панели",
      sum: 2_000_000,
      qty: 2,
      price: 1_000_000,
      supplier: ourBin,
      customer: "100000000102",
      supplierName: 'ТОО "Фейк Альфа"',
      customerName: "ФейкОктИП",
      method: "Открытый конкурс",
      us: true
    },
    {
      id: 103,
      month: "2026-10",
      date: "2026-10-14",
      group: "ИП",
      code: "262030.100.000021",
      kind: "Интерактивные панели",
      sum: 1_500_000,
      qty: 1,
      price: 1_500_000,
      supplier: "999000000103",
      customer: "100000000103",
      supplierName: "Фейк-Поставщик-Бета",
      customerName: "ФейкОктИП-2",
      method: "Электронный магазин",
      us: false
    },
    {
      id: 201,
      month: "2026-09",
      date: "2026-09-11",
      group: "КТ",
      code: "262011.100.000001",
      kind: "Ноутбуки",
      sum: 1_500_000,
      qty: 2,
      price: 750_000,
      supplier: "999000000201",
      customer: "200000000201",
      supplierName: "Фейк-Поставщик-КТ-Сен",
      customerName: "ФейкСенКТ",
      method: "Электронный магазин",
      us: false
    },
    {
      id: 202,
      month: "2026-10",
      date: "2026-10-13",
      group: "КТ",
      code: "262011.100.000001",
      kind: "Ноутбуки",
      sum: 3_000_000,
      qty: 5,
      price: 600_000,
      supplier: ourBin,
      customer: "200000000202",
      supplierName: 'ТОО "Фейк Альфа"',
      customerName: "ФейкОктКТ",
      method: "Открытый конкурс",
      us: true
    }
  ];
}

const marketView = buildMarketView(makeUnits(), "2026-10-29", cfg, undefined, "2026-10-29", {});
const marketPayload: MarketPagePayload = {
  asOfDate: "2026-10-29",
  generatedAt: "2026-10-29 14:30 (UTC+5)",
  portal: "https://portal.example.invalid",
  pultUrl: "https://pult.example.invalid",
  market: marketView
};
const basePult = JSON.parse(fs.readFileSync("tests/fixtures/sales-pult/midday.json", "utf8")) as SalesPultPayload;

const TEAM = "example-team";
const AUD = "a".repeat(64);
const ISS = `https://${TEAM}.cloudflareaccess.com`;
const NOW_MS = 1_800_000_000_000;

const b64url = (data: Uint8Array | string) =>
  Buffer.from(typeof data === "string" ? new TextEncoder().encode(data) : data).toString("base64url");

async function keyPair(kid: string) {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  )) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid, alg: "RS256", use: "sig" };
  return { pair, jwk };
}

async function signJwt(privateKey: CryptoKey, kid: string, email: string) {
  const head = b64url(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const body = b64url(JSON.stringify({
    iss: ISS,
    aud: [AUD],
    email,
    iat: NOW_MS / 1000 - 60,
    nbf: NOW_MS / 1000 - 60,
    exp: NOW_MS / 1000 + 3600
  }));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}

describe("W2-I: отдельная страница рынка market.html", () => {
  it("renderMarketHtml собирает самостоятельную страницу, а основной PAYLOAD больше не содержит market", () => {
    const html = renderMarketHtml(marketPayload);
    expect(html).not.toContain("__PAYLOAD__");
    expect(html).not.toContain("/*__CSS__*/");
    expect(html).not.toContain("/*__CLIENT_JS__*/");
    expect(html).toContain('href="./market.html" aria-current="page" class="active">Рынок</a>');
    expect(html).toContain('id="productSwitch"');
    expect(html).toContain('data-product="ip"');
    expect(html).toContain('data-product="kt"');
    expect(html).toContain('id="marketMonths"');
    expect(html).toContain('<div class="tab on" id="tab-ip"');
    expect(html).toContain('<div class="tab" id="tab-kt"');
    expect(html).toContain("window.__renderMarketTab");
    expect(html).toContain("window.__marketMonths");
    expect(html).toContain("window.__marketViewForMonth");
    expect(html).toContain("ФейкОктИП");
    expect(html).toContain("2026-10-29 14:30 (UTC+5)");

    const main = renderPultHtml({ ...basePult, market: marketView });
    expect(main).toContain('<a href="./market.html">Рынок</a>');
    expect(main).not.toContain('href="#ip"');
    expect(main).not.toContain('data-t="market"');
    expect(main).not.toContain('id="tab-ip"');
    expect(main).not.toContain('id="tab-kt"');
    expect(main).not.toContain('id="marketMonths"');
    // В основном PAYLOAD остаётся только компактная выжимка для подсказок (покупки у нас и цены по видам),
    // без полного рынка: не-US заказчики и остальные рыночные срезы на главную не попадают.
    expect(main).not.toContain("ФейкОктИП-2");
    expect(main).not.toContain("educationPending");
    const embedded = JSON.parse(/const PAYLOAD = (.*?);\s*const VIEW/s.exec(main)![1]) as Record<string, unknown>;
    expect("market" in embedded).toBe(false);
    expect("register" in embedded).toBe(false);
    expect(embedded.market).toBeUndefined();
    // Входной payload не мутируется: рынок остаётся у вызывающего кода для записи market.html.
    const source: SalesPultPayload = { ...basePult, market: marketView };
    renderPultHtml(source);
    expect(source.market).toBe(marketView);
  });

  it("gate отдаёт /market, /market/ и /market.html по роли, с private, no-store; tv рынок не получает", async () => {
    const config = parseGateConfig(
      JSON.stringify({
        team: TEAM,
        aud: AUD,
        users: {
          "boss@example.test": "all",
          "rop@example.test": "rop",
          "rto@example.test": "rto",
          "mgr@example.test": "manager:2381",
          "tv@example.test": "tv"
        }
      })
    )!;
    const files: Record<string, string> = {
      "/_r/all/market": "<!doctype html><html><body><!--__ACCOUNT__-->ALL_MARKET</body></html>",
      "/_r/rop/market": "<!doctype html><html><body>ROP_MARKET</body></html>",
      "/_r/rto/market": "<!doctype html><html><body>RTO_MARKET</body></html>",
      "/_r/m2381/market": "<!doctype html><html><body>MGR_MARKET</body></html>",
      "/_r/all/": "<!doctype html><html><body>ALL</body></html>",
      "/_r/tv/": "<!doctype html><html><body>TV</body></html>",
      "/_r/tv/index.html": "<!doctype html><html><body>TV</body></html>"
    };
    const asked: string[] = [];
    const assets = {
      fetch: async (input: Request | string | URL) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        asked.push(url.pathname);
        if (url.pathname in files) {
          return new Response(files[url.pathname], { headers: { "content-type": "text/html; charset=utf-8" } });
        }
        return new Response("not found", { status: 404 });
      }
    };
    clearJwksCache();
    const { pair, jwk } = await keyPair("k1");
    const fetchFn = (async () => new Response(JSON.stringify({ keys: [jwk] }))) as typeof fetch;
    const call = async (pathname: string, email?: string) => {
      const headers: Record<string, string> = {};
      if (email) headers["Cf-Access-Jwt-Assertion"] = await signJwt(pair.privateKey, "k1", email);
      return handleGateRequest(new Request(`https://pult.example.test${pathname}`, { headers }), {
        config,
        assets,
        fetchFn,
        now: () => NOW_MS
      });
    };

    for (const pathname of ["/market", "/market/", "/market.html"]) {
      const before = asked.length;
      const res = await call(pathname, "boss@example.test");
      expect(res.status, pathname).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(res.headers.get("referrer-policy")).toBe("same-origin");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      const body = await res.text();
      expect(body).toContain("ALL_MARKET");
      expect(body).toContain("boss@example.test");
      expect(asked.slice(before)).toContain("/_r/all/market");
    }

    const mgr = await call("/market", "mgr@example.test");
    expect(mgr.status).toBe(200);
    expect(await mgr.text()).toContain("MGR_MARKET");
    expect(asked).toContain("/_r/m2381/market");
    expect(mgr.headers.get("cache-control")).toBe("private, no-store");

    const rop = await call("/market.html", "rop@example.test");
    expect(rop.status).toBe(200);
    expect(await rop.text()).toContain("ROP_MARKET");
    expect(asked).toContain("/_r/rop/market");

    const rto = await call("/market/", "rto@example.test");
    expect(rto.status).toBe(200);
    expect(await rto.text()).toContain("RTO_MARKET");
    expect(asked).toContain("/_r/rto/market");

    const anonymous = await call("/market");
    expect(anonymous.status).toBe(403);
    expect(anonymous.headers.get("cache-control")).toBe("private, no-store");
    const stranger = await call("/market.html", "stranger@example.test");
    expect(stranger.status).toBe(403);
    expect(stranger.headers.get("cache-control")).toBe("private, no-store");

    // Роль tv не получает market.html: asset-а рынка для неё нет, handler отдаёт закрытую страницу 403.
    const beforeTv = asked.length;
    const tv = await call("/market", "tv@example.test");
    expect(tv.status).toBe(403);
    expect(tv.headers.get("cache-control")).toBe("private, no-store");
    const tvBody = await tv.text();
    expect(tvBody).not.toContain("ALL_MARKET");
    expect(tvBody).toContain("Остальной пульт открыт");
    expect(asked.slice(beforeTv)).not.toContain("/_r/all/market");

    // Без PULT_ROLES страница рынка отдаётся из all с private, no-store; прямой /_r/... закрыт.
    const open = await handleGateRequest(new Request("https://pult.example.test/market"), {
      config: null,
      assets,
      fetchFn,
      now: () => NOW_MS
    });
    expect(open.status).toBe(200);
    expect(open.headers.get("cache-control")).toBe("private, no-store");
    expect(await open.text()).toContain("ALL_MARKET");
    const direct = await handleGateRequest(new Request("https://pult.example.test/_r/all/market"), {
      config: null,
      assets,
      fetchFn,
      now: () => NOW_MS
    });
    expect(direct.status).toBe(404);
    expect(direct.headers.get("cache-control")).toBe("private, no-store");
  });

  it("pult-variants раскладывает market.html, payload-market.json и market/ во все варианты, кроме tv", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "market-page-variants-"));
    try {
      const src = path.join(dir, "src");
      const out = path.join(dir, "deploy");
      fs.mkdirSync(path.join(src, "market/ip"), { recursive: true });
      fs.mkdirSync(path.join(src, "market/kt"), { recursive: true });
      const firstMgrId = basePult.groups[0].managers[0].id;
      const regPayload: RegisterPagePayload = {
        asOfDate: basePult.asOfDate,
        generatedAt: basePult.generatedAt,
        register: { error: "не подключён" }
      };
      const marketPageJson = {
        asOfDate: basePult.asOfDate,
        generatedAt: basePult.generatedAt,
        portal: basePult.portal,
        pultUrl: basePult.pultUrl,
        market: marketView
      };
      fs.writeFileSync(path.join(src, "index.html"), renderPultHtml(basePult), "utf8");
      fs.writeFileSync(path.join(src, "reg.html"), "REG", "utf8");
      fs.writeFileSync(path.join(src, "payload.json"), JSON.stringify(basePult), "utf8");
      fs.writeFileSync(path.join(src, "payload-reg.json"), JSON.stringify(regPayload), "utf8");
      fs.writeFileSync(path.join(src, "plan-deals.json"), "[]", "utf8");
      fs.writeFileSync(path.join(src, "market.html"), renderMarketHtml(marketPageJson), "utf8");
      fs.writeFileSync(path.join(src, "payload-market.json"), JSON.stringify(marketPageJson), "utf8");
      const suppliersHtml = '<nav class="sections"><a href="./fin.html">Финансы</a><a href="./#competitors-ip">Конкуренты</a><a href="./suppliers.html">Поставщики</a></nav>';
      fs.writeFileSync(path.join(src, "suppliers.html"), suppliersHtml, "utf8");
      fs.writeFileSync(path.join(src, "market/ip/2026-10.json"), '{"group":"ИП","month":"2026-10","total":{"contracts":0,"sum":0,"qty":0},"contracts":[]}', "utf8");
      fs.writeFileSync(path.join(src, "market/kt/2026-10.json"), '{"group":"КТ","month":"2026-10","total":{"contracts":0,"sum":0,"qty":0},"contracts":[]}', "utf8");

      const cfgPath = path.join(dir, "gate-config.json");
      fs.writeFileSync(
        cfgPath,
        JSON.stringify(
          parseGateConfig(
            JSON.stringify({
              team: TEAM,
              aud: AUD,
              users: {
                "boss@example.test": "all",
                "rop@example.test": "rop",
                "rto@example.test": "rto",
                "mgr@example.test": `manager:${firstMgrId}`,
                "tv@example.test": "tv"
              }
            })
          )
        )
      );
      const built = deployPultVariants(src, out, cfgPath);
      expect(built).toEqual(["all", "rop", "rto", `m${firstMgrId}`]);
      for (const variant of built) {
        const dirForVariant = path.join(out, "_r", variant);
        expect(fs.existsSync(path.join(dirForVariant, "market.html")), variant).toBe(true);
        expect(fs.existsSync(path.join(dirForVariant, "payload-market.json")), variant).toBe(true);
        expect(fs.existsSync(path.join(dirForVariant, "market/ip/2026-10.json")), variant).toBe(true);
        expect(fs.existsSync(path.join(dirForVariant, "market/kt/2026-10.json")), variant).toBe(true);
      }
      expect(fs.readFileSync(path.join(out, "_r/all/market.html"), "utf8")).toBe(fs.readFileSync(path.join(src, "market.html"), "utf8"));
      // Менеджеру общая страница рынка отдаётся без тупиковых пунктов меню («Финансы», «Фин. отчёты», «Конкуренты»).
      const mgrMarket = fs.readFileSync(path.join(out, `_r/m${firstMgrId}/market.html`), "utf8");
      // В JS-раннере страницы остаются строки-селекторы, поэтому проверяем именно разметку ссылок меню.
      for (const dead of ['<a href="./fin.html"', '<a href="./fin-reports.html"', '<a href="./#competitors-ip"', '<a href="./#competitors-kt"']) {
        expect(mgrMarket).not.toContain(dead);
      }
      for (const keep of ['<a href="./market.html"', '<a href="./reg.html"', '<a href="./#pult"', '<a href="./#plans-ip"', '<a href="./suppliers.html"']) {
        expect(mgrMarket).toContain(keep);
      }
      expect(fs.readFileSync(path.join(out, "_r/all/suppliers.html"), "utf8")).toBe(suppliersHtml);
      const mgrSuppliers = fs.readFileSync(path.join(out, `_r/m${firstMgrId}/suppliers.html`), "utf8");
      expect(mgrSuppliers).toBe('<nav class="sections"><a href="./suppliers.html">Поставщики</a></nav>');
      expect(fs.readFileSync(path.join(out, "_r/all/index.html"), "utf8")).not.toContain('"market":');
      expect(fs.readFileSync(path.join(out, `_r/m${firstMgrId}/index.html`), "utf8")).not.toContain('"market":');
      expect(fs.existsSync(path.join(out, "_r/tv"))).toBe(false);

      // Вид менеджера: отдельная страница рынка есть, а index без данных рынка и без конкурентов.
      const variant = buildManagerVariant({
        pult: { ...basePult, market: marketView },
        reg: regPayload,
        planDeals: [],
        managerId: firstMgrId
      })!;
      const pages = renderManagerVariant(variant);
      expect(pages.index).toContain('href="./market.html"');
      expect(pages.index).not.toContain('"market":');
      expect(pages.index).not.toContain("ФейкОктИП-2");
      expect(pages.index).not.toContain("educationPending");
      expect(pages.index).not.toContain('href="./#competitors-ip"');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("W2-I: Playwright отдельной страницы рынка на 1440 и 375 px", () => {
  let browser: Browser;
  let dir: string;
  let marketFile: string;
  let mainFile: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "market-page-pw-"));
    marketFile = path.join(dir, "market.html");
    mainFile = path.join(dir, "index.html");
    fs.writeFileSync(marketFile, renderMarketHtml(marketPayload), "utf8");
    fs.writeFileSync(mainFile, renderPultHtml({ ...basePult, market: marketView }), "utf8");
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function open(htmlPath: string, width: number, hash = ""): Promise<{ page: Page; errors: string[] }> {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ status: 200, contentType: "text/css", body: "" }));
    await page.route("https://fonts.gstatic.com/**", (route) => route.fulfill({ status: 200, contentType: "font/woff2", body: "" }));
    await page.goto(`${pathToFileURL(htmlPath).href}${hash}`);
    return { page, errors };
  }

  for (const width of [1440, 375]) {
    it(`открывает рынок по умолчанию, переключает месяц/товар и hash без переполнения и ошибок на ${width}px`, async () => {
      const { page, errors } = await open(marketFile, width);
      try {
        await page.waitForSelector("#tab-ip [data-market-all-toggle]");
        expect(await page.locator("#tab-ip").getAttribute("class")).toContain("on");
        expect(await page.locator("#tab-kt").getAttribute("class")).not.toContain("on");
        expect(await page.locator('#productSwitch [data-product="ip"]').getAttribute("aria-pressed")).toBe("true");
        expect(await page.locator('#productSwitch [data-product="kt"]').getAttribute("aria-pressed")).toBe("false");
        expect(await page.locator("#marketMonths").isVisible()).toBe(true);
        expect(await page.locator('#marketMonths [data-month="2026-10"]').getAttribute("aria-pressed")).toBe("true");
        expect(await page.locator("#srcLabel").textContent()).toContain("обновлено 29.10");
        expect(await page.locator("#dateLabel").textContent()).toContain("Данные на 2026-10-29");
        expect(await page.locator("#liveText").textContent()).toContain("2026-10-29 14:30 (UTC+5)");
        expect(await page.locator("#footSource").textContent()).toContain("Источник: API госзакупок");
        expect(await page.locator("#tab-ip").innerText()).toContain("ФейкОктИП");
        expect(await page.locator("#tab-ip").innerText()).not.toContain("ФейкСенИП");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

        // Переключение месяца кнопкой
        await page.locator('#marketMonths [data-month="2026-09"]').click();
        await page.waitForFunction(() => location.hash === "#ip/2026-09");
        expect(await page.locator('#marketMonths [data-month="2026-09"]').getAttribute("aria-pressed")).toBe("true");
        expect(await page.locator("#tab-ip").innerText()).toContain("ФейкСенИП");
        expect(await page.locator("#tab-ip").innerText()).not.toContain("ФейкОктИП");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

        // Переключение товара на КТ: месяц по умолчанию — последний доступный (2026-10)
        await page.locator('#productSwitch [data-product="kt"]').click();
        await page.waitForSelector("#tab-kt.on");
        await page.waitForFunction(() => location.hash === "#kt/2026-10");
        expect(await page.locator('#productSwitch [data-product="kt"]').getAttribute("aria-pressed")).toBe("true");
        expect(await page.locator('#productSwitch [data-product="ip"]').getAttribute("aria-pressed")).toBe("false");
        expect(await page.locator('#marketMonths [data-month="2026-10"]').getAttribute("aria-pressed")).toBe("true");
        expect(await page.locator("#tab-kt").innerText()).toContain("ФейкОктКТ");
        expect(await page.locator("#tab-kt").innerText()).not.toContain("ФейкСенКТ");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

        // Переключение месяца у КТ, затем возврат к ИП сохраняет выбранный месяц ИП (2026-09)
        await page.locator('#marketMonths [data-month="2026-09"]').click();
        await page.waitForFunction(() => location.hash === "#kt/2026-09");
        expect(await page.locator("#tab-kt").innerText()).toContain("ФейкСенКТ");
        expect(await page.locator("#tab-kt").innerText()).not.toContain("ФейкОктКТ");
        await page.locator('#productSwitch [data-product="ip"]').click();
        await page.waitForSelector("#tab-ip.on");
        await page.waitForFunction(() => location.hash === "#ip/2026-09");
        expect(await page.locator("#tab-ip").innerText()).toContain("ФейкСенИП");
        expect(await page.locator("#tab-ip").innerText()).not.toContain("ФейкОктИП");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

        // Прямая ссылка на товар/месяц и недоступный месячный JSON на file:// не ломают страницу
        await page.goto("about:blank");
        await page.goto(`${pathToFileURL(marketFile).href}#kt/2026-09`);
        await page.waitForSelector("#tab-kt.on");
        expect(await page.locator('#productSwitch [data-product="kt"]').getAttribute("aria-pressed")).toBe("true");
        expect(await page.locator('#marketMonths [data-month="2026-09"]').getAttribute("aria-pressed")).toBe("true");
        expect(await page.locator("#tab-kt").innerText()).toContain("ФейкСенКТ");
        await page.locator("#tab-kt [data-market-all-toggle]").click();
        await page.waitForFunction(() =>
          document.querySelector("#tab-kt .market-all-state")?.textContent?.toLowerCase().includes("доступен только краткий список")
        );
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

    it(`старый hash рынка на главной не ломает пульт и ведёт на «Сегодня» на ${width}px`, async () => {
      const { page, errors } = await open(mainFile, width, "#ip/2026-09");
      try {
        await page.waitForSelector("#tab-pult.on");
        await page.waitForFunction(() => location.hash === "#pult/2026-10");
        expect(await page.locator("#tab-ip, #tab-kt").count()).toBe(0);
        expect(await page.locator('.sections a[href="./market.html"]').count()).toBe(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

        await page.evaluate(() => { location.hash = "#kt"; });
        await page.waitForFunction(() => location.hash === "#pult/2026-10");
        expect(await page.locator("#tab-pult").getAttribute("class")).toContain("on");
        expect(await page.locator("#tab-ip, #tab-kt").count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
  }

});
