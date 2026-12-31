import fs from "node:fs";
import http from "node:http";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { calculateMonthForecast } from "../../src/bitrix/salesPult/pace.js";
import { buildPlansMonitorView, isTrulyPublishedPlan, resolvePlanLifecycleStage } from "../../src/bitrix/salesPult/plans/aggregate.js";
import type { NormalizedPlanDeal, PlanLotSummary, PlanOutcome } from "../../src/bitrix/salesPult/plans/types.js";
import { attachRegisterContracts } from "../../src/bitrix/salesPult/contracts.js";
import { buildRegisterView } from "../../src/bitrix/salesPult/register/buildView.js";
import {
  renderFinanceHtml,
  renderFinReportsHtml,
  renderPultHtml,
  renderRegisterHtml,
  type RegisterPagePayload,
  type SalesPultPayload
} from "../../src/bitrix/salesPult/site.js";
import { buildManagerVariant, renderManagerVariant } from "../../src/bitrix/salesPult/variants/manager.js";
import { renderSuppliersHtml } from "../../src/bitrix/suppliers/renderPage.js";
import type { SuppliersCatalogPayload } from "../../src/bitrix/suppliers/types.js";
import { financeSnapshot, parseFinanceWorkbook } from "../../src/bitrix/salesPult/finance/parseReport.js";
import { parseOpiuExcelAll } from "../../src/bitrix/salesPult/finance/parseOpiu.js";
import { financeWorkbook } from "../fixtures/sales-pult/financeWorkbook.js";
import { opiuConsolidatedWorkbookBuffer } from "../fixtures/sales-pult/opiuAndRealizationWorkbooks.js";
import { fixture } from "../fixtures/sales-pult/contracts.js";
import { radarMissedView } from "../fixtures/sales-pult/radarMissed.js";

vi.setConfig({ testTimeout: 30_000 });

const norm = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
const stripScripts = (html: string) => html.replace(/<script[\s\S]*?<\/script>/gi, "");

describe("W1-K: pace.ts — daysLeftEff и need (golden)", () => {
  it("daysLeft = 1.16 → округление вверх до 2 дней, need = left / 2", () => {
    const r = calculateMonthForecast(104, 0, 19.84, 21);
    expect(r.daysLeft).toBeCloseTo(1.16, 6);
    expect(r.need).toBeCloseTo(52, 6);
    expect(r.verdict).toContain("52");
  });

  it("daysLeft = 0.2 → минимум 1 рабочий день, need = left, вердикт про 1 день", () => {
    const r = calculateMonthForecast(100, 90, 20.8, 21);
    expect(r.daysLeft).toBeCloseTo(0.2, 6);
    expect(r.need).toBeCloseTo(10, 6);
    expect(r.verdict).toContain("10 договоров");
    expect(r.verdict).toContain("1 рабочий день");
  });

  it("daysLeft = 0 → need не 0 и конечное число", () => {
    const r = calculateMonthForecast(10, 4, 21, 21);
    expect(r.daysLeft).toBe(0);
    expect(r.need).toBe(6);
    expect(Number.isFinite(r.need)).toBe(true);
    expect(r.verdict).toContain("Рабочие дни месяца закончились");
  });

  it("daysLeft = 4.01 → ceil 5, need = left / 5", () => {
    const r = calculateMonthForecast(200, 10, 16.99, 21);
    expect(r.daysLeft).toBeCloseTo(4.01, 6);
    expect(r.need).toBeCloseTo(38, 6);
    expect(r.verdict).toContain("5 рабочих дней");
  });

  it("месяц только начался: стартовый темп = left / daysLeftEff", () => {
    const r = calculateMonthForecast(100, 2, 0.5, 21);
    expect(r.hasForecast).toBe(false);
    expect(r.daysLeft).toBeCloseTo(20.5, 6);
    expect(r.need).toBeCloseTo(98 / 21, 6);
    expect(r.verdict).toContain("нужно 4,7");
  });
});

