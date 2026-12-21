import fs from "node:fs";
import http from "node:http";
import * as XLSX from "@e965/xlsx";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadSuppliersCatalog } from "../../src/bitrix/suppliers/load.js";
import { renderSuppliersHtml } from "../../src/bitrix/suppliers/renderPage.js";
import type { SuppliersCatalogPayload } from "../../src/bitrix/suppliers/types.js";

vi.setConfig({ testTimeout: 30_000 });

const norm = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

const FEED_UPDATED_AT = "2026-12-08T07:34:21+03:00";

function makePayload(overrides: Partial<SuppliersCatalogPayload> = {}): SuppliersCatalogPayload {
  return {
    generatedAt: "2026-12-20T10:00:00.000Z",
    asOfDate: "2026-12-20",
    usdKztRate: 460,
    usdKztRateSource: "supplier-pricelist",
    usdKztRateSourceLabel: "VS Trade",
    usdKztRateAsOf: FEED_UPDATED_AT,
    totalOffers: 2,
    countsByCategory: { pc: 0, monoblock: 0, laptop: 1, components: 1, panel: 0, printer: 0 },
    feeds: [
      {
        supplier: "Pulser",
        supplierKey: "pulser",
        fileName: "Pulser.xls",
        updatedAt: "2026-12-20T09:00:00.000Z",
        offerCount: 1,
        skippedRows: 0,
        status: "ok"
      },
      {
        supplier: "VS Trade",
        supplierKey: "vs-trade",
        fileName: "vs trade (42).xlsx",
        updatedAt: FEED_UPDATED_AT,
        offerCount: 1,
        skippedRows: 0,
        status: "ok"
      }
    ],
    offers: [
      {
        id: "pulser:209901",
        supplier: "Pulser",
        supplierKey: "pulser",
        category: "laptop",
        sku: "209901",
        name: "Model Z15 i5-1235U / 16GB / 512GB",
        priceKzt: 289000,
        stockQty: null,
        stockLabel: "в наличии"
      },
      {
        id: "vs-trade:ram-16",
        supplier: "VS Trade",
        supplierKey: "vs-trade",
        category: "components",
        sku: "RAM-16",
        name: "Оперативная память 16GB DDR5",
        priceKzt: 25300,
        originalPrice: 55,
        originalCurrency: "USD",
        stockQty: 7,
        stockLabel: "7"
      }
    ],
    ...overrides
  };
}

/** payload без полей источника курса — как в старом suppliers.json до пересборки. */
function legacyPayload(): SuppliersCatalogPayload {
  const base = makePayload();
  const { usdKztRateSource: _s, usdKztRateSourceLabel: _l, usdKztRateAsOf: _a, ...rest } = base;
  return rest;
}

const clientJs = fs.readFileSync(new URL("../../src/bitrix/suppliers/page/suppliers.client.js", import.meta.url), "utf8");
const pageCss = fs.readFileSync(new URL("../../src/bitrix/suppliers/page/suppliers.css", import.meta.url), "utf8");
const pageHtml = fs.readFileSync(new URL("../../src/bitrix/suppliers/page/suppliers.html", import.meta.url), "utf8");

function extractMeta(html: string): Record<string, unknown> {
  const match = /window\.__SUPPLIERS_META__ = ([\s\S]*?);<\/script>/.exec(html);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]) as Record<string, unknown>;
}

function loadRatePillText(): (meta: Record<string, unknown>) => string {
  const fmtSrc = clientJs.match(/function fmtDateOnly\(iso\) \{[\s\S]*?\n  \}/);
  const pillSrc = clientJs.match(/function ratePillText\(meta\) \{[\s\S]*?\n  \}/);
  expect(fmtSrc, "fmtDateOnly в suppliers.client.js").not.toBeNull();
  expect(pillSrc, "ratePillText в suppliers.client.js").not.toBeNull();
  const factory = new Function(`${fmtSrc![0]}; ${pillSrc![0]}; return ratePillText;`);
  return factory() as (meta: Record<string, unknown>) => string;
}

function makeWorkbook(sheets: Record<string, unknown[][]>): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

