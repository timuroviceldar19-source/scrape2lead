import fs from "node:fs";
import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { renderPultHtml, type SalesPultPayload } from "../../src/bitrix/salesPult/site.js";
import { loadCompetitorsConfig } from "../../src/kz/competitors/config.js";
import { buildCompetitorsView } from "../../src/kz/competitors/aggregate.js";
import type { CompetitorBid, CompetitorLot } from "../../src/kz/competitors/types.js";

// Все названия, БИН и суммы в этом файле выдуманные.

const norm = (s: string) => s.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
const WIDTHS = [1440, 375] as const;
const BLOCK_DATA_SELECTOR = ".comp-table .r:not(.head), .comp-prices .r:not(.head), .loss-total, .loss-reasons .loss-d";

function competitorsConfig() {
  return loadCompetitorsConfig({ templatesConfigPath: "tests/fixtures/kz/spec-templates.demo.json" });
}

function baseLot(annoId: string, lotNumber: string, startDate: string, endDate: string): CompetitorLot {
  return {
    annoId,
    annoNumber: `${annoId}-1`,
    annoName: `Панель тест ${annoId}`,
    lotNumber,
    lotName: "Панель интерактивная 75",
    enstruCode: "262030.100.000021",
    group: "ИП",
    kind: "Интерактивная панель",
    diagonal: '75"',
    cpu: "",
    isCombinedLot: false,
    isKit: false,
    isLatestVersion: true,
    status: "Закупка состоялась",
    startDate,
    endDate,
    customerBin: "777777777777",
    customerName: `КГУ «Тестовая школа №${annoId}»`,
    qty: 1,
    plannedUnitPriceNoVat: 1_000_000,
    plannedSumNoVat: 1_000_000,
    numSubmitted: 2,
    numAdmitted: 2,
    winnerBin: "",
    winnerName: "",
    winnerIsOurs: "",
    winnerBidUnitPriceNoVat: 900_000,
    winnerBidTotalPriceNoVat: 900_000,
    winnerDiscountFromPlanPct: 10,
    winnerCondDiscountPct: 2,
    secondBin: "",
    secondName: "",
    failureReason: "",
    lotUrl: `https://procurement.gov.kz/ru/announce/index/${annoId}`,
    annoUrl: `https://procurement.gov.kz/ru/announce/index/${annoId}`,
    protocolUrl: "",
    techspecUrl: "",
    hasTechspec: false,
    hasItogi: true
  };
}

function baseBid(
  lot: CompetitorLot,
  bidderBin: string,
  bidderName: string,
  opts: {
    ourCompany?: string;
    admittedStatus?: CompetitorBid["admittedStatus"];
    rejectionShort?: string;
    price: number;
    discount: number;
    condDiscount: number;
    isWinner: boolean;
    isSecondPlace: boolean;
  }
): CompetitorBid {
  return {
    annoId: lot.annoId,
    lotNumber: lot.lotNumber,
    isLatestLotVersion: true,
    group: "ИП",
    kind: "Интерактивная панель",
    diagonal: '75"',
    cpu: "",
    isCombinedLot: false,
    isKit: false,
    startDate: lot.startDate,
    lotStatus: lot.status,
    plannedQty: 1,
    plannedUnitPriceNoVat: 1_000_000,
    plannedSumNoVat: 1_000_000,
    bidderBin,
    bidderName,
    ourCompany: opts.ourCompany || "",
    admittedStatus: opts.admittedStatus || "Допущен",
    rejectionShort: opts.rejectionShort || "",
    rejectionDetail: "",
    bidUnitPriceNoVat: opts.price,
    bidTotalPriceNoVat: opts.price,
    discountFromPlanPct: opts.discount,
    condDiscountPct: opts.condDiscount,
    otpKtpPct: 0,
    condPriceNoVat: Math.round(opts.price * (1 - opts.condDiscount / 100)),
    isWinner: opts.isWinner,
    isSecondPlace: opts.isSecondPlace
  };
}

/**
 * 6 лотов ИП в трёх месяцах (авг/сен/окт 2026), по 2 участника в каждом.
 * Базовый вариант: соперник выигрывает 4 лота, F3 — 2; на одном октябрьском лоте
 * наша заявка отклонена по причине «Несоответствие ТС» (реальные потери).
 * oursWinAll: F3 выигрывает все 6 лотов — потерь нет, блок «Потери по причинам» не рендерится.
 */