describe("W1-K: Планы — опубликованная база, черновики и lifecycle", () => {
  function planDeals(): NormalizedPlanDeal[] {
    const deals: NormalizedPlanDeal[] = [];
    const add = (
      group: "ИП" | "КТ", month: string, outcome: PlanOutcome, count: number, sum: number,
      extra: Partial<NormalizedPlanDeal> = {}
    ) => {
      for (let i = 0; i < count; i++) deals.push({
        id: String(deals.length + 1), group, month, managerId: "Альфа", managerName: "Вымышленный Альфа",
        sum, qty: 1, price: sum, customerName: "Выдуманная школа", customerBin: "000000000000",
        itemName: "Тестовый товар", truCode: "", kind: "Тестовый вид", method: "Тестовый способ",
        portalStatus: "Опубликован", dateCreate: "2026-11-01", isOpen: false,
        isNewStage: false, outcomeCategory: outcome, outcomeKey: outcome,
        isWonCrm: false, isLostCrm: false, dealUrl: "https://example.invalid/deal",
        planUrl: "https://example.invalid/plan", planNumber: "123",
        ...extra
      });
    };
    add("ИП", "2026-11", "won", 3, 10e6, { portalStatus: "Договор действует" });
    add("ИП", "2026-11", "lost", 4, 5e6, { portalStatus: "Закупка не состоялась" });
    add("ИП", "2026-11", "published", 6, 17.8e6, { outcomeKey: "published:lot", lotRefs: ["lot-1"] });
    add("ИП", "2026-11", "published", 5, 9.26e6, { outcomeKey: "published:free" });
    add("ИП", "2026-11", "published", 1, 5.8e6, { outcomeKey: "contract-draft:1", portalStatus: "Проект договора" });
    add("ИП", "2026-12", "open", 1, 1e6, { portalStatus: "Новая", outcomeKey: "", isOpen: true });
    add("КТ", "2026-11", "published", 4, 13.95e6, { outcomeKey: "published:kt" });
    return deals;
  }

  it("isTrulyPublishedPlan отсекает черновики «Проект договора» и не-опубликованные стадии", () => {
    // Ключ робота `published:` — план реально выходил на портал.
    expect(isTrulyPublishedPlan({ outcomeCategory: "published", outcomeKey: "published:lot", portalStatus: "Опубликован" })).toBe(true);
    expect(isTrulyPublishedPlan({ outcomeCategory: "published", outcomeKey: "published:опубликован", portalStatus: "Договор действует" })).toBe(true);
    // Черновик «Проект договора» — и по ключу, и по статусу без ключа.
    expect(isTrulyPublishedPlan({ outcomeCategory: "published", outcomeKey: "contract-draft:1", portalStatus: "Проект договора" })).toBe(false);
    expect(isTrulyPublishedPlan({ outcomeCategory: "published", outcomeKey: "", portalStatus: "Проект договора" })).toBe(false);
    expect(isTrulyPublishedPlan({ outcomeCategory: "published", outcomeKey: "", portalStatus: "Договор действует" })).toBe(false);
    expect(isTrulyPublishedPlan({ outcomeCategory: "published", outcomeKey: "", portalStatus: "Опубликован" })).toBe(true);
    expect(isTrulyPublishedPlan({ outcomeCategory: "open", outcomeKey: "published:x", portalStatus: "Опубликован" })).toBe(false);
  });

  it("publishedCount = вышли в лот + без лота; черновик 5,8 млн не входит в опубликованное", () => {
    const plans = buildPlansMonitorView(planDeals(), { asOfDate: "2026-11-10" });
    for (const part of [plans.ip!, plans.kt!]) {
      for (const slice of [part.total, ...Object.values(part.monthViews).map((v) => v.total)]) {
        const pubWithLot = (slice.publishedCount || 0) - (slice.publishedWithoutLotCount || 0);
        expect(slice.withLotCount).toBe(pubWithLot);
        expect((slice.publishedSum || 0) - (slice.publishedWithoutLotSum || 0)).toBeCloseTo(slice.withLotSum || 0, 6);
      }
    }
    expect(plans.ip!.monthViews["2026-11"].total).toMatchObject({
      publishedSum: 153.1e6, publishedCount: 11, withLotCount: 6, withLotSum: 106.8e6,
      publishedWithoutLotCount: 5, publishedWithoutLotSum: 46.3e6
    });
    expect(plans.ip!.total.publishedSum).toBeCloseTo(153.1e6, 6);
    expect(plans.kt!.total).toMatchObject({
      publishedSum: 55.8e6, publishedCount: 4, withLotCount: 0, publishedWithoutLotCount: 4
    });
  });

  it("resolvePlanLifecycleStage: активный/истёкший/закрытый лот, опубликован без лота, черновик", () => {
    const base: PlanLotSummary = {
      lotNumber: "51004", lotUrl: "https://example.invalid/lot/51004", status: "Приём заявок",
      endAt: "2026-11-20T18:00:00+05:00", isConsolidated: false, inRadar: true
    };
    const published = { outcomeCategory: "published" as const, outcomeKey: "published:lot", portalStatus: "Опубликован" };
    expect(resolvePlanLifecycleStage({ ...published, lotRefs: ["51004"] }, { "51004": { ...base, isActive: true } })).toBe("lot-active");
    expect(resolvePlanLifecycleStage({ ...published, lotRefs: ["51004"] }, { "51004": { ...base, isExpired: true } })).toBe("lot-expired");
    expect(resolvePlanLifecycleStage({ ...published, lotRefs: ["51004"] }, { "51004": base })).toBe("lot-closed");
    expect(resolvePlanLifecycleStage({ ...published, lotRefs: [] })).toBe("published-no-lot");
    expect(resolvePlanLifecycleStage({ outcomeCategory: "published", outcomeKey: "contract-draft:1", portalStatus: "Проект договора", lotRefs: [] })).toBe("plan");
    expect(resolvePlanLifecycleStage({ outcomeCategory: "won", outcomeKey: "won:x", portalStatus: "Договор действует", lotRefs: [] })).toBe("won");
  });
});

