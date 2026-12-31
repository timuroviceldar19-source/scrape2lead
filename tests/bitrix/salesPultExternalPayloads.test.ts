import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildPlansMonitorView } from "../../src/bitrix/salesPult/plans/aggregate.js";
import type { NormalizedPlanDeal } from "../../src/bitrix/salesPult/plans/types.js";
import { buildCompetitorsView } from "../../src/kz/competitors/aggregate.js";
import { loadCompetitorsConfig } from "../../src/kz/competitors/config.js";
import type { CompetitorBid, CompetitorLot } from "../../src/kz/competitors/types.js";
import {
  renderPultBundle,
  renderPultHtml,
  renderRegisterHtml,
  safeJson,
  type RegisterPagePayload,
  type SalesPultPayload
} from "../../src/bitrix/salesPult/site.js";
import { deployPultVariants } from "../../scripts/pult-variants.mjs";
import { fixture } from "../fixtures/sales-pult/contracts.js";

vi.setConfig({ testTimeout: 30_000 });

function samplePlanDeals(): NormalizedPlanDeal[] {
  return [
    {
      id: "9001",
      group: "ИП",
      month: "2026-11",
      managerId: "s",
      managerName: "Алия",
      sum: 12_000_000,
      qty: 4,
      price: 3_000_000,
      customerName: "КГУ Школа №1 Тест",
      customerBin: "111111111111",
      itemName: "Панель интерактивная 75",
      truCode: "262013.100.000001",
      kind: "Панель 75″",
      method: "Открытый конкурс",
      portalStatus: "Утвержден",
      dateCreate: "2026-11-01",
      isOpen: true,
      isNewStage: true,
      outcomeCategory: "open",
      outcomeKey: "",
      isWonCrm: false,
      isLostCrm: false,
      dealUrl: "https://example.invalid/crm/deal/details/9001/",
      planUrl: "https://zakup.gov.kz/plan-items/90010001",
      planNumber: "90010001"
    },
    {
      id: "9002",
      group: "ИП",
      month: "2027-03",
      managerId: "s",
      managerName: "Алия",
      sum: 25_000_000,
      qty: 10,
      price: 2_500_000,
      customerName: "НАО Университет 2027 Тест",
      customerBin: "222222222222",
      itemName: "Панель интерактивная 86",
      truCode: "262013.100.000002",
      kind: "Панель 86″",
      method: "Открытый конкурс",
      portalStatus: "Утвержден",
      dateCreate: "2026-12-25",
      isOpen: true,
      isNewStage: false,
      outcomeCategory: "open",
      outcomeKey: "",
      isWonCrm: false,
      isLostCrm: false,
      dealUrl: "https://example.invalid/crm/deal/details/9002/",
      planUrl: "https://zakup.gov.kz/plan-items/90020002",
      planNumber: "90020002"
    }
  ];
}

function sampleCompetitors() {
  const cfg = loadCompetitorsConfig();
  const lot: CompetitorLot = {
    annoId: "1001",
    annoNumber: "1001-1",
    annoName: "Панели интерактивные",
    lotNumber: "LOT-2026-1",
    lotName: "Панель интерактивная 86",
    enstruCode: "262013.100.000002",
    group: "ИП",
    kind: "Панель 86″",
    diagonal: "86",
    cpu: "",
    isCombinedLot: false,
    isKit: false,
    isLatestVersion: true,
    status: "Закупка состоялась",
    startDate: "2026-10-10",
    endDate: "2026-10-20",
    customerBin: "222222222222",
    customerName: "НАО Университет 2027 Тест",
    qty: 5,
    plannedUnitPriceNoVat: 2_600_000,
    plannedSumNoVat: 13_000_000,
    numSubmitted: 2,
    numAdmitted: 2,
    winnerBin: "990011223344",
    winnerName: "ТОО Конкурент Тест",
    winnerIsOurs: "",
    winnerBidUnitPriceNoVat: 2_200_000,
    winnerBidTotalPriceNoVat: 11_000_000,
    winnerDiscountFromPlanPct: 15.4,
    winnerCondDiscountPct: 0,
    secondBin: "123456789012",
    secondName: "ТОО F3",
    failureReason: "",
    lotUrl: "https://example.invalid/lot/1",
    annoUrl: "https://example.invalid/anno/1001",
    protocolUrl: "https://example.invalid/proto/1001",
    techspecUrl: "",
    hasTechspec: false,
    hasItogi: true
  };
  const bid: CompetitorBid = {
    annoId: "1001",
    lotNumber: "LOT-2026-1",
    isLatestLotVersion: true,
    group: "ИП",
    kind: "Панель 86″",
    diagonal: "86",
    cpu: "",
    isCombinedLot: false,
    isKit: false,
    startDate: "2026-10-10",
    lotStatus: "Закупка состоялась",
    plannedQty: 5,
    plannedUnitPriceNoVat: 2_600_000,
    plannedSumNoVat: 13_000_000,
    bidderBin: "990011223344",
    bidderName: "ТОО Конкурент Тест",
    ourCompany: "",
    admittedStatus: "Допущен",
    rejectionShort: "",
    rejectionDetail: "",
    bidUnitPriceNoVat: 2_200_000,
    bidTotalPriceNoVat: 11_000_000,
    discountFromPlanPct: 15.4,
    condDiscountPct: 0,
    otpKtpPct: 0,
    condPriceNoVat: 11_000_000,
    isWinner: true,
    isSecondPlace: false
  };
  return buildCompetitorsView({
    lots: [lot],
    bids: [bid],
    templateMatches: [],
    asOfDate: "2026-12-31",
    updatedAt: "2026-12-31 09:00 (UTC+5)",
    cfg
  });
}