function buildCompetitorsPayload(opts: { oursWinAll?: boolean } = {}): SalesPultPayload {
  const cfg = competitorsConfig();
  const ourBin = [...cfg.ourBins][0];
  const ourName = cfg.ourCompanyNames[ourBin] || "F3";
  const rivalBin = "333333333333";
  const rivalName = "ТОО «Соперник Альфа»";

  const plan: Array<{ n: number; month: string; day: string }> = [
    { n: 1, month: "2026-08", day: "10" },
    { n: 2, month: "2026-08", day: "12" },
    { n: 3, month: "2026-09", day: "10" },
    { n: 4, month: "2026-09", day: "12" },
    { n: 5, month: "2026-10", day: "10" },
    { n: 6, month: "2026-10", day: "12" }
  ];

  const lots: CompetitorLot[] = [];
  const bids: CompetitorBid[] = [];

  for (const { n, month, day } of plan) {
    const annoId = String(8000 + n);
    const lotNumber = `L-${annoId}`;
    const startDate = `${month}-${day}`;
    const endDate = `${month}-${String(Number(day) + 5).padStart(2, "0")}`;
    const oursWins = opts.oursWinAll === true ? true : n === 2 || n === 4;
    const rejectOurs = !oursWins && n === 6;

    const lot = baseLot(annoId, lotNumber, startDate, endDate);
    lot.numAdmitted = rejectOurs ? 1 : 2;
    lot.winnerBin = oursWins ? ourBin : rivalBin;
    lot.winnerName = oursWins ? ourName : rivalName;
    lot.winnerIsOurs = oursWins ? ourName : "";
    lot.secondBin = rejectOurs ? "" : oursWins ? rivalBin : ourBin;
    lot.secondName = rejectOurs ? "" : oursWins ? rivalName : ourName;
    lots.push(lot);

    const rivalPrice = oursWins ? 950_000 : 900_000;
    const ourPrice = oursWins ? 900_000 : 950_000;

    bids.push(baseBid(lot, rivalBin, rivalName, {
      price: rivalPrice,
      discount: oursWins ? 5 : 10,
      condDiscount: 2,
      isWinner: !oursWins,
      isSecondPlace: oursWins
    }));
    bids.push(baseBid(lot, ourBin, ourName, {
      ourCompany: ourName,
      admittedStatus: rejectOurs ? "Отклонен" : "Допущен",
      rejectionShort: rejectOurs ? "Несоответствие технической спецификации" : "",
      price: rejectOurs ? 850_000 : ourPrice,
      discount: rejectOurs ? 15 : oursWins ? 10 : 5,
      condDiscount: 1,
      isWinner: rejectOurs ? false : oursWins,
      isSecondPlace: rejectOurs ? false : !oursWins
    }));
  }

  const payload: SalesPultPayload = JSON.parse(fs.readFileSync("tests/fixtures/sales-pult/midday.json", "utf8"));
  payload.competitors = buildCompetitorsView({
    lots,
    bids,
    templateMatches: [],
    asOfDate: "2026-10-29",
    updatedAt: "2026-10-29",
    cfg
  });
  return payload;
}

/** Один отменённый лот без заявок и без плановых цен: ни один блок с данными не заполняется. */
function buildCancelledPayload(): SalesPultPayload {
  const cfg = competitorsConfig();
  const lot = baseLot("8999", "L-8999", "2026-10-05", "2026-10-10");
  lot.status = "Отменен";
  lot.plannedUnitPriceNoVat = 0;
  lot.plannedSumNoVat = 0;
  lot.numSubmitted = 0;
  lot.numAdmitted = 0;
  lot.winnerBin = "";
  lot.winnerName = "";
  lot.winnerIsOurs = "";
  lot.winnerBidUnitPriceNoVat = null;
  lot.winnerBidTotalPriceNoVat = null;
  lot.winnerDiscountFromPlanPct = null;
  lot.winnerCondDiscountPct = null;

  const payload: SalesPultPayload = JSON.parse(fs.readFileSync("tests/fixtures/sales-pult/midday.json", "utf8"));
  payload.competitors = buildCompetitorsView({
    lots: [lot],
    bids: [],
    templateMatches: [],
    asOfDate: "2026-10-29",
    updatedAt: "2026-10-29",
    cfg
  });
  return payload;
}

async function openPult(browser: Browser, payload: SalesPultPayload, width: number): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setContent(renderPultHtml(payload));
  return { page, errors };
}