describe("W2-G: курс 460 ₸/$ — источник, дата и честная подпись без смены значения", () => {
  it("renderSuppliersHtml прокидывает в META источник/дату курса и не меняет значение 460", () => {
    const meta = extractMeta(renderSuppliersHtml(makePayload()));
    expect(meta.usdKztRate).toBe(460);
    expect(meta.usdKztRateSource).toBe("supplier-pricelist");
    expect(meta.usdKztRateSourceLabel).toBe("VS Trade");
    expect(meta.usdKztRateAsOf).toBe(FEED_UPDATED_AT);
  });

  it("старый payload без источника/даты всё равно рендерится: 460 сохраняется, поля не выдумываются", () => {
    const meta = extractMeta(renderSuppliersHtml(legacyPayload()));
    expect(meta.usdKztRate).toBe(460);
    expect(meta).not.toHaveProperty("usdKztRateSource");
    expect(meta).not.toHaveProperty("usdKztRateAsOf");
  });

  it("ratePillText: курс прайса поставщика с датой файла, значение не подменяется на 450,5", () => {
    const ratePillText = loadRatePillText();
    const withDate = ratePillText({
      usdKztRate: 460,
      usdKztRateSource: "supplier-pricelist",
      usdKztRateSourceLabel: "VS Trade",
      usdKztRateAsOf: "2026-12-08T07:34:21+03:00"
    });
    expect(withDate).toBe("Курс 460 ₸/$ · курс прайса поставщика (VS Trade) · файл прайса от 08.12.2026 · уточнить");
    expect(withDate).not.toMatch(/450/);

    const withoutDate = ratePillText({
      usdKztRate: 460,
      usdKztRateSource: "supplier-pricelist",
      usdKztRateSourceLabel: "VS Trade"
    });
    expect(withoutDate).toContain("Курс 460 ₸/$");
    expect(withoutDate).toContain("курс прайса поставщика");
    expect(withoutDate).toContain("дата файла не указана");
    expect(withoutDate).toContain("уточнить");
  });

  it("ratePillText: значение по умолчанию, ручной курс и старый payload подписаны честно («без даты, уточнить»)", () => {
    const ratePillText = loadRatePillText();
    expect(ratePillText({ usdKztRate: 500, usdKztRateSource: "default" }))
      .toBe("Курс 500 ₸/$ · значение по умолчанию · без даты, уточнить");
    expect(ratePillText({ usdKztRate: 460, usdKztRateSource: "manual" }))
      .toBe("Курс 460 ₸/$ · задан при сборке · без даты, уточнить");
    expect(ratePillText({ usdKztRate: 460 }))
      .toBe("Курс 460 ₸/$ · источник не указан · без даты, уточнить");
  });

  it("клиент не хардкодит 450,5 и не подменяет курс молча; rate-pill заполняется через ratePillText", () => {
    expect(clientJs).not.toContain("450.5");
    expect(clientJs).not.toContain("450,5");
    expect(clientJs).toContain("const rateText = ratePillText(META);");
    expect(clientJs).toContain("els.ratePill.textContent = rateText;");
    expect(clientJs).toContain("курс прайса поставщика");
    expect(clientJs).toContain("без даты, уточнить");
  });

  it("loadSuppliersCatalog: курс 460 из прайса VS Trade получает источник и дату файла, значение не меняется", async () => {
    const buf = makeWorkbook({
      Главная: [["", "", "Курс USD/KZT = 460"]],
      Комплектующие: [
        [],
        [],
        ["ID товара", "Артикул", "Описание", "Код производителя", "Срок гарантии", "", "D3 (USD)", "Дил. тг.", "Наличие"],
        ["1", "SSD-1T", "Накопитель SSD 1TB M.2 NVMe", "P-SSD", "36", "", 60, "", 5]
      ]
    });
    const reader = {
      listAllBatched: async () => [
        {
          ID: "1",
          NAME: "vs trade (42).xlsx",
          TYPE: "file",
          UPDATE_TIME: FEED_UPDATED_AT,
          DOWNLOAD_URL: "https://disk.example.test/vs.xlsx"
        }
      ]
    };
    const fetchFn = (async () => new Response(new Uint8Array(buf), { status: 200 })) as unknown as typeof fetch;

    const payload = await loadSuppliersCatalog({
      reader: reader as unknown as Parameters<typeof loadSuppliersCatalog>[0]["reader"],
      fetchFn,
      now: () => new Date("2026-12-20T10:00:00.000Z")
    });

    expect(payload.usdKztRate).toBe(460);
    expect(payload.usdKztRateSource).toBe("supplier-pricelist");
    expect(payload.usdKztRateSourceLabel).toBe("VS Trade");
    expect(payload.usdKztRateAsOf).toBe(FEED_UPDATED_AT);
    expect(payload.feeds).toHaveLength(1);
    expect(payload.feeds[0].updatedAt).toBe(FEED_UPDATED_AT);
    // Цена USD-позиции считается по тому же курсу 460: 60 × 460 = 27 600 ₸.
    expect(payload.offers.find((o) => o.sku === "SSD-1T")?.priceKzt).toBe(27600);
  });

  it("loadSuppliersCatalog: без курса в прайсе — 500 по умолчанию, источник default и без даты", async () => {
    const buf = makeWorkbook({
      Лист1: [
        [],
        [],
        [],
        [],
        ["Артикул", "Наименование", "", "Цена Оптовая", "Цена Розничная", "Остаток"],
        ["V-SSD", "SSD 512GB NVMe", "", 18500, 22000, ">100"]
      ]
    });
    const reader = {
      listAllBatched: async () => [
        {
          ID: "2",
          NAME: "Pulser (66).xls",
          TYPE: "file",
          UPDATE_TIME: "2026-12-08T07:34:15+03:00",
          DOWNLOAD_URL: "https://disk.example.test/pulser.xls"
        }
      ]
    };
    const fetchFn = (async () => new Response(new Uint8Array(buf), { status: 200 })) as unknown as typeof fetch;

    const payload = await loadSuppliersCatalog({
      reader: reader as unknown as Parameters<typeof loadSuppliersCatalog>[0]["reader"],
      fetchFn,
      now: () => new Date("2026-12-20T10:00:00.000Z")
    });

    expect(payload.usdKztRate).toBe(500);
    expect(payload.usdKztRateSource).toBe("default");
    expect(payload.usdKztRateSourceLabel).toBe("значение по умолчанию");
    expect(payload).not.toHaveProperty("usdKztRateAsOf");
  });

  it("loadSuppliersCatalog: --usd-rate (ручной курс) не перебивается прайсом и помечается manual без даты", async () => {
    const buf = makeWorkbook({
      Главная: [["", "", "Курс USD/KZT = 460"]],
      Комплектующие: [
        [],
        [],
        ["ID товара", "Артикул", "Описание", "Код производителя", "Срок гарантии", "", "D3 (USD)", "Дил. тг.", "Наличие"],
        ["1", "SSD-1T", "Накопитель SSD 1TB M.2 NVMe", "P-SSD", "36", "", 60, "", 5]
      ]
    });
    const reader = {
      listAllBatched: async () => [
        {
          ID: "1",
          NAME: "vs trade (42).xlsx",
          TYPE: "file",
          UPDATE_TIME: FEED_UPDATED_AT,
          DOWNLOAD_URL: "https://disk.example.test/vs.xlsx"
        }
      ]
    };
    const fetchFn = (async () => new Response(new Uint8Array(buf), { status: 200 })) as unknown as typeof fetch;

    const payload = await loadSuppliersCatalog({
      reader: reader as unknown as Parameters<typeof loadSuppliersCatalog>[0]["reader"],
      usdKztRate: 470,
      fetchFn,
      now: () => new Date("2026-12-20T10:00:00.000Z")
    });

    expect(payload.usdKztRate).toBe(470);
    expect(payload.usdKztRateSource).toBe("manual");
    expect(payload).not.toHaveProperty("usdKztRateAsOf");
  });
});