function buildFullPayload(): SalesPultPayload {
  const f = fixture();
  f.payload.asOfDate = "2026-12-31";
  f.payload.generatedAt = "2026-12-31 12:00 (UTC+5)";
  f.payload.plans = buildPlansMonitorView(samplePlanDeals(), { asOfDate: "2026-12-31" });
  f.payload.competitors = sampleCompetitors();
  return f.payload;
}

describe("Pult external payloads & serialization compaction", () => {
  it("safeJson экранирует и </, и HTML-комментарий <!--", () => {
    const out = safeJson({ text: "<!-- <script></script> -->" });
    expect(out).not.toContain("</script>");
    expect(out).not.toContain("<!--");
    expect(JSON.parse(out)).toEqual({ text: "<!-- <script></script> -->" });
  });

  it("renderPultBundle выносит plans и competitors в отдельные JSON и убирает дубликат monthViews.all без мутации входа", () => {
    const payload = buildFullPayload();
    expect(payload.plans?.ip?.monthViews?.all).toBeDefined();
    expect(payload.competitors?.ip?.monthViews?.all).toBeDefined();

    const bundle = renderPultBundle(payload);
    // Входной payload не мутируется
    expect(payload.plans?.ip?.monthViews?.all).toBeDefined();
    expect(payload.competitors?.ip?.monthViews?.all).toBeDefined();

    // В HTML только лёгкие заглушки, тяжёлые строки планов и конкурентов вынесены
    expect(bundle.html).toContain('"externalUrl":"./plans.json"');
    expect(bundle.html).toContain('"externalUrl":"./competitors.json"');
    expect(bundle.html).not.toContain("НАО Университет 2027 Тест");
    expect(bundle.html).not.toContain("ТОО Конкурент Тест");

    // В JSON-файлах нет дубля monthViews.all, а помесячные срезы сохранены
    expect(bundle.plansJson).toBeTruthy();
    expect(bundle.competitorsJson).toBeTruthy();
    const plansObj = JSON.parse(bundle.plansJson!);
    expect(plansObj.ip.monthViews.all).toBeUndefined();
    expect(plansObj.ip.monthViews["2027-03"]).toBeDefined();
    expect(plansObj.ip.openPlans).toHaveLength(2);

    const compObj = JSON.parse(bundle.competitorsJson!);
    expect(compObj.ip.monthViews.all).toBeUndefined();
    expect(compObj.ip.monthViews["2026-10"]).toBeDefined();
    expect(compObj.ip.competitors[0].name).toBe("ТОО Конкурент Тест");
  });

  it("deployPultVariants раскладывает plans.json и competitors.json для all, rop и rto, но НЕ competitors.json для менеджера", () => {
    const payload = buildFullPayload();
    const f = fixture();
    const reg: RegisterPagePayload = {
      asOfDate: payload.asOfDate,
      generatedAt: payload.generatedAt,
      portal: payload.portal,
      register: f.register
    };
    const bundle = renderPultBundle(payload);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pult-split-"));
    const src = path.join(tmp, "src");
    const out = path.join(tmp, "out");
    const cfgPath = path.join(tmp, "config.json");
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "index.html"), bundle.html);
    fs.writeFileSync(path.join(src, "plans.json"), bundle.plansJson!);
    fs.writeFileSync(path.join(src, "competitors.json"), bundle.competitorsJson!);
    fs.writeFileSync(path.join(src, "reg.html"), renderRegisterHtml(reg));
    fs.writeFileSync(path.join(src, "payload.json"), JSON.stringify(payload));
    fs.writeFileSync(path.join(src, "payload-reg.json"), JSON.stringify(reg));
    fs.writeFileSync(path.join(src, "plan-deals.json"), JSON.stringify(samplePlanDeals()));

    const config = {
      team: "example-team",
      users: {
        "boss@example.test": { kind: "all" },
        "rop@example.test": { kind: "rop" },
        "rto@example.test": { kind: "rto" },
        "seller@example.test": { kind: "manager", managerId: "s" }
      }
    };
    fs.writeFileSync(cfgPath, JSON.stringify(config));

    const built = deployPultVariants(src, out, cfgPath);
    expect(built).toEqual(["all", "rop", "rto", "ms"]);

    for (const v of ["all", "rop", "rto"]) {
      expect(fs.existsSync(path.join(out, "_r", v, "plans.json")), `${v}/plans.json`).toBe(true);
      expect(fs.existsSync(path.join(out, "_r", v, "competitors.json")), `${v}/competitors.json`).toBe(true);
      const idx = fs.readFileSync(path.join(out, "_r", v, "index.html"), "utf8");
      expect(idx, `${v} index lightweight`).not.toContain("НАО Университет 2027 Тест");
      expect(idx, `${v} index lightweight`).not.toContain("ТОО Конкурент Тест");
    }
    expect(fs.existsSync(path.join(out, "_r", "ms", "competitors.json"))).toBe(false);
  });
});

