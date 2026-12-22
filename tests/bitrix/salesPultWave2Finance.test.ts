import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadFinanceView } from "../../src/bitrix/salesPult/finance/load.js";
import { parseFinReportsExcelAll } from "../../src/bitrix/salesPult/finance/parseOpiu.js";
import { renderFinanceHtml, renderFinReportsHtml } from "../../src/bitrix/salesPult/site.js";
import { financeWorkbookBuffer } from "../fixtures/sales-pult/financeWorkbook.js";
import { opiuConsolidatedWorkbookBuffer, realizationWorkbookBuffer } from "../fixtures/sales-pult/opiuAndRealizationWorkbooks.js";

// Все данные выдуманные (см. tests/fixtures/sales-pult).

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const PAGE_DIR = path.join(process.cwd(), "src/bitrix/salesPult/page");

async function financeViewWithHistory() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-w2-fin-"));
  const daily = path.join(dir, "Ежедневный отчет.xlsx");
  const real = path.join(dir, "Отчет о реализации.xlsx");
  fs.writeFileSync(daily, await financeWorkbookBuffer({ stockSheets: true }));
  fs.writeFileSync(real, realizationWorkbookBuffer("client-tmc"));
  const loaded = await loadFinanceView({ localFile: daily, localRealizationFiles: [real] });
  const report = loaded.report!;
  const snap = loaded.snapshots[0];
  const snapshots = Array.from({ length: 5 }, (_, i) => ({
    ...snap,
    dataDate: new Date(Date.parse(report.dataDate) - (4 - i) * 86_400_000).toISOString().slice(0, 10),
    cash: report.cash.total + (i - 2) * 100_000
  }));
  return { ...loaded, snapshots };
}