describe("W1-K: total = own + partner (партнёрские в договорах, но не в выручке)", () => {
  it("договоры = свои + партнёрские; выручка без партнёрских; Σ по менеджерам сходится с итогом", () => {
    const base = fixture();
    base.payload.asOfDate = "2026-10-29";
    attachRegisterContracts(base.payload, base.register, base.deals, base.aliases);
    const withoutPartner = structuredClone(base.payload.contractSource!);

    const pf = fixture([{ id: "d4", title: "Каппа", amount: 2000000, assignedById: "s", stageSemanticId: "S" }]);
    pf.payload.asOfDate = "2026-10-29";
    const partnerRegister = buildRegisterView({
      fileName: "ОП тест.xlsx", asOf: "2026-10-28", month: "2026-10",
      rows: [...pf.rows, { ...pf.rows[0], customer: "Каппа", sale: 2000000, partner: true }],
      plans: { Алия: 1000, Борис: 1000, B2B: 500 }, missing: [], extraDealsCount: 0
    });
    attachRegisterContracts(pf.payload, partnerRegister, pf.deals, pf.aliases);
    const src = pf.payload.contractSource!;

    expect(src.partnerContracts).toBe(1);
    expect(src.partnerAmount).toBe(2000000);
    expect(src.fact).toBe((withoutPartner.fact || 0) + 1);
    expect((src.fact || 0) - (src.partnerContracts || 0)).toBe(withoutPartner.fact);
    expect(src.amount).toBe(withoutPartner.amount);
    expect((src.byManager || []).reduce((s, m) => s + m.contracts, 0)).toBe(src.fact);
    expect((src.byManager || []).reduce((s, m) => s + m.sale, 0)).toBe(src.amount);
  });
});