describe("Pult browser lazy-loading for plans.json & competitors.json", () => {
  let browser: Browser;
  let server: http.Server;
  let baseUrl = "";
  let failPlansOnce = false;
  let plansFetches = 0;
  let competitorsFetches = 0;
  let bundle: ReturnType<typeof renderPultBundle>;

  beforeAll(async () => {
    bundle = renderPultBundle(buildFullPayload());
    server = http.createServer((req, res) => {
      const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
      if (pathname === "/" || pathname === "/index.html") {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(bundle.html);
        return;
      }
      if (pathname === "/plans.json") {
        plansFetches++;
        if (failPlansOnce) {
          failPlansOnce = false;
          res.statusCode = 500;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          res.end("server error");
          return;
        }
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(bundle.plansJson);
        return;
      }
      if (pathname === "/competitors.json") {
        competitorsFetches++;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(bundle.competitorsJson);
        return;
      }
      res.statusCode = 404;
      res.end("not found");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind server");
    baseUrl = `http://127.0.0.1:${addr.port}`;
    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    if (server) await new Promise<void>((r) => server.close(() => r()));
  });

  it("прямой переход на #plans-ip/2027-all подгружает plans.json, сохраняет 2027 год и показывает подсказки из competitors.json", async () => {
    plansFetches = 0;
    competitorsFetches = 0;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await page.goto(`${baseUrl}/#plans-ip/2027-all`);
      await page.locator('#tab-plans-ip [data-plan-id="9002"]').waitFor();
      expect(await page.locator("#tab-plans-ip h2").first().innerText()).toContain("2027 год");
      expect(await page.locator('#tab-plans-ip [data-plan-id="9001"]').count()).toBe(0);
      // Подсказка конкурента из competitors.json подтягивается фоном
      await page.locator("#tab-plans-ip .win-hints").waitFor();
      expect(await page.locator("#tab-plans-ip .win-hints").innerText()).toContain("ТОО Конкурент Тест");

      // Переход на «Конкуренты» использует уже загруженный кеш без повторного запроса
      await page.locator('.sections a[data-t="competitors"]').click();
      await page.locator("#tab-competitors-ip .comp-table").waitFor();
      expect(await page.locator("#tab-competitors-ip").innerText()).toContain("ТОО Конкурент Тест");
      expect(plansFetches).toBe(1);
      expect(competitorsFetches).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("быстрый поиск на главной сам догружает plans.json и находит план по номеру", async () => {
    plansFetches = 0;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await page.goto(`${baseUrl}/#pult`);
      await page.waitForTimeout(150);
      // На главной «Сегодня» plans.json ещё не скачивался!
      expect(plansFetches).toBe(0);

      await page.locator("#searchBtn").click();
      await page.locator("#quickSearchInput").fill("90020002");
      await page.locator("#searchResults .search-item").first().waitFor();
      expect(await page.locator("#searchResults").innerText()).toContain("НАО Университет 2027 Тест");
      expect(plansFetches).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("при сбое загрузки plans.json показывает понятную ошибку и восстанавливается по кнопке «Повторить»", async () => {
    failPlansOnce = true;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await page.goto(`${baseUrl}/#plans-ip/2027-all`);
      const retryBtn = page.locator('#tab-plans-ip button[data-retry-load="plans"]');
      await retryBtn.waitFor();
      expect(await page.locator("#tab-plans-ip").innerText()).toMatch(/Не удалось загрузить/i);
      await retryBtn.click();
      await page.locator('#tab-plans-ip [data-plan-id="9002"]').waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it("inline renderPultHtml продолжает работать полностью автономно без сети", async () => {
    const html = renderPultHtml(buildFullPayload());
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await page.setContent(html);
      await page.locator('.sections a[data-t="plans"]').click();
      await page.locator('#tab-plans-ip [data-plan-id="9001"], #tab-plans-ip [data-plan-id="9002"]').first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