describe("W2-G: формулы, честные подписи и контракт выноса Рынка", () => {
  it("calcSellPrice и наценка по умолчанию не изменились", () => {
    const fnSource = clientJs.match(/function calcSellPrice\(cost, pct\) \{[\s\S]*?\n  \}/);
    expect(fnSource).not.toBeNull();
    const calcSellPrice = new Function(`${fnSource![0]}; return calcSellPrice;`)() as (cost: number, pct: number) => number;
    expect(calcSellPrice(100000, 20)).toBe(120000);
    expect(calcSellPrice(289000, 20)).toBe(346800);
    expect(calcSellPrice(417, 20)).toBe(600);
    expect(calcSellPrice(100000, 15)).toBe(115000);
    expect(calcSellPrice(100000, 25)).toBe(125000);
    expect(calcSellPrice(100000, 30)).toBe(130000);
    expect(clientJs).toContain("markupPct: 20");
    expect(pageHtml).toContain('data-markup="15"');
    expect(pageHtml).toContain('data-markup="20"');
    expect(pageHtml).toContain('data-markup="25"');
    expect(pageHtml).toContain('data-markup="30"');
  });

  it("честные подписи сохранились: «Наценка к закупке», «цена с НДС 16% — уточнить», «кол-во не указано»", () => {
    const html = renderSuppliersHtml(makePayload());
    expect(html).toContain("Наценка к закупке");
    expect(html).toContain("цена с НДС 16% — уточнить");
    expect(pageCss).toBeTypeOf("string");
    expect(clientJs).toContain("кол-во не указано");
    expect(clientJs).toContain("Итого (цена с НДС 16% — уточнить):");
    expect(clientJs).not.toContain("Оценка маржи");
  });

  it("в suppliers.html только ссылка «Рынок» переведена на ./market.html, остальная шапка не тронута", () => {
    const html = renderSuppliersHtml(makePayload());
    const nav = html.match(/<nav class="sections"[\s\S]*?<\/nav>/)?.[0] ?? "";
    expect(nav).toContain('<a href="./market.html">Рынок</a>');
    expect(nav).not.toContain('href="./#ip"');
    expect(nav).toContain('href="./#pult"');
    expect(nav).toContain('href="./#radar-ip"');
    expect(nav).toContain('href="./reg.html"');
    expect(nav).toContain('href="./fin.html"');
    expect(nav).toContain('href="./fin-reports.html"');
    expect(nav).toContain('href="./#plans-ip"');
    expect(nav).toContain('href="./#competitors-ip"');
    expect(nav).toContain('href="./suppliers.html" class="active" aria-current="page"');
    expect(html).toContain('<h1 id="pageTitle">Склады поставщиков</h1>');
  });
});