describe("W2-E: статические контракты финансов и ОПиУ", () => {
  it("в fin.css и fin-reports.css нет ТВ-режима (body.tv, .tv-btn)", () => {
    for (const file of ["fin.css", "fin-reports.css"]) {
      const css = fs.readFileSync(path.join(PAGE_DIR, file), "utf8");
      expect(css, file).not.toMatch(/body\.tv\b/);
      expect(css, file).not.toContain("tv-btn");
      expect(css, file).toContain("@media print");
    }
  });

  it("в fin.client.js нет поштучных пустых спарклайнов — история одной строкой", () => {
    const js = fs.readFileSync(path.join(PAGE_DIR, "fin.client.js"), "utf8");
    expect(js).not.toContain("fin-spark");
    expect(js).not.toMatch(/function spark\(/);
    expect(js).toContain("finHistory");
  });

  it("в fin.html и fin-reports.html ссылка «Рынок» ведёт на market.html, шапка и гигиена сохранены", () => {
    for (const file of ["fin.html", "fin-reports.html"]) {
      const html = fs.readFileSync(path.join(PAGE_DIR, file), "utf8");
      expect(html, file).toContain('<a href="./market.html">Рынок</a>');
      expect(html, file).not.toContain('href="./#ip"');
      expect(html, file).toMatch(/<h1 class="sr-only">/);
      expect(html, file).toContain('class="skip-link"');
      expect(html, file).toContain("<noscript>");
    }
  });
});

describe("W2-E: браузер — «Финансы» (мост прибыли, базы, заглушки)", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
  afterAll(async () => { await browser?.close(); });

  async function open(html: string, width: number): Promise<{ page: Page; errors: string[] }> {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setContent(html);
    return { page, errors };
  }

  for (const width of [1440, 375]) {
    it(`две базы прибыли (без ложного «с НДС» и бессмысленной дельты), честные базы склада/дебиторки на ${width}`, async () => {
      const finance = await financeViewWithHistory();
      const { page, errors } = await open(renderFinanceHtml({
        asOfDate: "2026-11-17",
        generatedAt: "2026-11-17 12:15 (UTC+5)",
        finance
      }), width);
      try {
        // Навигация: Рынок вынесен на отдельную страницу
        expect(await page.locator('.sections a[href="./market.html"]').textContent()).toBe("Рынок");
        expect(await page.locator('.sections a[href="./#ip"]').count()).toBe(0);

        // Заглушки-спарклайны свёрнуты в одну строку истории; пустых SVG нет
        expect(await page.locator(".fin-spark").count()).toBe(0);
        expect(await page.locator("#f-overview svg").count()).toBe(0);
        const history = norm(await page.locator("#finHistory").innerText());
        expect(history).toContain("История: 5 срезов");
        expect(history).toContain("Графики не рисуются");

        // Один ведущий контур прибыли: валовая прибыль без НДС + две базы рядом без вычитания
        expect(await page.locator("#profitMain").count()).toBe(1);
        expect(await page.locator("#f-pnl .fin-tile").count()).toBe(0);
        expect(await page.locator("#f-pnl .fin-pnl .r.body.total").count()).toBe(1);
        const main = norm(await page.locator("#profitMain").innerText());
        expect(main).toContain("Валовая прибыль без НДС");
        expect(main).toContain("Ноябрь 2026");
        expect(main).toContain("28,1%");
        expect(main).toContain("1,2 млн ₸");
        expect(main).toContain("1 210 344,83 ₸");
        expect(main).toContain("до операционных расходов");

        // Две базы прибыли рядом: обе без НДС, нет ложного ярлыка «С НДС» и нет бессмысленной жёлтой дельты
        const bridge = page.locator("#profitBridge");
        expect(await bridge.isVisible()).toBe(true);
        const bridgeText = norm(await bridge.innerText());
        expect(bridgeText).toContain("Две базы прибыли");
        expect(bridgeText).toContain("Счета 6xxx–8xxx");
        expect(bridgeText).toContain("Реализация 1С");
        expect(bridgeText).toContain("счета бухгалтерии");
        expect(bridgeText).toContain("отчёт о реализации");
        expect(bridgeText).toContain("1–16 ноября");
        expect(bridgeText).toContain("Ноябрь 2026");
        expect(bridgeText).toContain("6,0 млн ₸");
        expect(bridgeText).toContain("6 000 000 ₸");
        expect(bridgeText).toContain("1 385 000 ₸");
        expect(bridgeText).toContain("4,3 млн ₸");
        expect(bridgeText).toContain("4 310 344,83 ₸");
        expect(bridgeText).toContain("1 210 344,83 ₸");
        expect(bridgeText).toContain("28,1%");
        expect(bridgeText).not.toMatch(/с НДС/i);
        expect(bridgeText).not.toContain("Δ прибыли");
        expect(await page.locator(".fin-bridge-delta").count()).toBe(0);
        expect(bridgeText).toContain("не вычитаются друг из друга");

        // Заголовок и таблица счетов бухгалтерии без ложной подписи «с НДС»
        const pnlHead = norm(await page.locator("#f-pnl .block-head").innerText());
        expect(pnlHead).toContain("Прибыль: 1–16 ноября");
        expect(pnlHead).toContain("по счетам бухгалтерии (6xxx–8xxx, без НДС) · предварительно (1–16 ноября) · 2026");
        expect(pnlHead).not.toMatch(/с НДС/i);
        const pnlLead = norm(await page.locator("#f-pnl .lead").innerText());
        expect(pnlLead).toContain("По счетам бухгалтерии (без НДС, вся группа)");
        expect(pnlLead).not.toMatch(/с НДС/i);

        // Дебиторка: две базы (список должников vs баланс 1210), суммы не подменены
        const debtNote = norm(await page.locator("#debtBalanceNote").innerText());
        expect(debtNote).toContain("10,0 млн ₸");
        expect(debtNote).toContain("10 000 000 ₸");
        expect(debtNote).toContain("10,1 млн ₸");
        expect(debtNote).toContain("10 100 000 ₸");
        expect(debtNote).toContain("100 000 ₸");
        expect(debtNote).toContain("требуется сверка");

        // Склад: ТМЦ «Ежед.» и ведомость 1С — разные базы, разница рядом
        const stockWarn = norm(await page.locator("#f-stock > .note-warn").innerText());
        expect(stockWarn).toContain("Ежед.");
        expect(stockWarn).toContain("1 155 250 ₸");
        expect(stockWarn).toContain("10 000 000 ₸");
        expect(stockWarn).toContain("8 844 750 ₸");
        expect(stockWarn).toContain("разные базы");
        expect(stockWarn).toContain("требуется сверка");
        const stockSub = norm(await page.locator("#f-overview .fin-tile").nth(5).locator(".sub").innerText());
        expect(stockSub).toContain("Ежед.");
        expect(stockSub).toContain("1,2 млн ₸");
        expect(stockSub).toContain("Δ 8,8 млн ₸");

        // «Потрачено» — движение денег за день, а не платежи календаря
        const cashTile = norm(await page.locator("#f-overview .fin-tile").first().innerText());
        expect(cashTile).toContain("движение ДС за день");
        const cashNote = norm(await page.locator("#f-cash .fin-note").innerText());
        expect(cashNote).toContain("движение денег за день по выписке");
        expect(cashNote).toContain("не платежи из календаря");

        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30000);
  }

  it("без отчёта о реализации блок прибыли честно показывает отсутствие второй базы и без ложного «с НДС»", async () => {
    const finance = await financeViewWithHistory();
    const { page, errors } = await open(renderFinanceHtml({
      asOfDate: "2026-11-17",
      generatedAt: "2026-11-17 12:15 (UTC+5)",
      finance: { ...finance, realization: undefined }
    }), 1440);
    try {
      const main = norm(await page.locator("#profitMain").innerText());
      expect(main).toContain("Прибыль до налогов (без НДС)");
      expect(main).toContain("счета бухгалтерии (6xxx–8xxx, без НДС)");
      expect(main).not.toMatch(/с НДС/i);
      const bridgeText = norm(await page.locator("#profitBridge").innerText());
      expect(bridgeText).toContain("Отчёт о реализации (без НДС) не загружен");
      expect(bridgeText).not.toContain("Δ прибыли");
      expect(bridgeText).not.toMatch(/с НДС/i);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 20000);

  it("склад: разница с «Ежед.», полностью объяснённая «Склад Брак» + «Склад списанного имущества», не показывает жёлтую тревогу", async () => {
    const finance = await financeViewWithHistory();
    const report = structuredClone(finance.report!);
    // Приводим ТМЦ в «Ежед.» к сумме ликвидных складов, а 16,6 млн ₸ кладём в Брак + Списанное имущество
    const sheet0 = report.stock![0];
    const liquidEnd = sheet0.total.end;
    sheet0.warehouses.push(
      { name: "Склад Брак", sums: { start: 10_000_000, in: 0, out: 0, end: 10_250_000 }, items: [] },
      { name: "Склад списанного имущества", sums: { start: 6_360_000, in: 0, out: 0, end: 6_360_000 }, items: [] }
    );
    sheet0.total.end += 16_610_000;
    const otherTotal = report.stock!.slice(1).reduce((s, x) => s + x.total.end, 0);
    report.cash.rows[0].inventory = liquidEnd;
    if (report.cash.rows[1]) report.cash.rows[1].inventory = otherTotal;
    report.cash.inventory = liquidEnd + otherTotal;

    const { page, errors } = await open(renderFinanceHtml({
      asOfDate: "2026-11-17",
      generatedAt: "2026-11-17 12:15 (UTC+5)",
      finance: { ...finance, report }
    }), 1440);
    try {
      expect(await page.locator("#f-stock > .note-warn").count()).toBe(0);
      const note = norm(await page.locator("#stockReconcileNote").innerText());
      expect(note).toContain("Склад Брак");
      expect(note).toContain("Склад списанного имущества");
      expect(note).toContain("16 610 000 ₸");
      expect(note).toContain("совпадает с ТМЦ");
      const stockTileSub = norm(await page.locator("#f-overview .fin-tile").nth(5).locator(".sub").innerText());
      expect(stockTileSub).toContain("брак/списание 16,6 млн ₸");
      expect(await page.locator("#f-overview .fin-tile").nth(5).locator(".sub .warn").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 20000);
});

describe("W2-E: браузер — «Фин. отчёты» (одна строка итога, прошлый год, консолидация, ROS)", () => {
  let browser: Browser;
  let html: string;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    const { reports } = await parseFinReportsExcelAll(await opiuConsolidatedWorkbookBuffer());
    html = renderFinReportsHtml({
      asOfDate: "2026-12-03",
      generatedAt: "2026-12-03 17:00",
      opiu: { report: reports[0], reports, file: { id: "1", name: "ФО Группа.xlsx", uploadedAt: "2026-12-03T17:00:00+05:00" } }
    });
  });
  afterAll(async () => { await browser?.close(); });

  async function open(width: number, height = 900): Promise<{ page: Page; errors: string[] }> {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setContent(html);
    return { page, errors };
  }

  for (const width of [1440, 375]) {
    it(`одна строка 200/500 с пояснением, «Расходы 2025 года» отделены, консолидация ≠ Σ компаний, база ROS на ${width}`, async () => {
      const { page, errors } = await open(width, width === 375 ? 812 : 900);
      try {
        // Честные подписи периода W1-I сохранены
        expect(await page.locator("#dateLabel").textContent()).toContain("янв 2025 – фев 2026");
        expect(await page.locator("#fr-summary h2").textContent()).toContain("янв–фев 2026");
        expect((await page.locator("#fr-opiu thead th").allTextContents()).map((s) => s.trim()))
          .toEqual(["Показатель", "янв–фев 2025", "янв–фев 2026"]);
        expect(await page.locator("#tab-fin-reports").textContent()).not.toContain("2026 г.");

        // Одна строка итога 200 и одна 500: дубли не рисуются как отдельные строки
        const codes = (await page.locator("#fr-opiu .fr-code").allTextContents()).map((s) => s.trim());
        expect(codes.filter((x) => x === "200")).toHaveLength(1);
        expect(codes.filter((x) => x === "500")).toHaveLength(1);
        expect(await page.locator("#fr-opiu tr.fr-dup-note").count()).toBe(2);
        const dupText = norm((await page.locator("#fr-opiu tr.fr-dup-note").allInnerTexts()).join(" | "));
        expect(dupText).toContain("28,0 млн");
        expect(dupText).toContain("23,0 млн");
        expect(dupText).toContain("Не суммируется");
        expect(dupText).toContain("требуется сверка");

        // «Расходы 2025 года»: явная подпись года/колонки, не смешиваются с 2026, раскрытие работает
        expect(await page.locator("#fr-opiu tr.fr-prior-sep").count()).toBe(1);
        const priorSep = norm(await page.locator("#fr-opiu tr.fr-prior-sep").innerText());
        expect(priorSep).toContain("2025");
        expect(priorSep).toContain("янв–фев 2026");
        expect(priorSep).toContain("требуется сверка");
        const badge = norm(await page.locator("#fr-opiu .fr-year-badge").innerText());
        expect(badge).toContain("2025 год");
        expect(badge).toContain("янв–фев 2026");
        expect(badge).toContain("требуется сверка");
        await page.locator("button.fr-toggle", { hasText: "Расходы 2025 года" }).click();
        const lvl1 = norm((await page.locator("tr.fr-lvl1").allInnerTexts()).join(" | "));
        expect(lvl1).toContain("Контрагент Прошлый Один");
        expect(lvl1).toContain("3,0 млн");

        // Консолидация ≠ сумме компаний: реальные расхождения из данных
        const disclosure = norm(await page.locator("#fr-consolidation-note").innerText());
        expect(disclosure).toContain("Консолидация ≠ сумме компаний — требуется сверка");
        expect(disclosure).toContain("строка 020 (янв–фев 2026): в консолидации 32,0 млн, сумма ОПиУ компаний 24,0 млн");
        expect(disclosure).toContain("строка 200 (янв–фев 2026): в консолидации 28,0 млн, сумма ОПиУ компаний 20,0 млн");
        expect(disclosure).toContain("Альфа, строка 010, янв 2026: в консолидации 20,0 млн, в ОПиУ компании 50,0 млн");
        expect(disclosure).toContain("не суммируются и не пересчитываются");

        // ROS 35%: подписана база расчёта, значение не пересчитано
        const rosTile = norm(await page.locator("#fr-summary .fr-tile").nth(3).innerText());
        expect(rosTile).toContain("35,0%");
        expect(rosTile).toContain("база ROS: строка ROS файла");
        expect(rosTile).toContain("прибыль по строке 200 — 28,0 млн ₸");
        expect(rosTile).toContain("до «Расходов 2025 года»");
        expect(rosTile).toContain("выручка 010 — 80,0 млн ₸");

        expect(await page.locator("#fr-opiu .fr-note").count()).toBeLessThanOrEqual(1);
        expect(await page.locator("#fr-consolidation-note.fr-note").count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30000);
  }

  it("sticky-шапка ОПиУ под шапкой/датой на 1440 и статична на 375", async () => {
    const { page, errors } = await open(1440, 600);
    try {
      const g = await page.evaluate(() => {
        const table = document.querySelector("#fr-opiu .fr-table")!;
        const tableAbsTop = table.getBoundingClientRect().top + scrollY;
        scrollTo(0, Math.min(document.documentElement.scrollHeight - innerHeight, Math.round(tableAbsTop + 160)));
        const bar = document.querySelector(".bar")!.getBoundingClientRect();
        const dateline = document.querySelector(".dateline")!.getBoundingClientRect();
        const th = document.querySelector("#fr-opiu thead th")!;
        const cs = getComputedStyle(th);
        const r = th.getBoundingClientRect();
        return { scrollY, barBottom: bar.bottom, datelineBottom: dateline.bottom, thTop: r.top, thPos: cs.position, thZ: Number(cs.zIndex) };
      });
      expect(g.scrollY).toBeGreaterThan(100);
      expect(g.thPos).toBe("sticky");
      expect(g.thZ).toBeLessThan(19);
      expect(g.thTop).toBeGreaterThanOrEqual(g.barBottom - 0.5);
      expect(g.thTop).toBeGreaterThanOrEqual(g.datelineBottom - 0.75);
      expect(Math.abs(g.thTop - g.datelineBottom)).toBeLessThanOrEqual(1.5);

      await page.setViewportSize({ width: 375, height: 900 });
      const mobile = await page.evaluate(() => ({
        positions: [...document.querySelectorAll("#fr-opiu thead th")].map((t) => getComputedStyle(t).position),
        noOverflow: document.documentElement.scrollWidth <= innerWidth
      }));
      expect(mobile.positions.length).toBeGreaterThan(1);
      expect(mobile.positions.every((p) => p === "static")).toBe(true);
      expect(mobile.noOverflow).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);

  it("сверка консолидации игнорирует ±1 ₸ округления, учитывает ВГО из файла и отделяет лишние месяцы компаний", async () => {
    const vgoHtml = renderFinReportsHtml({
      asOfDate: "2026-12-22",
      generatedAt: "2026-12-22 12:00",
      opiu: {
        file: { id: "vgo-1", name: "ФО ВГО.xlsx", uploadedAt: "2026-12-07T12:29:00Z" },
        reports: [
          {
            id: "cons",
            sheetName: "ОПиУ конс.",
            isConsolidated: true,
            organization: "ОПиУ конс.",
            periodLabel: "2026 г.",
            years: [
              { year: "2025", label: "2025 г.", months: ["2025-01"] },
              { year: "2026", label: "2026 г.", months: ["2026-01", "2026-02"] }
            ],
            months: ["2025-01", "2026-01", "2026-02"],
            rows: [
              { code: "010", label: "Выручка", isBold: true, isPercent: false, years: [100_000_000, 150_000_000], months: { "2025-01": 100_000_000, "2026-01": 70_000_000, "2026-02": 80_000_000 }, breakdownKey: "010" },
              { code: "014", label: "Административные расходы", isBold: true, isPercent: false, years: [20_000_000, 30_000_000], months: { "2025-01": 20_000_000, "2026-01": 15_000_000, "2026-02": 15_000_000 }, breakdownKey: "014" },
              { code: "200", label: "Прибыль после налогообложения", isBold: true, isPercent: false, years: [80_000_000, 120_000_000], months: { "2025-01": 80_000_000, "2026-01": 55_000_000, "2026-02": 65_000_000 }, breakdownKey: "200" }
            ],
            breakdowns: {
              "010": {
                key: "010", title: "Выручка", years: [100_000_000, 150_000_000], months: { "2025-01": 100_000_000, "2026-01": 70_000_000, "2026-02": 80_000_000 }, hasGroups: false,
                items: [
                  { label: "Альфа", years: [60_000_000, 90_000_000], months: { "2025-01": 60_000_000, "2026-01": 40_000_000, "2026-02": 50_000_000 } },
                  { label: "Бета", years: [40_000_000, 60_000_000], months: { "2025-01": 40_000_000, "2026-01": 30_000_000, "2026-02": 30_000_000 } }
                ]
              },
              "014": {
                key: "014", title: "Адм. расходы", years: [20_000_000, 30_000_000], months: { "2025-01": 20_000_000, "2026-01": 15_000_000, "2026-02": 15_000_000 }, hasGroups: false,
                items: [
                  { label: "Альфа", years: [12_000_000, 18_000_000], months: { "2025-01": 12_000_000, "2026-01": 9_000_000, "2026-02": 9_000_000 } },
                  { label: "Бета", years: [8_000_000, 12_000_000], months: { "2025-01": 8_000_000, "2026-01": 6_000_000, "2026-02": 6_000_000 } }
                ]
              },
              "200": {
                key: "200", title: "Прибыль", years: [80_000_000, 120_000_000], months: { "2025-01": 80_000_000, "2026-01": 55_000_000, "2026-02": 65_000_000 }, hasGroups: false,
                items: [
                  { label: "Альфа", years: [48_000_000, 72_000_000], months: { "2025-01": 48_000_000, "2026-01": 31_000_000, "2026-02": 41_000_000 } },
                  { label: "Бета", years: [32_000_000, 48_000_000], months: { "2025-01": 32_000_000, "2026-01": 24_000_000, "2026-02": 24_000_000 } }
                ]
              }
            },
            eliminations: {
              byCode: {
                "010": {
                  code: "010", years: [0, 20_000_000], months: { "2026-01": 10_000_000, "2026-02": 10_000_000 },
                  byCompany: [{ label: "Альфа", years: [0, 20_000_000], months: { "2026-01": 10_000_000, "2026-02": 10_000_000 } }]
                },
                "014": {
                  code: "014", years: [0, 20_000_000], months: { "2026-01": 10_000_000, "2026-02": 10_000_000 },
                  byCompany: [{ label: "Бета", years: [0, 20_000_000], months: { "2026-01": 10_000_000, "2026-02": 10_000_000 } }]
                }
              },
              profitImpact: { years: [0, 0], months: {} }
            },
            warnings: []
          },
          {
            id: "alpha",
            sheetName: "ОПиУ_ALPHA",
            organization: "ТОО Тест-Альфа",
            periodLabel: "2026 г.",
            years: [
              // 2025: 60 000 001 (+1 ₸ от округления — должно игнорироваться)
              // 2026: содержит лишний месяц 2026-12 (50 млн выручки и прибыли) сверх консолидации
              { year: "2025", label: "2025", months: ["2025-01"] },
              { year: "2026", label: "2026", months: ["2026-01", "2026-02", "2026-12"] }
            ],
            months: ["2025-01", "2026-01", "2026-02", "2026-12"],
            rows: [
              { code: "010", label: "Выручка", isBold: true, isPercent: false, years: [60_000_001, 160_000_000], months: { "2025-01": 60_000_001, "2026-01": 50_000_000, "2026-02": 60_000_000, "2026-12": 50_000_000 } },
              { code: "014", label: "Адм. расходы", isBold: true, isPercent: false, years: [12_000_000, 18_000_000], months: { "2025-01": 12_000_000, "2026-01": 9_000_000, "2026-02": 9_000_000 } },
              { code: "200", label: "Прибыль", isBold: true, isPercent: false, years: [48_000_001, 142_000_000], months: { "2025-01": 48_000_001, "2026-01": 41_000_000, "2026-02": 51_000_000, "2026-12": 50_000_000 } }
            ],
            breakdowns: {},
            warnings: []
          },
          {
            id: "beta",
            sheetName: "ОПиУ_BETA",
            organization: "ТОО Тест-Бета",
            periodLabel: "2026 г.",
            years: [
              { year: "2025", label: "2025", months: ["2025-01"] },
              { year: "2026", label: "2026", months: ["2026-01", "2026-02"] }
            ],
            months: ["2025-01", "2026-01", "2026-02"],
            rows: [
              { code: "010", label: "Выручка", isBold: true, isPercent: false, years: [40_000_000, 60_000_000], months: { "2025-01": 40_000_000, "2026-01": 30_000_000, "2026-02": 30_000_000 } },
              { code: "014", label: "Адм. расходы", isBold: true, isPercent: false, years: [8_000_000, 32_000_000], months: { "2025-01": 8_000_000, "2026-01": 16_000_000, "2026-02": 16_000_000 } },
              { code: "200", label: "Прибыль", isBold: true, isPercent: false, years: [32_000_000, 28_000_000], months: { "2025-01": 32_000_000, "2026-01": 14_000_000, "2026-02": 14_000_000 } }
            ],
            breakdowns: {},
            warnings: []
          }
        ]
      }
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      await page.setContent(vgoHtml);
      const text = norm(await page.locator("#fr-consolidation-note").innerText());
      // Нет ложного ±1 ₸ за 2025 год
      expect(text).not.toContain("2025");
      // ВГО учтено и показано из файла, а не «причины не расшифрованы»
      expect(text).toContain("Исключения ВГО из нижней таблицы файла");
      expect(text).toContain("выручка 010 — 20,0 млн");
      expect(text).toContain("адм. расходы 014 — 20,0 млн");
      expect(text).not.toContain("Причины расхождений в файле не расшифрованы");
      // Лишний месяц декабрь выделен отдельно
      expect(text).toContain("Месяцы в ОПиУ компаний, не вошедшие в консолидацию");
      expect(text).toContain("ТОО Тест-Альфа (дек 2026: выручка 50,0 млн, прибыль 50,0 млн)");
      // За совпадающий период после ВГО остаточных годовых и помесячных расхождений нет
      expect(text).not.toContain("Остаточные расхождения по компаниям и месяцам");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);
});