describe("W2-I «Конкуренты»: сжатые плотные блоки и месяцы в подписи", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
  afterAll(async () => { await browser?.close(); });

  for (const width of WIDTHS) {
    it(`ИП: 2–3 плотных блока без пустых и дублей, месяцы в заголовках и переключателе (${width}px)`, async () => {
      const payload = buildCompetitorsPayload();
      expect(payload.competitors?.ip?.competitors.find((c) => c.bin === "333333333333")?.winRateAdmittedPct).toBe(66.7);
      expect(payload.competitors?.ip?.losses.rejected.count).toBe(1);
      expect(payload.competitors?.ip?.losses.rejected.byReason[0]?.key).toBe("tech_mismatch");

      const { page, errors } = await openPult(browser, payload, width);
      try {
        await page.locator('.sections [data-t="competitors"]').click();
        const pane = page.locator("#tab-competitors-ip");
        expect(await pane.getAttribute("class")).toContain("on");

        // 2–3 блока: в богатом наборе ровно три — потери, рейтинг участников, цены.
        const blocks = pane.locator("section.block");
        const blockCount = await blocks.count();
        expect(blockCount).toBeGreaterThanOrEqual(2);
        expect(blockCount).toBeLessThanOrEqual(3);
        expect(blockCount).toBe(3);
        expect(await pane.locator(".comp-losses").count()).toBe(1);
        expect(await pane.locator(".comp-table").count()).toBe(1);
        expect(await pane.locator(".comp-prices").count()).toBe(1);

        // Каждый видимый блок содержит данные, индекс и период с фактическими месяцами (не голый «2026»).
        for (let i = 0; i < blockCount; i++) {
          const info = await blocks.nth(i).evaluate((el, sel) => ({
            visible: el.getBoundingClientRect().height > 0,
            idx: el.querySelector(".block-head .idx")?.textContent?.trim() || "",
            title: el.querySelector(".block-head h2")?.textContent?.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim() || "",
            dataNodes: el.querySelectorAll(sel).length,
            text: (el as HTMLElement).innerText.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim()
          }), BLOCK_DATA_SELECTOR);
          expect(info.visible).toBe(true);
          expect(info.idx).toMatch(/^0[1-3]$/);
          expect(info.dataNodes).toBeGreaterThan(0);
          expect(info.title).toContain("авг–окт 2026");
          expect(info.title).not.toMatch(/·\s*2026$/);
          expect(info.title).not.toContain("весь год");
          expect(info.text).not.toContain("Остальные");
          expect(info.text).not.toMatch(/0\s*\/\s*0/);
          expect(info.text.length).toBeGreaterThan(40);
        }

        const paneText = norm(await pane.innerText());
        expect(paneText).toContain("Данные конкурентов обновлены 29.10");
        expect(paneText).toContain("Потери по причинам · авг–окт 2026");
        expect(paneText).toContain("Кто забирает лоты · авг–окт 2026");
        expect(paneText).toContain("Цены против F3 · авг–окт 2026");
        for (const obsolete of ["Итоги открытых конкурсов", "Где мы встречались", "Наши отклонения", "Шаблоны ТС"]) {
          expect(paneText).not.toContain(obsolete);
        }
        expect(await pane.locator(".comp-h2h, .comp-rej, .comp-rej-d, .comp-tpl-head, .comp-tpl-winners").count()).toBe(0);

        // Реальные данные в каждом блоке.
        expect(norm(await pane.locator(".comp-losses .loss-total").innerText())).toContain("Отклонено 1 заявка");
        expect(await pane.locator(".comp-losses .loss-d").count()).toBeGreaterThan(0);
        expect(norm(await pane.locator(".comp-hero .big").innerText())).toBe("6");
        expect(await pane.locator(".comp-hero [data-comp-lots]").innerText()).toBe("/ 6");
        expect(norm(await pane.locator("section.block:has(.comp-table) .block-head .meta").innerText())).toContain("6 из 6 лотов");
        const priceRows = pane.locator(".comp-prices .r:not(.head)");
        expect(await priceRows.count()).toBeGreaterThanOrEqual(1);
        expect(norm(await priceRows.first().innerText())).toContain("₸");

        // «Победы / допуски» и прежняя формула winRateAdmittedPct.
        const winCells = pane.locator('.comp-table summary.r [data-l="Победы / допуски"]');
        expect(await winCells.count()).toBeGreaterThanOrEqual(2);
        expect(norm(await winCells.first().innerText())).toBe("66,7%");
        if (width >= 1024) {
          const headLabels = await pane.locator(".comp-table .r.head .label").allInnerTexts();
          expect(headLabels.map((t) => t.toLowerCase())).toContain("победы / допуски");
          expect(headLabels.map((t) => t.toLowerCase())).not.toContain("от допусков");
        } else {
          const cell = winCells.first();
          expect(await cell.isVisible()).toBe(true);
          expect(await cell.evaluate((el) => getComputedStyle(el, "::before").content)).toContain("Победы / допуски");
          expect(await pane.locator('.comp-table [data-l="Доля побед"]').count()).toBe(0);
        }

        // Переключатель периода: чип «all» подписан фактическими месяцами, месяцы — короткими названиями.
        const chips = (await page.locator("#competitorsMonths button").allInnerTexts()).map(norm);
        expect(chips).toEqual(["Авг–Окт 2026", "Авг", "Сен", "Окт"]);
        expect(await page.locator('#competitorsMonths button[data-month="all"]').getAttribute("title"))
          .toBe("Весь период: август 2026 – октябрь 2026");
        const octBtn = page.locator('#competitorsMonths button[data-month="2026-10"]');
        expect(await octBtn.getAttribute("aria-label")).toBe("октябрь 2026");

        // Месячный срез: заголовки с реальным месяцем и данные только за октябрь.
        await octBtn.click();
        await page.waitForFunction(() => {
          const hs = [...document.querySelectorAll("#tab-competitors-ip section.block .block-head h2")];
          return hs.length >= 2 && hs.every((h) => h.textContent?.includes("октябрь 2026"));
        });
        expect(await octBtn.getAttribute("aria-pressed")).toBe("true");
        expect(await page.locator('#competitorsMonths button[data-month="all"]').getAttribute("aria-pressed")).toBe("false");
        const octPane = page.locator("#tab-competitors-ip");
        const octCount = await octPane.locator("section.block").count();
        expect(octCount).toBeGreaterThanOrEqual(2);
        expect(octCount).toBeLessThanOrEqual(3);
        expect(norm(await octPane.locator(".comp-hero .big").innerText())).toBe("2");
        expect(await octPane.locator(".comp-hero [data-comp-lots]").innerText()).toBe("/ 2");
        expect(norm(await octPane.locator(".comp-losses .loss-total").innerText())).toContain("Отклонено 1 заявка");
        expect(await page.evaluate(() => location.hash)).toContain("#competitors-ip/2026-10");
        expect(norm(await octPane.innerText())).not.toMatch(/0\s*\/\s*0/);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

        // Возврат на «все месяцы» и переключение на КТ: пустых блоков с индексом и заголовком нет.
        await page.locator('#competitorsMonths button[data-month="all"]').click();
        await page.waitForFunction(() => document.querySelector("#tab-competitors-ip section.block h2")?.textContent?.includes("авг–окт 2026"));
        await page.locator('#productSwitch [data-product="kt"]').click();
        await page.waitForFunction(() => document.getElementById("tab-competitors-kt")?.classList.contains("on"));
        const ktPane = page.locator("#tab-competitors-kt");
        expect(await ktPane.locator(".block-head .idx").count()).toBe(0);
        expect(norm(await ktPane.innerText())).toMatch(/Данные конкурентов (ещё собираются|за .* нет)/);
        expect(await ktPane.locator("section.block.comp-table, section.block.comp-prices, section.block.comp-losses").count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 25_000);

    it(`без потерь остаются 2 блока: рейтинг и цены (${width}px)`, async () => {
      const payload = buildCompetitorsPayload({ oursWinAll: true });
      expect(payload.competitors?.ip?.losses.rejected.count).toBe(0);
      expect(payload.competitors?.ip?.losses.lostHeadToHead.byPrice.count).toBe(0);

      const { page, errors } = await openPult(browser, payload, width);
      try {
        await page.locator('.sections [data-t="competitors"]').click();
        const pane = page.locator("#tab-competitors-ip");
        expect(await pane.getAttribute("class")).toContain("on");
        const blocks = pane.locator("section.block");
        expect(await blocks.count()).toBe(2);
        expect(await pane.locator(".comp-losses").count()).toBe(0);
        const paneText = norm(await pane.innerText());
        expect(paneText).not.toContain("Потери по причинам");
        expect(paneText).not.toContain("Остальные");
        expect(paneText).not.toMatch(/0\s*\/\s*0/);
        expect(paneText).toContain("Кто забирает лоты · авг–окт 2026");
        expect(paneText).toContain("Цены против F3 · авг–окт 2026");
        for (let i = 0; i < 2; i++) {
          const block = blocks.nth(i);
          expect(await block.isVisible()).toBe(true);
          expect(await block.locator(".block-head h2").innerText()).toContain("авг–окт 2026");
          expect(await block.locator(BLOCK_DATA_SELECTOR).count()).toBeGreaterThan(0);
        }
        expect(norm(await pane.locator(".comp-hero .big").innerText())).toBe("6");
        expect(await pane.locator(".comp-hero [data-comp-lots]").innerText()).toBe("/ 6");
        expect(await pane.locator('.comp-table summary.r [data-l="Победы / допуски"]').first().innerText()).toBe("100,0%");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 25_000);

    it(`пустые данные: один короткий empty-state без заголовка, индекса и пустых блоков (${width}px)`, async () => {
      const payload = buildCancelledPayload();
      expect(payload.competitors?.ip).not.toBeNull();

      const { page, errors } = await openPult(browser, payload, width);
      try {
        await page.locator('.sections [data-t="competitors"]').click();
        const pane = page.locator("#tab-competitors-ip");
        expect(await pane.getAttribute("class")).toContain("on");
        expect(await pane.locator("section.block").count()).toBe(1);
        const empty = pane.locator("section.block").first();
        expect(await empty.locator(".block-head").count()).toBe(0);
        expect(await empty.locator(".idx").count()).toBe(0);
        expect(await empty.locator(".comp-losses, .comp-table, .comp-prices, .loss-d, .price").count()).toBe(0);
        expect(norm(await empty.innerText())).toBe("Данных конкурентов за октябрь 2026 нет.");
        expect(await pane.locator(".comp-losses, .comp-prices").count()).toBe(0);
        const text = norm(await pane.innerText());
        expect(text).not.toContain("Остальные");
        expect(text).not.toContain("Цены против F3");
        expect(text).not.toContain("Кто забирает лоты");
        expect(text).not.toContain("Потери по причинам");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 25_000);
  }
});

describe("W2-I: свежесть и window-API конкурентов сохранены", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
  afterAll(async () => { await browser?.close(); });

  it("fresh / stale / missing баннеры и __competitorsMonths / __competitorsViewForPeriod / __renderCompetitorsTab", async () => {
    const payload = buildCompetitorsPayload();
    const comp = payload.competitors!;
    const { page, errors } = await openPult(browser, payload, 1440);
    try {
      await page.locator('.sections [data-t="competitors"]').click();
      expect(norm(await page.locator("#tab-competitors-ip").innerText())).toContain("Данные конкурентов обновлены 29.10");

      const renderWith = async (patch: Record<string, unknown>) => {
        await page.evaluate(({ c, p }) => {
          const w = window as unknown as {
            __renderCompetitorsTab: (key: string, comp: unknown, el: Element | null, period: string) => void;
          };
          w.__renderCompetitorsTab("competitors-ip", { ...(c as object), ...(p as object) }, document.getElementById("tab-competitors-ip"), "all");
        }, { c: comp, p: patch });
      };

      await renderWith({ stale: true, updatedAt: "2026-10-20" });
      expect(norm(await page.locator("#tab-competitors-ip").innerText())).toContain("Данные конкурентов не обновлены с 20.10");

      await renderWith({ stale: true, updatedAt: "" });
      expect(norm(await page.locator("#tab-competitors-ip").innerText())).toContain("Данные конкурентов устарели · Дата обновления неизвестна");

      await renderWith({ stale: false, updatedAt: "" });
      expect(norm(await page.locator("#tab-competitors-ip").innerText())).toContain("Дата обновления неизвестна");
      expect(await page.locator("#tab-competitors-ip section.block").count()).toBe(3);

      const api = await page.evaluate(() => {
        const w = window as unknown as {
          __competitorsMonths: (g: unknown) => string[];
          __competitorsViewForPeriod: (g: unknown, p: string) => { period?: string } | null;
          __renderCompetitorsTab: unknown;
        };
        const g = { months: [{ m: "2026-08" }, { m: "2026-09" }, { m: "2026-10" }], monthViews: { "2026-09": { period: "2026-09" } } };
        return {
          types: [typeof w.__competitorsMonths, typeof w.__competitorsViewForPeriod, typeof w.__renderCompetitorsTab],
          months: w.__competitorsMonths(g),
          empty: w.__competitorsMonths(null),
          view: w.__competitorsViewForPeriod(g, "2026-09")?.period,
          fallback: w.__competitorsViewForPeriod({ months: [], monthViews: { all: { period: "all" } } }, "2099-01")?.period,
          proto: w.__competitorsViewForPeriod({ months: [], monthViews: { all: { period: "all" } } }, "__proto__")?.period
        };
      });
      expect(api).toEqual({
        types: ["function", "function", "function"],
        months: ["all", "2026-08", "2026-09", "2026-10"],
        empty: [],
        view: "2026-09",
        fallback: "all",
        proto: "all"
      });
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
});

describe("W2-I: ТВ-режим полностью удалён", () => {
  it("в разметке, CSS и скрипте скриншотов нет ТВ-режима", () => {
    const html = renderPultHtml(buildCompetitorsPayload());
    for (const forbidden of [
      'id="tvBtn"', 'id="scenes"', "tv-cycle", "tvCycle", "?tv=1", "hasTvParam", "toggleTv",
      "fitTv", "SCENES", "showScene", "body.tv", "body:not(.tv)", "tvTimer", "tvReloadTimer"
    ]) {
      expect(html, forbidden).not.toContain(forbidden);
    }
    expect(html).not.toContain("1 2 3 и T");
    expect(html).toContain("клавиши 1 2 3");

    const css = fs.readFileSync("src/bitrix/salesPult/page/pult.css", "utf8");
    expect(css).not.toMatch(/body\.tv|body:not\(\.tv\)|\.tv-cycle|\.scenes|\.tvb|@keyframes\s+scene\b/);

    const capture = fs.readFileSync("scripts/capture-pult-screenshots.mjs", "utf8");
    expect(capture).not.toMatch(/tv=1/i);
    expect(capture).not.toMatch(/\bТВ\b/);
  });

  let browser: Browser;
  let server: http.Server;
  let baseUrl: string;
  let html: string;

  beforeAll(async () => {
    html = renderPultHtml(buildCompetitorsPayload());
    server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      if (reqUrl.pathname === "/" || reqUrl.pathname === "/index.html") {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(html);
        return;
      }
      res.statusCode = 404;
      res.end("Not found");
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

  for (const width of WIDTHS) {
    it(`?tv=1 и клавиша T не включают ТВ-режим и не ломают пульт (${width}px)`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      try {
        // Прямой вход с ?tv=1 — обычная страница: без body.tv, сцен и ТВ-кнопки.
        await page.goto(`${baseUrl}/index.html?tv=1#pult`);
        expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
        expect(await page.locator("#tvBtn, #scenes, .tv-cycle, #tvCycle").count()).toBe(0);
        expect(await page.evaluate(() => document.querySelectorAll(".scene, #scenes i").length)).toBe(0);
        expect(await page.locator("#tab-pult").getAttribute("class")).toContain("on");
        expect(await page.locator("#month").isVisible()).toBe(true);
        const foot = norm(await page.locator("#foot").innerText());
        expect(foot).toContain("клавиши 1 2 3");
        expect(foot).not.toContain("и T");

        // Клавиша T (в обоих регистрах) ничего не делает.
        await page.keyboard.press("t");
        await page.keyboard.press("T");
        expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
        expect(await page.evaluate(() => document.querySelectorAll(".scene").length)).toBe(0);
        expect(await page.locator("#tvBtn, #scenes, .tv-cycle").count()).toBe(0);
        expect(norm(await page.locator("#month h2").innerText())).toContain("Октябрь");

        // Переход в «Конкуренты» работает как в обычном SPA (раньше ТВ игнорировал вкладки).
        await page.locator('.sections [data-t="competitors"]').click();
        await page.waitForFunction(() => document.getElementById("tab-competitors-ip")?.classList.contains("on"));
        expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
        const ipBlocks = await page.locator("#tab-competitors-ip section.block").count();
        expect(ipBlocks).toBeGreaterThanOrEqual(2);
        expect(ipBlocks).toBeLessThanOrEqual(3);

        // Без ?tv=1 нажатие T не добавляет ?tv=1 и body.tv.
        await page.goto(`${baseUrl}/index.html#pult`);
        await page.keyboard.press("t");
        expect(new URL(page.url()).searchParams.get("tv")).toBeNull();
        expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
        expect(await page.locator("#tvBtn, #scenes, .tv-cycle").count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 25_000);
  }
});