describe("W2-G: доступность (focus-visible) и мобильная полировка CSS", () => {
  it("CSS содержит :focus-visible для ссылок, кнопок, полей, селектов, чипов, сортировки, + В КП и копирования", () => {
    expect(pageCss).toContain(":focus-visible");
    const rule = pageCss.slice(pageCss.indexOf(":focus-visible"));
    expect(rule.length).toBeGreaterThan(0);
    // Общее правило фокуса задаёт видимый outline и box-shadow.
    expect(pageCss).toMatch(/a:focus-visible,\s*\nbutton:focus-visible,\s*\ninput:focus-visible,\s*\nselect:focus-visible,\s*\nsummary:focus-visible/);
    expect(pageCss).toMatch(/\.cat-pill:focus-visible/);
    expect(pageCss).toMatch(/\.add-btn:focus-visible/);
    expect(pageCss).toMatch(/\.preset-btn:focus-visible/);
    expect(pageCss).toMatch(/\.rm-btn:focus-visible/);
    expect(pageCss).toMatch(/\.link-btn:focus-visible/);
    expect(pageCss).toMatch(/\.search-box input:focus-visible/);
    expect(pageCss).toMatch(/\.select-wrap select:focus-visible/);
    expect(pageCss).toMatch(/\.deal-input-wrap input:focus-visible/);
    expect(pageCss).toMatch(/\.mini-field input:focus-visible/);
    const focusBlocks = pageCss.match(/:focus-visible[^{]*\{[^}]*\}/g) ?? [];
    expect(focusBlocks.some((b) => /outline:\s*2px solid/.test(b))).toBe(true);
    expect(focusBlocks.some((b) => /box-shadow:/.test(b))).toBe(true);
    // hover/active не сломаны
    expect(pageCss).toContain(".add-btn:hover");
    expect(pageCss).toContain(".add-btn.in-cart:hover");
    expect(pageCss).toContain(".cat-pill:hover");
    expect(pageCss).toContain(".cat-pill.active");
  });

  it("тач-таргеты ≥32px для + В КП, чипов, сортировки, пресетов, удаления и копирования", () => {
    const block = (selector: string) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const m = pageCss.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`));
      return m?.[0] ?? "";
    };
    expect(block(".add-btn")).toMatch(/min-height:\s*(?:3[2-9]|[4-9]\d)px/);
    expect(block(".cat-pill")).toMatch(/min-height:\s*(?:3[2-9]|[4-9]\d)px/);
    expect(block(".preset-btn")).toMatch(/min-height:\s*(?:3[2-9]|[4-9]\d)px/);
    expect(block(".rm-btn")).toMatch(/min-height:\s*(?:3[2-9]|[4-9]\d)px/);
    expect(block(".link-btn")).toMatch(/min-height:\s*(?:3[2-9]|[4-9]\d)px/);
    expect(block(".btn")).toMatch(/min-height:\s*(?:3[2-9]|[4-9]\d)px/);
  });

  it("мобильные правила 375/768: шапка компактная, подписи переносятся, таблица листается внутри .table-wrap", () => {
    expect(pageCss).toMatch(/@media \(max-width: 768px\)/);
    const mobile = pageCss.slice(pageCss.indexOf("@media (max-width: 768px)"));
    expect(mobile).toMatch(/\.bar-in \{[^}]*padding-top:\s*[0-5]px/);
    expect(mobile).toContain(".rate-pill");
    expect(pageCss).toContain(".rate-pill {");
    expect(pageCss).toMatch(/\.rate-pill \{[^}]*white-space:\s*normal/);
    expect(pageCss).toMatch(/\.table-wrap \{[^}]*overflow-x:\s*auto/);
    expect(pageCss).toMatch(/\.offers-table \{ width: 100%; min-width: 720px/);
  });
});

describe("W2-G: Playwright 375/768/1440 — overflow 0, шапка, подписи, тач-таргеты, + В КП, focus-visible", () => {
  let browser: Browser;
  let server: http.Server;
  let baseUrl = "";
  const routes = new Map<string, { body: string; type: string }>();

  beforeAll(async () => {
    const fresh = makePayload();
    const legacy = legacyPayload();
    routes.set("/suppliers.html", { body: renderSuppliersHtml(fresh), type: "text/html; charset=utf-8" });
    routes.set("/suppliers.json", { body: JSON.stringify(fresh), type: "application/json; charset=utf-8" });
    routes.set("/legacy/suppliers.html", { body: renderSuppliersHtml(legacy), type: "text/html; charset=utf-8" });
    routes.set("/legacy/suppliers.json", { body: JSON.stringify(legacy), type: "application/json; charset=utf-8" });

    server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      const route = routes.get(reqUrl.pathname === "/" ? "/suppliers.html" : reqUrl.pathname);
      if (!route) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      res.setHeader("Content-Type", route.type);
      res.end(route.body);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind server");
    baseUrl = `http://127.0.0.1:${addr.port}`;
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  async function openSuppliers(viewport: { width: number; height: number }, path = "/suppliers.html") {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${baseUrl}${path}`);
    await page.locator("#offersBody tr button.add-btn").first().waitFor();
    return { page, errors };
  }

  it.each([375, 768, 1440])("ширина %i: нет горизонтального переполнения, nav и подписи не обрезаны, «+ В КП» в экране", async (width) => {
    const { page, errors } = await openSuppliers({ width, height: width === 375 ? 812 : 900 });
    try {
      const m = await page.evaluate(() => {
        const navLinks = [...document.querySelectorAll<HTMLElement>(".sections a")];
        const bar = document.querySelector<HTMLElement>(".bar")!.getBoundingClientRect();
        const btn = document.querySelector<HTMLElement>("#offersBody tr button.add-btn")!.getBoundingClientRect();
        const wrap = document.querySelector<HTMLElement>(".table-wrap")!;
        const rate = document.getElementById("ratePill")!;
        const results = document.getElementById("resultsCount")!;
        const kp = document.querySelector<HTMLElement>(".kp-card")!.getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          bodyOverflow: document.body.scrollWidth - window.innerWidth,
          barHeight: bar.height,
          nav: navLinks.map((a) => {
            const r = a.getBoundingClientRect();
            return {
              text: (a.textContent || "").trim(),
              left: r.left,
              right: r.right,
              width: r.width,
              clipped: a.scrollWidth > a.clientWidth + 1
            };
          }),
          btn: { left: btn.left, right: btn.right, width: btn.width, height: btn.height },
          tableScrollsInside: wrap.scrollWidth > wrap.clientWidth,
          rateText: rate.textContent || "",
          rateClipped: rate.scrollWidth > rate.clientWidth + 1,
          resultsClipped: results.scrollWidth > results.clientWidth + 1,
          kpLeft: kp.left,
          kpRight: kp.right,
          tableRight: wrap.getBoundingClientRect().right,
          tableScrolls: wrap.scrollWidth > wrap.clientWidth,
          width: window.innerWidth
        };
      });

      expect(m.overflow, "documentElement.scrollWidth - innerWidth").toBe(0);
      expect(m.bodyOverflow, "body.scrollWidth - innerWidth").toBe(0);

      // Все 9 разделов навигации на месте, не обрезаны и не выходят за экран.
      expect(m.nav.map((l) => l.text)).toEqual([
        "Сегодня", "Радар", "Выручка", "Финансы", "Фин. отчёты", "Планы", "Рынок", "Конкуренты", "Поставщики"
      ]);
      for (const link of m.nav) {
        expect(link.width, `${link.text}: ширина`).toBeGreaterThan(0);
        expect(link.clipped, `${link.text}: обрезан`).toBe(false);
        expect(link.left, `${link.text}: левая граница`).toBeGreaterThanOrEqual(-1);
        expect(link.right, `${link.text}: правая граница`).toBeLessThanOrEqual(width + 1);
      }

      // Подпись курса: значение 460 ₸/$ + источник + дата файла прайса + «уточнить».
      expect(m.rateText).toContain("Курс 460 ₸/$");
      expect(m.rateText).toContain("курс прайса поставщика");
      expect(m.rateText).toContain("VS Trade");
      expect(m.rateText).toContain("файл прайса от 08.12.2026");
      expect(m.rateText).toContain("уточнить");
      expect(m.rateText).not.toContain("450");
      expect(m.rateClipped, "подпись курса не обрезана").toBe(false);
      expect(m.resultsClipped, "счётчик результатов не обрезан").toBe(false);

      // «+ В КП» видна в экране, таблица листается внутри .table-wrap.
      expect(m.btn.width).toBeGreaterThan(0);
      expect(m.btn.height).toBeGreaterThanOrEqual(32);
      expect(m.btn.left).toBeGreaterThanOrEqual(0);
      expect(m.btn.right).toBeLessThanOrEqual(width + 1);
      expect(m.tableRight).toBeLessThanOrEqual(width + 1);
      // На узком экране таблица не вылезает за страницу, а листается внутри .table-wrap.
      if (width === 375) expect(m.tableScrolls).toBe(true);

      // Карточка КП доступна в пределах экрана.
      expect(m.kpLeft).toBeGreaterThanOrEqual(-1);
      expect(m.kpRight).toBeLessThanOrEqual(width + 1);

      // Шапка компактная: на 375 — не выше ~130px (2 строки nav).
      if (width === 375) expect(m.barHeight).toBeLessThanOrEqual(130);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("375: тач-таргеты ≥32px, «+ В КП» добавляет позицию в КП (#kpItems, #sumSell), корзина доступна", async () => {
    const { page, errors } = await openSuppliers({ width: 375, height: 812 });
    try {
      const before = await page.evaluate(() => {
        const h = (sel: string) => document.querySelector<HTMLElement>(sel)?.getBoundingClientRect().height ?? 0;
        const w = (sel: string) => document.querySelector<HTMLElement>(sel)?.getBoundingClientRect().width ?? 0;
        const pill = document.querySelector<HTMLElement>(".cat-pill")!;
        const add = document.querySelector<HTMLElement>("#offersBody tr button.add-btn")!;
        return {
          addH: add.getBoundingClientRect().height,
          addW: add.getBoundingClientRect().width,
          pillH: pill.getBoundingClientRect().height,
          pillW: pill.getBoundingClientRect().width,
          sortH: h("#sortSelect"),
          supplierH: h("#supplierFilter"),
          presetH: h(".preset-btn"),
          presetW: w(".preset-btn"),
          searchBoxH: h(".search-box"),
          dealH: h("#dealIdInput"),
          sendH: h("#sendDealBtn"),
          copyH: h("#copyListBtn")
        };
      });
      expect(before.addH).toBeGreaterThanOrEqual(32);
      expect(before.addW).toBeGreaterThanOrEqual(32);
      expect(before.pillH).toBeGreaterThanOrEqual(32);
      expect(before.pillW).toBeGreaterThanOrEqual(32);
      expect(before.sortH).toBeGreaterThanOrEqual(32);
      expect(before.supplierH).toBeGreaterThanOrEqual(32);
      expect(before.presetH).toBeGreaterThanOrEqual(32);
      expect(before.presetW).toBeGreaterThanOrEqual(32);
      expect(before.searchBoxH).toBeGreaterThanOrEqual(32);
      expect(before.dealH).toBeGreaterThanOrEqual(32);
      expect(before.sendH).toBeGreaterThanOrEqual(32);
      expect(before.copyH).toBeGreaterThanOrEqual(32);

      // Добавляем позицию 289 000 ₸ с наценкой +20% → 346 800 ₸.
      await page.locator("#offersBody tr", { hasText: "Model Z15" }).locator("button.add-btn").click();
      await page.waitForTimeout(80);
      const after = await page.evaluate(() => {
        const item = document.querySelector<HTMLElement>(".kp-item")!;
        const rm = document.querySelector<HTMLElement>(".rm-btn")!;
        const clear = document.querySelector<HTMLElement>("#clearCartBtn")!;
        const copy = document.querySelector<HTMLElement>("#copyListBtn")!;
        const kp = document.querySelector<HTMLElement>(".kp-card")!.getBoundingClientRect();
        const rmRect = rm.getBoundingClientRect();
        const clearRect = clear.getBoundingClientRect();
        const copyRect = copy.getBoundingClientRect();
        return {
          kpHtml: document.getElementById("kpItems")!.innerText,
          sumSell: document.getElementById("sumSell")!.innerText,
          kpCount: document.getElementById("kpCount")!.textContent,
          sumMargin: document.getElementById("sumMargin")!.innerText,
          kpRight: kp.right,
          rm: { h: rmRect.height, w: rmRect.width },
          clear: { h: clearRect.height, w: clearRect.width },
          copyH: copyRect.height,
          itemWidth: item.getBoundingClientRect().width,
          overflow: document.documentElement.scrollWidth - window.innerWidth
        };
      });

      expect(norm(after.kpHtml)).toContain("Model Z15 i5-1235U / 16GB / 512GB");
      expect(norm(after.kpHtml)).toContain("Закуп 289 000 ₸");
      expect(norm(after.sumSell)).toBe("346 800 ₸");
      expect(after.kpCount).toBe("1");
      expect(norm(after.sumMargin)).toContain("57 800 ₸ (+20%)");
      expect(after.kpRight).toBeLessThanOrEqual(376);
      expect(after.rm.h).toBeGreaterThanOrEqual(32);
      expect(after.rm.w).toBeGreaterThanOrEqual(32);
      expect(after.clear.h).toBeGreaterThanOrEqual(32);
      expect(after.clear.w).toBeGreaterThanOrEqual(32);
      expect(after.copyH).toBeGreaterThanOrEqual(32);
      expect(after.itemWidth).toBeGreaterThan(0);
      expect(after.overflow).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("старый suppliers.json без источника/даты: подпись «источник не указан · без даты, уточнить», 460 не подменяется", async () => {
    const { page, errors } = await openSuppliers({ width: 1440, height: 900 }, "/legacy/suppliers.html");
    try {
      const rateText = norm(await page.locator("#ratePill").innerText());
      expect(rateText).toBe("Курс 460 ₸/$ · источник не указан · без даты, уточнить");
      expect(rateText).not.toContain("450");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it.each([1440, 375])("focus-visible (%i): Tab-фокус даёт видимый outline/box-shadow, отличный от нефокусированного", async (width) => {
    const { page, errors } = await openSuppliers({ width, height: width === 375 ? 812 : 900 });
    try {
      // Первый Tab с клавиатуры — фокус на skip-link (тёмная плашка с белым outline).
      await page.keyboard.press("Tab");
      const skip = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const cs = getComputedStyle(el);
        return {
          cls: el.className,
          outlineStyle: cs.outlineStyle,
          outlineWidth: parseFloat(cs.outlineWidth),
          matchesFocusVisible: el.matches(":focus-visible")
        };
      });
      expect(skip.cls).toContain("skip-link");
      expect(skip.matchesFocusVisible).toBe(true);
      expect(skip.outlineStyle).not.toBe("none");
      expect(skip.outlineWidth).toBeGreaterThanOrEqual(2);

      // Добавляем позицию, чтобы появились кнопки корзины (удалить/очистить).
      await page.locator("#offersBody tr button.add-btn").first().click();
      await page.waitForTimeout(60);
      // Возвращаем клавиатурный режим ввода (после клика мышью Chromium считает ввод указательным).
      await page.keyboard.press("Tab");

      // Режим ввода — клавиатура: каждый интерактивный элемент получает :focus-visible.
      const targets = [
        ".add-btn",
        ".cat-pill",
        "#sortSelect",
        "#supplierFilter",
        "#searchInput",
        ".preset-btn",
        ".rm-btn",
        "#clearCartBtn",
        "#copyListBtn",
        "#dealIdInput",
        ".feeds-details summary"
      ];
      for (const selector of targets) {
        const res = await page.evaluate((sel) => {
          const el = document.querySelector<HTMLElement>(sel);
          if (!el) return { missing: true } as const;
          el.focus();
          const cs = getComputedStyle(el);
          return {
            missing: false as const,
            focused: document.activeElement === el,
            matchesFocusVisible: el.matches(":focus-visible"),
            outlineStyle: cs.outlineStyle,
            outlineWidth: parseFloat(cs.outlineWidth),
            boxShadow: cs.boxShadow
          };
        }, selector);
        expect(res.missing, selector).toBe(false);
        if (res.missing) continue;
        expect(res.focused, `${selector}: фокус установлен`).toBe(true);
        expect(res.matchesFocusVisible, `${selector}: :focus-visible`).toBe(true);
        const hasOutline = res.outlineStyle !== "none" && res.outlineWidth >= 2;
        const hasShadow = res.boxShadow !== "none" && res.boxShadow !== "";
        expect(hasOutline || hasShadow, `${selector}: видимый focus-стиль`).toBe(true);
      }

      // Реальное Tab-перемещение: фокус уходит с одного элемента на другой и остаётся видимым.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.locator("#searchInput").focus();
      await page.keyboard.press("Tab");
      const tabbed = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const cs = getComputedStyle(el);
        return {
          id: el.id,
          matchesFocusVisible: el.matches(":focus-visible"),
          outlineStyle: cs.outlineStyle,
          outlineWidth: parseFloat(cs.outlineWidth),
          boxShadow: cs.boxShadow
        };
      });
      expect(tabbed.id).toBe("supplierFilter");
      expect(tabbed.matchesFocusVisible).toBe(true);
      expect(tabbed.outlineStyle !== "none" && tabbed.outlineWidth >= 2).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
