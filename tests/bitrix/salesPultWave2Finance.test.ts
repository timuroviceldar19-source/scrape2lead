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
    it(`мост «с НДС → без НДС → маржа», честные базы склада/дебиторки и один контур прибыли на ${width}`, async () => {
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

        // Один ведущий контур прибыли: без НДС (основная база) + вторая база только в мосту/таблице
        expect(await page.locator("#profitMain").count()).toBe(1);
        expect(await page.locator("#f-pnl .fin-tile").count()).toBe(0);
        expect(await page.locator("#f-pnl .fin-pnl .r.body.total").count()).toBe(1);
        const main = norm(await page.locator("#profitMain").innerText());
        expect(main).toContain("Прибыль без НДС");
        expect(main).toContain("Ноябрь 2026");
        expect(main).toContain("28,1%");
        expect(main).toContain("1,2 млн ₸");
        expect(main).toContain("1 210 344,83 ₸");
        expect(main).toContain("основная база");

        // Мост прибыли: две базы рядом, без пересчёта формул НДС
        const bridge = page.locator("#profitBridge");
        expect(await bridge.isVisible()).toBe(true);
        const bridgeText = norm(await bridge.innerText());
        expect(bridgeText).toContain("Мост прибыли");
        expect(bridgeText).toContain("С НДС");
        expect(bridgeText).toContain("Без НДС");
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
        expect(bridgeText).toContain("Δ прибыли между базами (с НДС − без НДС)");
        expect(bridgeText).toContain("174 655,17 ₸");
        expect(bridgeText).toContain("не расчёт НДС");
        expect(bridgeText).toContain("Разные базы: счета бухгалтерии vs отчёт о реализации (без НДС)");
        expect(bridgeText).toContain("требуется сверка");

        // Заголовок и таблица второй базы (с НДС) сохранены с явными подписями
        const pnlHead = norm(await page.locator("#f-pnl .block-head").innerText());
        expect(pnlHead).toContain("Прибыль: 1–16 ноября · с НДС");
        expect(pnlHead).toContain("по счетам бухгалтерии · предварительно (1–16 ноября) · 2026");
        const pnlLead = norm(await page.locator("#f-pnl .lead").innerText());
        expect(pnlLead).toContain("Выручка с НДС");
        expect(pnlLead).toContain("прибыль с НДС");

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

  it("без отчёта о реализации мост честно показывает отсутствие второй базы, без выдуманных чисел", async () => {
    const finance = await financeViewWithHistory();
    const { page, errors } = await open(renderFinanceHtml({
      asOfDate: "2026-11-17",
      generatedAt: "2026-11-17 12:15 (UTC+5)",
      finance: { ...finance, realization: undefined }
    }), 1440);
    try {
      const main = norm(await page.locator("#profitMain").innerText());
      expect(main).toContain("Прибыль с НДС");
      expect(main).toContain("счета бухгалтерии (с НДС)");
      const bridgeText = norm(await page.locator("#profitBridge").innerText());
      expect(bridgeText).toContain("Отчёт о реализации (без НДС) не загружен");
      expect(bridgeText).not.toContain("Маржа");
      expect(bridgeText).not.toContain("Δ прибыли");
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
});