describe("W1-K: HTML-гигиена всех 5 страниц", () => {
  const hygiene = (html: string) => {
    const skip = /<a class="skip-link" href="#([^"]+)"/.exec(html);
    const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html);
    return {
      h1Count: (html.match(/<h1[\s>]/g) || []).length,
      h1Text: norm(h1?.[1]),
      noscript: /<noscript>/.test(html),
      favicon: /<link rel="icon" href="data:image\/svg\+xml/.test(html),
      skipId: skip?.[1] || "",
      skipTarget: Boolean(skip && new RegExp(`id="${skip[1]}"`).test(html)),
      skipBeforeHeader: Boolean(skip && skip.index < html.indexOf("<header")),
      print: /@media print/.test(html)
    };
  };

  it("pult / reg / fin / fin-reports / suppliers: h1, noscript, favicon, skip-link, @media print", async () => {
    const midday = JSON.parse(fs.readFileSync("tests/fixtures/sales-pult/midday.json", "utf8")) as SalesPultPayload;
    const f = fixture();
    f.payload.asOfDate = "2026-10-29";
    attachRegisterContracts(f.payload, f.register, f.deals, f.aliases);
    const regPayload: RegisterPagePayload = {
      asOfDate: f.payload.asOfDate, generatedAt: f.payload.generatedAt, portal: f.payload.portal,
      register: f.register, reconciliation: f.payload.contractSource?.reconciliation
    };
    const report = parseFinanceWorkbook(financeWorkbook());
    const finPayload = {
      asOfDate: "2026-11-17", generatedAt: "2026-11-17 12:15 (UTC+5)",
      finance: { report, file: { id: "7", name: "Ежедневный отчет.xlsx", uploadedAt: "2026-11-17T06:58:16Z" }, snapshots: [financeSnapshot(report)] }
    };
    const reports = await parseOpiuExcelAll(await opiuConsolidatedWorkbookBuffer());
    const frPayload = {
      asOfDate: "2026-12-03", generatedAt: "2026-12-03 17:00",
      opiu: { report: reports[0], reports, file: { id: "1", name: "ФО Группа.xlsx", uploadedAt: "2026-12-03T17:00:00+05:00" } }
    };
    const suppliersPayload: SuppliersCatalogPayload = {
      generatedAt: "2026-12-20T10:00:00.000Z", asOfDate: "2026-12-20", usdKztRate: 460, totalOffers: 2,
      countsByCategory: { pc: 0, monoblock: 0, laptop: 2, components: 0, panel: 0, printer: 0 },
      feeds: [{ supplier: "Pulser", supplierKey: "pulser", fileName: "Pulser.xls", updatedAt: "2026-12-20T09:00:00.000Z", offerCount: 2, skippedRows: 0, status: "ok" }],
      offers: [
        { id: "pulser:209901", supplier: "Pulser", supplierKey: "pulser", category: "laptop", sku: "209901", name: "Model Z15 i5-1235U / 16GB / 512GB", priceKzt: 289000, stockQty: null, stockLabel: "в наличии" },
        { id: "pulser:209902", supplier: "Pulser", supplierKey: "pulser", category: "laptop", sku: "209902", name: "Model Z17 i7 / 16GB / 1TB", priceKzt: 349000, stockQty: 5, stockLabel: "5 шт" }
      ]
    };
    const pages: Array<[string, string, string]> = [
      ["pult", renderPultHtml(midday), "Пульт продаж F3"],
      ["reg", renderRegisterHtml(regPayload), "Реестр ОП"],
      ["fin", renderFinanceHtml(finPayload), "Финансы"],
      ["fin-reports", renderFinReportsHtml(frPayload), "Фин. отчёты"],
      ["suppliers", renderSuppliersHtml(suppliersPayload), "Склады поставщиков"]
    ];
    for (const [name, html, expectedH1] of pages) {
      const h = hygiene(html);
      expect(h.h1Count, `${name}: ровно один h1`).toBe(1);
      expect(h.h1Text, `${name}: текст h1`).toBe(expectedH1);
      expect(h.noscript, `${name}: noscript`).toBe(true);
      expect(h.favicon, `${name}: inline SVG favicon`).toBe(true);
      expect(h.skipId, `${name}: skip-link`).not.toBe("");
      expect(h.skipTarget, `${name}: цель skip-link существует`).toBe(true);
      expect(h.skipBeforeHeader, `${name}: skip-link до шапки`).toBe(true);
      expect(h.print, `${name}: @media print`).toBe(true);
    }
    const pultHtml = pages[0][1];
    expect(pultHtml).toMatch(/<h1 class="sr-only">Пульт продаж F3<\/h1>/);
    expect(pultHtml).toMatch(/<main[^>]*id="top"[^>]*tabindex="-1"|<main[^>]*tabindex="-1"[^>]*id="top"/);
  });
});

