import { describe, it, expect } from "vitest";
import { renderMarketHtml, renderPultHtml, renderRegisterHtml, type RegisterPagePayload } from "../../src/bitrix/salesPult/site.js";
import type { SalesPultPayload } from "../../src/bitrix/salesPult/types.js";
import type { RegisterView } from "../../src/bitrix/salesPult/register/types.js";
import fs from "node:fs";

describe("salesPult tabs & standalone register page rendering", () => {
  const basePayload: SalesPultPayload = JSON.parse(
    fs.readFileSync("tests/fixtures/sales-pult/midday.json", "utf8")
  );

  const fixtureRegisterWithTag: RegisterView = {
    file: "ОП 28.10.26.xlsx",
    asOf: "2026-10-28",
    month: "2026-10",
    total: {
      sale: 293000000,
      val: 78500000,
      bonusMop: 2350000,
      bonusRop: 390000,
      contracts: 84,
      plan: 250000000,
      b2bPlan: 40000000,
      b2bSale: 35000000
    },
    daily: [{ d: "2026-10-01", sale: 10000000 }],
    managers: [
      {
        name: "Эльмира",
        sale: 50000000,
        val: 15000000,
        margin: 0.3,
        bonus: 450000,
        plan: 30000000,
        contracts: 12,
        missCount: 0,
        missSum: 0,
        rows: []
      }
    ],
    mix: [
      {
        kind: "Интерактивные панели",
        group: "ИП",
        sale: 118400000,
        val: 35000000,
        qty: 50,
        contracts: 30
      }
    ],
    channels: [{ name: "ЗЦП", sale: 100000000, val: 30000000, contracts: 25 }],
    groups: [
      { g: "ИП", sale: 118400000, val: 35000000 },
      { g: "КТ", sale: 174500000, val: 43500000 }
    ],
    missing: [],
    crmExtra: 0,
    rows: [
      {
        date: "2026-10-01",
        type: "зцп",
        customer: "ТЕСТ-МЕТКА-РЕЕСТРА",
        qty: 2,
        product: "панель",
        cost: 500000,
        extras: 0,
        sale: 1200000,
        portal: 1200000,
        val: 200000,
        bonusMop: 6000,
        bonusRop: 1000,
        manager: "Эльмира",
        note: null,
        group: "ИП",
        kind: "Интерактивные панели",
        channel: "Запрос ценовых предложений"
      }
    ]
  };

  it("renders header sections: today, revenue page, plans and a standalone market link", () => {
    const html = renderPultHtml(basePayload);

    expect(html).toContain('nav class="sections" aria-label="Разделы"');
    expect(html).toContain('href="#pult" data-t="pult"');
    expect(html).toContain('href="./reg.html"');
    expect(html).toContain('href="#plans-ip" data-t="plans"');
    expect(html).toContain('<a href="./market.html">Рынок</a>');
    expect(html).not.toContain('data-t="market"');
    expect(html).not.toContain('href="#ip" data-t="market"');
    expect(html).toContain('id="productSwitch"');

    // Pult page has only pult and other inline tabs, NO market panes and NO tab-reg container
    expect(html).toContain('id="tab-pult"');
    expect(html).not.toContain('id="tab-ip"');
    expect(html).not.toContain('id="tab-kt"');
    expect(html).not.toContain('id="marketMonths"');
    expect(html).not.toContain('id="tab-reg"');
  });

  const CYRILLIC_VAL_WORD = /(?:^|[^а-яёА-ЯЁ])вал(?:[^а-яёА-ЯЁ]|$)/i;
  const CYRILLIC_BONUS_WORD = /(?:^|[^а-яёА-ЯЁ])бонус/i;

  it("renderPultHtml never contains register fixture tag, val or bonus", () => {
    // Even if register property is somehow passed into payload, renderPultHtml strips it
    const testPayload = {
      ...basePayload,
      register: fixtureRegisterWithTag
    } as any;

    const html = renderPultHtml(testPayload);

    expect(html).not.toContain("ТЕСТ-МЕТКА-РЕЕСТРА");
    expect(html).not.toMatch(CYRILLIC_VAL_WORD);
    expect(html).not.toMatch(CYRILLIC_BONUS_WORD);
    expect(html).not.toContain('"register"');
  });

  it("renderRegisterHtml contains fixture tag, val, bonus, and has NO TV button or tv=1", () => {
    const regPayload: RegisterPagePayload = {
      asOfDate: "2026-10-28",
      generatedAt: "2026-10-28 15:30 (UTC+5)",
      portal: "ft3.bitrix24.kz",
      pultUrl: "https://f3-pult.pages.dev",
      register: fixtureRegisterWithTag
    };

    const regHtml = renderRegisterHtml(regPayload);

    // Contains register test tag
    expect(regHtml).toContain("ТЕСТ-МЕТКА-РЕЕСТРА");
    // Contains val and bonus
    expect(regHtml).toMatch(CYRILLIC_VAL_WORD);
    expect(regHtml).toMatch(CYRILLIC_BONUS_WORD);
    // Standalone container
    expect(regHtml).toContain('id="tab-reg"');
    // Navigation back to pult
    expect(regHtml).toContain('href="./#pult"');
    expect(regHtml).toContain('href="./#plans-ip"');
    expect(regHtml).toContain('href="./market.html"');
    // Footer notice
    expect(regHtml).toContain("Только для руководства · отдельная страница, на ТВ не выводится");

    // ABSOLUTELY NO TV mode controls or handlers on reg page
    expect(regHtml).not.toContain('id="tvBtn"');
    expect(regHtml).not.toContain("tv=1");
    expect(regHtml).not.toContain("toggleTv");
  });

  it("moves periods switch to dateline and keeps period buttons available", () => {
    const html = renderPultHtml(basePayload);
    expect(html).toContain('nav class="periods" id="periodsNav" aria-label="Период"');
    expect(html).toContain('data-p="day"');
    expect(html).toContain('data-p="week"');
    expect(html).toContain('data-p="month"');
  });

  it("removes TV mode completely from the pult: no TV controls, scenes, or body.tv rules", () => {
    const html = renderPultHtml(basePayload);
    expect(html).not.toContain('id="tvBtn"');
    expect(html).not.toContain('id="scenes"');
    expect(html).not.toContain("tv-cycle");
    expect(html).not.toContain("tvCycle");
    expect(html).not.toContain("tv=1");
    expect(html).not.toContain("SCENES");
    expect(html).not.toContain("toggleTv");
    expect(html).not.toContain("fitTv");
    expect(html).not.toContain("hasTvParam");
    expect(html).not.toMatch(/body\.tv/);
    expect(html).toContain("клавиши 1 2 3");
    expect(html).not.toContain("1 2 3 и T");
  });

  it("handles market error gracefully on the standalone market page", () => {
    const market = {
      educationPending: {},
      asOf: "2026-10-28",
      months: [],
      ip: null,
      kt: null,
      error: "Данные рынка ещё собираются."
    };
    const marketHtml = renderMarketHtml({
      asOfDate: basePayload.asOfDate,
      generatedAt: basePayload.generatedAt,
      portal: basePayload.portal,
      pultUrl: basePayload.pultUrl,
      market
    });
    expect(marketHtml).toContain("Данные рынка ещё собираются.");
    expect(marketHtml).toContain('id="tab-ip"');
    expect(marketHtml).toContain('id="tab-kt"');

    const pultHtml = renderPultHtml({ ...basePayload, market });
    const embedded = JSON.parse(/const PAYLOAD = (.*?);\s*const VIEW/s.exec(pultHtml)![1]);
    expect(embedded).not.toHaveProperty("market");
  });
});