describe("W1-K: браузерные сторожа (менеджер, диплинки, reload, поставщики, ОПиУ)", () => {
  let browser: Browser;
  let server: http.Server;
  let baseUrl = "";
  const routes = new Map<string, { body: string; type: string }>();

  function sample() {
    const f = fixture();
    f.payload.asOfDate = "2026-10-29";
    f.payload.generatedAt = "2026-10-29 14:30 (UTC+5)";
    attachRegisterContracts(f.payload, f.register, f.deals, f.aliases);
    f.payload.radar = radarMissedView();
    const reg: RegisterPagePayload = {
      asOfDate: f.payload.asOfDate, generatedAt: f.payload.generatedAt, portal: f.payload.portal,
      register: f.register, reconciliation: f.payload.contractSource?.reconciliation
    };
    return { payload: f.payload, reg, aliases: f.aliases };
  }

  beforeAll(async () => {
    const s = sample();
    routes.set("/index.html", { body: renderPultHtml(s.payload), type: "text/html; charset=utf-8" });

    const manager = buildManagerVariant({
      pult: structuredClone(s.payload), reg: s.reg, planDeals: [], managerId: "s", aliases: s.aliases
    })!;
    const managerHtml = renderManagerVariant(manager);
    routes.set("/manager.html", { body: managerHtml.detail, type: "text/html; charset=utf-8" });
    routes.set("/manager-hunter.html", { body: managerHtml.index, type: "text/html; charset=utf-8" });
    routes.set("/manager-reg.html", { body: managerHtml.reg, type: "text/html; charset=utf-8" });

    const suppliersPayload: SuppliersCatalogPayload = {
      generatedAt: "2026-12-20T10:00:00.000Z", asOfDate: "2026-12-20", usdKztRate: 460, totalOffers: 2,
      countsByCategory: { pc: 0, monoblock: 0, laptop: 2, components: 0, panel: 0, printer: 0 },
      feeds: [{ supplier: "Pulser", supplierKey: "pulser", fileName: "Pulser.xls", updatedAt: "2026-12-20T09:00:00.000Z", offerCount: 2, skippedRows: 0, status: "ok" }],
      offers: [
        { id: "pulser:209901", supplier: "Pulser", supplierKey: "pulser", category: "laptop", sku: "209901", name: "Model Z15 i5-1235U / 16GB / 512GB", priceKzt: 289000, stockQty: null, stockLabel: "в наличии" },
        { id: "pulser:209902", supplier: "Pulser", supplierKey: "pulser", category: "laptop", sku: "209902", name: "Model Z17 i7 / 16GB / 1TB", priceKzt: 349000, stockQty: 5, stockLabel: "5 шт" }
      ]
    };
    routes.set("/suppliers.html", { body: renderSuppliersHtml(suppliersPayload), type: "text/html; charset=utf-8" });
    routes.set("/suppliers.json", { body: JSON.stringify(suppliersPayload), type: "application/json; charset=utf-8" });

    const reports = await parseOpiuExcelAll(await opiuConsolidatedWorkbookBuffer());
    routes.set("/fin-reports.html", {
      body: renderFinReportsHtml({
        asOfDate: "2026-12-03", generatedAt: "2026-12-03 17:00",
        opiu: { report: reports[0], reports, file: { id: "1", name: "ФО Группа.xlsx", uploadedAt: "2026-12-03T17:00:00+05:00" } }
      }),
      type: "text/html; charset=utf-8"
    });

    server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      const route = routes.get(reqUrl.pathname === "/" ? "/index.html" : reqUrl.pathname);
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

  it("W1-E: manager-вариант без fin/competitors-ссылок и немых тупиков; данные отдела сохранены", async () => {
    const html = routes.get("/manager.html")!.body;
    const markup = stripScripts(html);
    expect(markup).not.toContain('href="./fin.html"');
    expect(markup).not.toContain('href="./fin-reports.html"');
    expect(markup).not.toMatch(/#competitors-(ip|kt)/);
    expect(markup).not.toContain('id="tab-competitors-');
    const payload = JSON.parse(/const PAYLOAD = (.*?);\s*const VIEW/s.exec(html)![1]) as {
      viewer?: { kind?: string }; groups?: unknown[]; contractSource?: { byManager?: unknown[] }; plans?: unknown; market?: unknown;
    };
    expect(payload.viewer?.kind).toBe("manager");
    expect((payload.groups || []).length).toBeGreaterThan(0);
    expect((payload.contractSource?.byManager || []).length).toBeGreaterThan(0);

    const regHtml = stripScripts(routes.get("/manager-reg.html")!.body);
    expect(regHtml).not.toMatch(/href="\.\/fin(-reports)?\.html"/);
    expect(regHtml).not.toMatch(/#competitors-(ip|kt)/);
    expect(regHtml).toContain('href="./suppliers.html"');

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      for (const hash of ["#competitors-ip", "#fin", "#foo", "#competitors-kt"]) {
        await page.goto(`${baseUrl}/manager.html${hash}`);
        await page.waitForTimeout(100);
        expect(new URL(page.url()).hash, hash).toBe("#pult/2026-10");
        expect(await page.locator("#tab-pult").getAttribute("class")).toContain("on");
        expect(await page.locator('.sections a[data-t="competitors"], .sections a[href*="competitors"]').count()).toBe(0);
        expect(await page.locator('.sections a[href="./fin.html"], .sections a[href="./fin-reports.html"]').count()).toBe(0);
      }
      expect(norm(await page.locator(".dept-eyebrow").first().textContent())).toMatch(/^Отдел · \d+ менеджер/);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("W1-A: диплинки #radar-ip?f=today и #radar-kt?f=48h включают нужный фильтр, ручной переход оставляет чистый hash", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await page.goto(`${baseUrl}/index.html#radar-ip?f=today`);
      await page.waitForTimeout(150);
      expect(await page.locator('#tab-radar-ip [data-radar-time="today"]').getAttribute("aria-pressed")).toBe("true");
      expect(await page.locator('#tab-radar-ip [data-radar-time="48h"]').getAttribute("aria-pressed")).not.toBe("true");

      await page.goto(`${baseUrl}/index.html#radar-kt?f=48h`);
      await page.waitForTimeout(150);
      expect(await page.locator('#tab-radar-kt [data-radar-time="48h"]').getAttribute("aria-pressed")).toBe("true");
      expect(await page.locator('#tab-radar-kt [data-radar-time="today"]').getAttribute("aria-pressed")).not.toBe("true");

      await page.locator('.sections [data-t="radar"]').click();
      await page.waitForTimeout(80);
      expect(new URL(page.url()).hash).toBe("#radar-kt");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("W1-F: исходник без безусловного reload; в фоне нет цикла перезагрузок, обновление при возврате после >10 мин, фокус и модалка блокируют", async () => {
    const src = fs.readFileSync("src/bitrix/salesPult/page/pult.client.js", "utf8");
    expect(src).not.toMatch(/^\s*setTimeout\(\(\) => location\.reload\(\), 15 \* 60 \* 1000\);\s*$/m);
    expect(src).toContain("AUTO_REFRESH_IDLE_MS = 10 * 60 * 1000");
    expect(fs.readFileSync("src/bitrix/salesPult/page/pult.html", "utf8")).toContain('id="refreshBtn"');

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    let loads = 0;
    page.on("load", () => { loads++; });
    try {
      await page.clock.install({ time: new Date("2026-10-29T10:00:00+05:00") });
      await page.goto(`${baseUrl}/index.html#pult`);
      await page.waitForTimeout(120);
      expect(loads).toBe(1);

      // Скрытая вкладка: ни через 60 сек, ни через 11 минут в фоне НЕ перезагружается (нет бесконечного цикла).
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.clock.fastForward(60 * 1000);
      await page.waitForTimeout(200);
      expect(loads).toBe(1);

      await page.clock.fastForward(11 * 60 * 1000);
      await page.waitForTimeout(200);
      expect(loads).toBe(1);

      // Возвращение на вкладку после >10 мин — одно чистое обновление в активной вкладке.
      await Promise.all([
        page.waitForEvent("load"),
        page.evaluate(() => {
          Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
          document.dispatchEvent(new Event("visibilitychange"));
        })
      ]);
      expect(loads).toBe(2);

      // Сразу после перезагрузки скрытие на 2 минуты и возвращение не перезагружает повторно.
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.clock.fastForward(2 * 60 * 1000);
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.waitForTimeout(200);
      expect(loads).toBe(2);

      // Фокус в поле/селекте: > 10 минут — перезагрузки нет.
      await page.locator("#monthSelect").focus();
      await page.clock.fastForward(11 * 60 * 1000);
      await page.waitForTimeout(120);
      expect(loads).toBe(2);

      // Фокус убран — на ближайшем тике простой > 10 мин даёт перезагрузку.
      await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
      await Promise.all([
        page.waitForEvent("load"),
        page.clock.fastForward(60 * 1000)
      ]);
      expect(loads).toBe(3);

      // Открытая модалка поиска блокирует автообновление.
      const beforeModal = loads;
      await page.locator("#searchBtn").click();
      await page.waitForTimeout(80);
      expect(await page.evaluate(() => Boolean(document.querySelector("dialog[open]")))).toBe(true);
      await page.clock.fastForward(11 * 60 * 1000);
      await page.waitForTimeout(120);
      expect(loads).toBe(beforeModal);
      await page.keyboard.press("Escape");

      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("W1-G/I: Поставщики на 375 — без оверфлоу страницы, «+ В КП» кликабельна, подписи честные", async () => {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await page.goto(`${baseUrl}/suppliers.html`);
      await page.locator("#offersBody tr button.add-btn").first().waitFor();
      const metrics = await page.evaluate(() => {
        const btn = document.querySelector("#offersBody tr button.add-btn") as HTMLElement | null;
        const wrap = document.querySelector(".table-wrap") as HTMLElement | null;
        const r = btn?.getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth - innerWidth,
          btn: r ? { left: r.left, right: r.right, width: r.width } : null,
          tableScrollsInside: wrap ? wrap.scrollWidth > wrap.clientWidth : false,
          text: document.body.textContent || ""
        };
      });
      expect(metrics.overflow).toBe(0);
      expect(metrics.btn).not.toBeNull();
      expect(metrics.btn!.width).toBeGreaterThan(0);
      expect(metrics.btn!.left).toBeGreaterThanOrEqual(0);
      expect(metrics.tableScrollsInside).toBe(true);
      expect(metrics.text).toContain("Наценка к закупке");
      expect(metrics.text).toContain("цена с НДС 16% — уточнить");
      expect(metrics.text).toContain("кол-во не указано");

      await page.locator("#offersBody tr button.add-btn").first().click();
      await page.waitForTimeout(80);
      expect(norm(await page.locator("#kpItems").innerText())).not.toContain("Нажмите");
      const sumSell = norm(await page.locator("#sumSell").innerText());
      expect(sumSell).toContain("₸");
      expect(sumSell).not.toBe("0 ₸");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("W1-H: sticky-заголовок ОПиУ ниже .bar на 1440 и статичен на ≤900px", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await page.goto(`${baseUrl}/fin-reports.html`);
      const toggles = page.locator("#fr-opiu button[data-sec-toggle]");
      const count = await toggles.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i++) await toggles.nth(i).click();
      const g = await page.evaluate(() => {
        const table = document.querySelector("#fr-opiu .fr-table")!;
        const tableAbsTop = table.getBoundingClientRect().top + scrollY;
        scrollTo(0, Math.min(document.documentElement.scrollHeight - innerHeight, Math.round(tableAbsTop + 200)));
        const bar = document.querySelector(".bar")!.getBoundingClientRect();
        const dateline = document.querySelector(".dateline")!.getBoundingClientRect();
        const th = document.querySelector("#fr-opiu thead th")!;
        const cs = getComputedStyle(th);
        const thRect = th.getBoundingClientRect();
        const hit = document.elementFromPoint(thRect.left + 24, thRect.top + thRect.height / 2);
        return {
          scrollY, barBottom: bar.bottom, datelineBottom: dateline.bottom, thTop: thRect.top,
          thPos: cs.position, thZ: Number(cs.zIndex), hitInsideThead: Boolean(hit && hit.closest("thead"))
        };
      });
      expect(g.scrollY).toBeGreaterThan(200);
      expect(g.thPos).toBe("sticky");
      expect(g.thZ).toBeLessThan(19);
      expect(g.thTop).toBeGreaterThanOrEqual(g.barBottom - 0.5);
      expect(g.thTop).toBeGreaterThanOrEqual(g.datelineBottom - 0.75);
      expect(Math.abs(g.thTop - g.datelineBottom)).toBeLessThanOrEqual(1.5);
      expect(g.hitInsideThead).toBe(true);

      for (const width of [768, 375]) {
        await page.setViewportSize({ width, height: 900 });
        const mobile = await page.evaluate(() => ({
          positions: [...document.querySelectorAll("#fr-opiu thead th")].map((t) => getComputedStyle(t).position),
          noOverflow: document.documentElement.scrollWidth <= innerWidth
        }));
        expect(mobile.positions.length).toBeGreaterThan(1);
        expect(mobile.positions.every((p) => p === "static")).toBe(true);
        expect(mobile.noOverflow).toBe(true);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
