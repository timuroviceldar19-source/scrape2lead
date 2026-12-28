import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { buildRadarView, type RadarRawDeal } from "../../src/bitrix/salesPult/radar/aggregate.js";
import { filterRadarForManager } from "../../src/bitrix/salesPult/radar/filter.js";
import type { NormalizedPlanDeal } from "../../src/bitrix/salesPult/plans/types.js";
import { radarLot, RADAR_MANAGER_NAMES, RADAR_PORTAL } from "../fixtures/sales-pult/radarMissed.js";
import { fixture } from "../fixtures/sales-pult/contracts.js";
import { renderPultHtml, type RegisterPagePayload } from "../../src/bitrix/salesPult/site.js";
import { buildManagerVariant, renderManagerVariant } from "../../src/bitrix/salesPult/variants/manager.js";

const AS_OF_DATE = "2026-11-21";
const AS_OF_TIME = "2026-11-21T09:49:30+05:00";
const CLOCK = new Date("2026-11-21T09:49:30+05:00");

function failedPlan(
  overrides: Partial<NormalizedPlanDeal> & {
    id: string;
    planNumber: string;
    group: "ИП" | "КТ";
    sum: number;
    managerId: string;
  }
): NormalizedPlanDeal {
  const managerName = overrides.managerId === "s" ? "Алия Тестовая" : "Борис Тестовый";
  return {
    dealUrl: `https://f3.bitrix24.kz/crm/deal/details/${overrides.id}/`,
    planUrl: `https://procurement.gov.kz/ru/registry/plan/${overrides.planNumber}`,
    month: "2026-11",
    customerName: "КГУ «Тестовая школа»",
    customerBin: "010203040506",
    itemName: overrides.group === "КТ" ? "Ноутбук тестовый" : "Интерактивная панель тестовая",
    truCode: "262030.100.000021",
    kind: overrides.group === "КТ" ? "Ноутбуки" : "Интерактивные панели",
    qty: 1,
    price: overrides.sum,
    method: "Запрос ценовых предложений",
    portalStatus: "Закупка не состоялась",
    managerName,
    isNewStage: false,
    outcomeCategory: "cancelled",
    outcomeKey: "failed:закупка не состоялась",
    dateCreate: "2026-10-01",
    isOpen: false,
    isWonCrm: false,
    isLostCrm: false,
    ...overrides,
    id: overrides.id,
    planNumber: overrides.planNumber,
    group: overrides.group,
    sum: overrides.sum,
    managerId: overrides.managerId
  };
}

describe("Wave 2 Radar: дедупликация закупок и сводные лоты", () => {
  it("схлопывает дубли «Второго шанса» по закупке (лот GZ-8109 ↔ план 42700100) и считает KPI без дублей", () => {
    // Аудит: ИП 4 / 39,4 млн дублей → 2 / 19,7 (12,5×2 + 7,2×2); КТ 2 / 11,2 → 1 / 5,6.
    const lotA = radarLot({
      ID: "8301",
      ORIGIN_ID: "gz-lot:GZ-8109",
      ASSIGNED_BY_ID: "s",
      OPPORTUNITY: "12500000",
      status: "Закупка не состоялась",
      UF_CRM_6627AEBD54B8D: "Интерактивная панель 75",
      UF_CRM_6627AEBD72587: "КГУ «Школа-лицей №1»",
      UF_CRM_S2L_LINKED_PLANS: ["4301"]
    });
    const planA = failedPlan({
      id: "4301",
      planNumber: "42700100",
      group: "ИП",
      managerId: "s",
      sum: 12_500_000
    });

    const lotB = radarLot({
      ID: "8302",
      ORIGIN_ID: "gz-lot:GZ-8200",
      ASSIGNED_BY_ID: "s",
      OPPORTUNITY: "7200000",
      status: "Закупка не состоялась",
      UF_CRM_6627AEBD54B8D: "Интерактивная доска 65",
      UF_CRM_6627AEBD72587: "КГУ «Школа-лицей №2»"
    });
    const planB = failedPlan({
      id: "4302",
      planNumber: "42700200",
      group: "ИП",
      managerId: "s",
      sum: 7_200_000
    });

    const lotKt = radarLot({
      ID: "8303",
      ORIGIN_ID: "gz-lot:GZ-9001",
      ASSIGNED_BY_ID: "t",
      OPPORTUNITY: "5600000",
      status: "Закупка не состоялась",
      UF_CRM_6627AEBD54B8D: "Ноутбук Core i5",
      UF_CRM_6627AEBD72587: "ГККП «Больница»",
      UF_CRM_S2L_LINKED_PLANS: ["4303"]
    });
    const planKt = failedPlan({
      id: "4303",
      planNumber: "42700900",
      group: "КТ",
      managerId: "t",
      sum: 5_600_000
    });

    const view = buildRadarView({
      lotDeals: [lotA, lotB, lotKt],
      planDeals: [planA, planB, planKt],
      asOfDate: AS_OF_DATE,
      asOfTime: AS_OF_TIME,
      portal: RADAR_PORTAL,
      managerNames: RADAR_MANAGER_NAMES,
      // Вторая связка приходит из lotLinkedPlansByNumber (как после attachPlanLotLinksForPult).
      lotLinkedPlansByNumber: new Map([
        [
          "GZ-8200",
          [
            {
              id: "4302",
              dealUrl: "https://f3.bitrix24.kz/crm/deal/details/4302/",
              planNumber: "42700200",
              managerId: "s",
              managerName: "Алия Тестовая",
              sum: 7_200_000
            }
          ]
        ]
      ])
    });

    // ИП: 2 уникальные закупки, лоты приоритетнее планов, суммы не удваиваются.
    expect(view.ip.secondChance.map((c) => c.id)).toEqual(["8301", "8302"]);
    expect(view.ip.secondChance.map((c) => c.sum)).toEqual([12_500_000, 7_200_000]);
    expect(view.ip.secondChance.every((c) => c.sourceType === "lot")).toBe(true);
    expect(view.ip.secondChance[0].linkedPlans?.map((p) => p.planNumber)).toEqual(["42700100"]);
    expect(view.ip.kpis.secondChanceCount).toBe(2);
    expect(view.ip.kpis.secondChanceSum).toBe(19_700_000);
    expect(view.ip.kpis.totalCount).toBe(2);
    expect(view.ip.kpis.totalSum).toBe(19_700_000);

    // КТ: 2 / 11,2 → 1 / 5,6.
    expect(view.kt.secondChance).toHaveLength(1);
    expect(view.kt.secondChance[0].id).toBe("8303");
    expect(view.kt.secondChance[0].sum).toBe(5_600_000);
    expect(view.kt.kpis.secondChanceCount).toBe(1);
    expect(view.kt.kpis.secondChanceSum).toBe(5_600_000);
    expect(view.kt.kpis.totalCount).toBe(1);
    expect(view.kt.kpis.totalSum).toBe(5_600_000);
  });

  it("сводный лот: одна карточка на закупку, сумма = Σ связанных планов, дубли не удваивают KPI", () => {
    const consolidatedOrigins = [
      {
        id: "p4801",
        dealUrl: "https://f3.bitrix24.kz/crm/deal/details/p4801/",
        planNumber: "4801",
        managerId: "s",
        managerName: "Алия Тестовая",
        sum: 48_000_000,
        itemName: "Интерактивная панель 86"
      },
      {
        id: "p8501",
        dealUrl: "https://f3.bitrix24.kz/crm/deal/details/p8501/",
        planNumber: "8501",
        managerId: "s",
        managerName: "Алия Тестовая",
        sum: 8_500_000,
        itemName: "Интерактивная панель 75"
      },
      {
        id: "p1801",
        dealUrl: "https://f3.bitrix24.kz/crm/deal/details/p1801/",
        planNumber: "1801",
        managerId: "t",
        managerName: "Борис Тестовый",
        sum: 18_000_000,
        itemName: "Интерактивная панель 65"
      }
    ];

    // Дубль сводного лота (другая сделка/сумма, тот же номер закупки) + карточка плана не должны размножать лот.
    const activeLotFirst = radarLot({
      ID: "9301",
      ORIGIN_ID: "gz-lot:9301-ОЛ-ОИ2",
      ASSIGNED_BY_ID: "s",
      OPPORTUNITY: "36400000",
      window: "2026-11-18 09:00 — 2026-11-21 18:00",
      UF_CRM_6627AEBD54B8D: "Интерактивная панель Сводная 9101",
      UF_CRM_6627AEBD72587: "КГУ «Школа-лицей №1»"
    });
    const activeLotDup = { ...activeLotFirst, ID: "9302", OPPORTUNITY: "38100000" };

    // Второй шанс: аудит 16,5 против суммы планов 14,7 (9,0 + 5,7).
    const failedConsolidated = radarLot({
      ID: "9303",
      ORIGIN_ID: "gz-lot:9303-ОЛ-ОИ2",
      ASSIGNED_BY_ID: "t",
      OPPORTUNITY: "16500000",
      status: "Закупка не состоялась",
      UF_CRM_6627AEBD54B8D: "Интерактивная панель Сводная 9102",
      UF_CRM_6627AEBD72587: "ГККП «Колледж»"
    });
    const failedOrigins = [
      {
        id: "p9001",
        dealUrl: "https://f3.bitrix24.kz/crm/deal/details/p9001/",
        planNumber: "9001",
        managerId: "t",
        managerName: "Борис Тестовый",
        sum: 9_000_000
      },
      {
        id: "p5701",
        dealUrl: "https://f3.bitrix24.kz/crm/deal/details/p5701/",
        planNumber: "5701",
        managerId: "t",
        managerName: "Борис Тестовый",
        sum: 5_700_000
      }
    ];

    const view = buildRadarView({
      lotDeals: [activeLotFirst, activeLotDup, failedConsolidated],
      asOfDate: AS_OF_DATE,
      asOfTime: AS_OF_TIME,
      portal: RADAR_PORTAL,
      managerNames: RADAR_MANAGER_NAMES,
      lotLinkedPlansByNumber: new Map([
        ["9301-ОЛ-ОИ2", consolidatedOrigins],
        ["9303-ОЛ-ОИ2", failedOrigins]
      ])
    });

    // Активный сводный лот: 36,4 → 74,5 (48,0 + 8,5 + 18,0), один владелец, одна карточка.
    expect(view.ip.submitToday).toHaveLength(1);
    const active = view.ip.submitToday[0];
    expect(active.id).toBe("9301");
    expect(active.isConsolidated).toBe(true);
    expect(active.sum).toBe(74_500_000);
    expect(active.linkedPlanCount).toBe(3);
    expect(active.managerId).toBe("s");
    expect(active.linkedPlans?.reduce((acc, p) => acc + p.sum, 0)).toBe(74_500_000);

    // Второй шанс: 16,5 → 14,7 (9,0 + 5,7), не дублируется.
    expect(view.ip.secondChance).toHaveLength(1);
    expect(view.ip.secondChance[0].id).toBe("9303");
    expect(view.ip.secondChance[0].isConsolidated).toBe(true);
    expect(view.ip.secondChance[0].sum).toBe(14_700_000);
    expect(view.ip.secondChance[0].linkedPlanCount).toBe(2);
    expect(view.ip.kpis.secondChanceCount).toBe(1);
    expect(view.ip.kpis.secondChanceSum).toBe(14_700_000);

    // KPI по дедуплицированным спискам: 1 + 1 карточка, 74,5 + 14,7 = 89,2.
    expect(view.ip.kpis.totalCount).toBe(2);
    expect(view.ip.kpis.totalSum).toBe(89_200_000);
    expect(view.ip.kpis.submitCount).toBe(1);
    expect(view.ip.kpis.submitSum).toBe(74_500_000);
  });

  it("вид менеджера по сводному лоту показывает только его планы и их сумму", () => {
    const origins = [
      {
        id: "p1",
        dealUrl: "https://f3.bitrix24.kz/crm/deal/details/p1/",
        planNumber: "4801",
        managerId: "s",
        managerName: "Алия Тестовая",
        sum: 48_000_000
      },
      {
        id: "p2",
        dealUrl: "https://f3.bitrix24.kz/crm/deal/details/p2/",
        planNumber: "8501",
        managerId: "s",
        managerName: "Алия Тестовая",
        sum: 8_500_000
      },
      {
        id: "p3",
        dealUrl: "https://f3.bitrix24.kz/crm/deal/details/p3/",
        planNumber: "1801",
        managerId: "t",
        managerName: "Борис Тестовый",
        sum: 18_000_000
      }
    ];
    const view = buildRadarView({
      lotDeals: [
        radarLot({
          ID: "9401",
          ORIGIN_ID: "gz-lot:9401-ОЛ-ОИ2",
          ASSIGNED_BY_ID: "s",
          OPPORTUNITY: "36400000",
          window: "2026-11-18 09:00 — 2026-11-21 18:00",
          UF_CRM_6627AEBD54B8D: "Интерактивная панель Сводная 9401"
        })
      ],
      asOfDate: AS_OF_DATE,
      asOfTime: AS_OF_TIME,
      portal: RADAR_PORTAL,
      managerNames: RADAR_MANAGER_NAMES,
      lotLinkedPlansByNumber: new Map([["9401-ОЛ-ОИ2", origins]])
    });

    const filtered = filterRadarForManager(view, "s");
    expect(filtered.ip.submitToday).toHaveLength(1);
    const card = filtered.ip.submitToday[0];
    expect(card.sum).toBe(56_500_000);
    expect(card.isConsolidated).toBe(true);
    expect(card.linkedPlanCount).toBe(3);
    expect(card.foreignPlanCount).toBe(1);
    expect(card.linkedPlans?.map((p) => p.planNumber)).toEqual(["4801", "8501"]);
    expect(card.linkedPlans?.every((p) => p.managerId === undefined)).toBe(true);
    expect(filtered.ip.kpis.totalSum).toBe(56_500_000);

    // Сумма исходного вида не испорчена фильтрацией.
    expect(view.ip.submitToday[0].sum).toBe(74_500_000);
  });
});

// ---------- Browser UI ----------

let browser: Browser;
let dir: string;
beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-wave2-radar-"));
});
afterAll(async () => {
  await browser?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function writePage(name: string, html: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, html);
  return pathToFileURL(file).href;
}

function wave2View() {
  const origins = [
    {
      id: "p1001",
      dealUrl: "https://f3.bitrix24.kz/crm/deal/details/p1001/",
      planNumber: "1001",
      managerId: "s",
      managerName: "Алия Тестовая",
      sum: 48_000_000,
      itemName: "Интерактивная панель 86"
    },
    {
      id: "p1002",
      dealUrl: "https://f3.bitrix24.kz/crm/deal/details/p1002/",
      planNumber: "1002",
      managerId: "s",
      managerName: "Алия Тестовая",
      sum: 8_500_000,
      itemName: "Интерактивная панель 75"
    },
    {
      id: "p1003",
      dealUrl: "https://f3.bitrix24.kz/crm/deal/details/p1003/",
      planNumber: "1003",
      managerId: "t",
      managerName: "Борис Тестовый",
      sum: 18_000_000,
      itemName: "Интерактивная панель 65"
    }
  ];

  const lots: RadarRawDeal[] = [
    // Сводный лот 9101: сумма сделки 36,4 млн, но по планам 48,0 + 8,5 + 18,0 = 74,5 млн.
    radarLot({
      ID: "9201",
      ORIGIN_ID: "gz-lot:9101-ОЛ-ОИ2",
      ASSIGNED_BY_ID: "s",
      OPPORTUNITY: "36400000",
      UF_CRM_6627AEBD54B8D: "Панель Сводная 9101",
      UF_CRM_6627AEBD72587: "КГУ «Школа-лицей №1»",
      COMMENTS: [
        "Приём заявок: 2026-11-18 09:00 — 2026-11-21 18:00 (время Алматы)",
        "Заказчик: КГУ «Школа-лицей №1» (БИН 010203040506)",
        "Статус: Опубликован (прием заявок)",
        "Лот: https://procurement.gov.kz/ru/registry/lots/9101"
      ].join("\n")
    }),
    // Обычный лот Бориса для поиска и копирования (ИП, чтобы попадать в #radar-ip).
    radarLot({
      ID: "9203",
      ASSIGNED_BY_ID: "t",
      OPPORTUNITY: "5000000",
      window: "2026-11-19 10:00 — 2026-11-22 10:00",
      UF_CRM_6627AEBD54B8D: "Доска Поиск Целевой",
      UF_CRM_6627AEBD72587: "ТОО «Вектор Поиска» (БИН 112233445566)"
    }),
    // Обсуждение Алии.
    radarLot({
      ID: "9205",
      ASSIGNED_BY_ID: "s",
      OPPORTUNITY: "2000000",
      status: "Опубликован",
      window: "2026-11-25 09:00 — 2026-11-30 18:00",
      UF_CRM_6627AEBD54B8D: "Доска Обсуждение Альфа",
      UF_CRM_6627AEBD72587: "КГУ «Гимназия Альфа»"
    }),
    // Второй шанс Бориса.
    radarLot({
      ID: "9206",
      ORIGIN_ID: "gz-lot:GZ-8109",
      ASSIGNED_BY_ID: "t",
      OPPORTUNITY: "7200000",
      status: "Закупка не состоялась",
      UF_CRM_6627AEBD54B8D: "Панель Второй Шанс",
      UF_CRM_6627AEBD72587: "КГУ «Школа Повторная»",
      COMMENTS: [
        "Статус: Закупка не состоялась",
        "Лот: https://procurement.gov.kz/ru/registry/lots/8109"
      ].join("\n")
    }),
    // Пропущенный срок Алии.
    radarLot({
      ID: "9208",
      ASSIGNED_BY_ID: "s",
      OPPORTUNITY: "3000000",
      window: "2026-11-16 09:00 — 2026-11-20 18:00",
      UF_CRM_6627AEBD54B8D: "Панель Пропущенная Срок",
      UF_CRM_6627AEBD72587: "КГУ «Школа Пропуск» (БИН 445566778899)"
    })
  ];

  return buildRadarView({
    lotDeals: lots,
    asOfDate: AS_OF_DATE,
    asOfTime: AS_OF_TIME,
    portal: RADAR_PORTAL,
    managerNames: RADAR_MANAGER_NAMES,
    lotLinkedPlansByNumber: new Map([["9101-ОЛ-ОИ2", origins]])
  });
}

function wave2Payloads() {
  const f = fixture();
  f.payload.portal = RADAR_PORTAL;
  f.payload.radar = wave2View();
  const reg: RegisterPagePayload = {
    asOfDate: f.payload.asOfDate,
    generatedAt: f.payload.generatedAt,
    portal: RADAR_PORTAL,
    register: f.register
  };
  return { pult: f.payload, reg };
}

async function openPage(width: number, opts: { me?: string } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (r) =>
    r.fulfill({ status: 200, contentType: "text/css", body: "" })
  );
  await page.clock.install({ time: CLOCK });
  await page.addInitScript(() => {
    type Timer = (fn: unknown, ms?: number, ...rest: unknown[]) => unknown;
    const w = window as unknown as { setInterval: Timer; setTimeout: Timer; __copiedText: string };
    w.__copiedText = "";
    const si = w.setInterval.bind(window);
    const st = w.setTimeout.bind(window);
    w.setInterval = (fn, ms, ...rest) => si(fn, ms, ...rest);
    w.setTimeout = (fn, ms, ...rest) => (ms === 15 * 60 * 1000 ? 0 : st(fn, ms, ...rest));
    try {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            w.__copiedText = String(text);
          }
        }
      });
    } catch { /* Оставим нативный clipboard. */ }
  });
  if (opts.me !== undefined) {
    const me = opts.me;
    await page.addInitScript((id) => {
      try { localStorage.setItem("pult-me", id); } catch { /* нет хранилища */ }
    }, me);
  }
  return { page, errors };
}

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

async function hashParams(page: Page): Promise<{ q?: string; f?: string; raw: string }> {
  return page.evaluate(() => {
    const raw = location.hash;
    const idx = raw.indexOf("?");
    const obj: Record<string, string> = {};
    if (idx >= 0) {
      new URLSearchParams(raw.slice(idx + 1)).forEach((v, k) => { obj[k] = v; });
    }
    return { ...obj, raw };
  });
}

const copiedText = (page: Page) => page.evaluate(() => (window as unknown as { __copiedText?: string }).__copiedText || "");

describe("Wave 2 Radar Browser UI: «Скопировать для чата»", () => {
  for (const width of [1440, 375]) {
    it(`кнопка есть на каждой карточке, включая сводный лот, и копирует текст для чата на ${width}`, async () => {
      const { pult } = wave2Payloads();
      const url = writePage(`wave2-copy-${width}.html`, renderPultHtml(pult));
      const { page, errors } = await openPage(width);
      try {
        await page.goto(`${url}#radar-ip`);
        const tab = page.locator("#tab-radar-ip");
        await expect.poll(() => tab.locator(".radar-card").count()).toBe(4);

        const cards = tab.locator(".radar-card");
        for (let i = 0; i < await cards.count(); i++) {
          const btn = cards.nth(i).locator("button[data-radar-copy]");
          expect(await btn.count()).toBe(1);
          expect(await btn.innerText()).toContain("Скопировать для чата");
        }

        // Сводный лот: копия содержит лот, заказчика, сумму Σ планов, срок, запас времени и ссылку.
        const consolidated = tab.locator('.radar-card[data-deal-id="9201"]');
        expect(await consolidated.innerText()).toContain("74,5\u00a0млн\u00a0₸");
        await consolidated.locator("button[data-radar-copy]").click();
        await expect.poll(() => consolidated.locator(".radar-copy-status").innerText()).toBe("Скопировано");
        const consolidatedCopy = await copiedText(page);
        expect(consolidatedCopy).toContain("Лот 9101-ОЛ-ОИ2");
        expect(consolidatedCopy).toContain("Панель Сводная 9101");
        expect(consolidatedCopy).toContain("КГУ «Школа-лицей №1»");
        expect(consolidatedCopy).toContain("БИН 010203040506");
        expect(consolidatedCopy).toContain("74,5\u00a0млн\u00a0₸");
        expect(consolidatedCopy).toContain("21.11.2026 18:00");
        expect(consolidatedCopy).toMatch(/Запас времени: осталось 8 ч/);
        expect(consolidatedCopy).toContain("https://procurement.gov.kz/ru/registry/lots/9101");

        // Обычный активный лот.
        const regular = tab.locator('.radar-card[data-deal-id="9203"]');
        await regular.locator("button[data-radar-copy]").click();
        await expect.poll(() => regular.locator(".radar-copy-status").innerText()).toBe("Скопировано");
        const regularCopy = await copiedText(page);
        expect(regularCopy).toContain("Доска Поиск Целевой");
        expect(regularCopy).toContain("ТОО «Вектор Поиска»");
        expect(regularCopy).toContain("112233445566");
        expect(regularCopy).toContain("5,0\u00a0млн\u00a0₸");
        expect(regularCopy).toContain("22.11.2026 10:00");
        expect(regularCopy).toMatch(/Запас времени: осталось 1 д/);
        expect(regularCopy).toMatch(/https:\/\/procurement\.gov\.kz\/ru\/registry\/lots\/9203$/);

        // Второй шанс: срок и запас подписаны как несостоявшаяся закупка, ссылка на месте.
        const second = tab.locator('.radar-card[data-deal-id="9206"]');
        await second.locator("button[data-radar-copy]").click();
        await expect.poll(() => second.locator(".radar-copy-status").innerText()).toBe("Скопировано");
        const secondCopy = await copiedText(page);
        expect(secondCopy).toContain("Лот GZ-8109");
        expect(secondCopy).toContain("Панель Второй Шанс");
        expect(secondCopy).toContain("7,2\u00a0млн\u00a0₸");
        expect(secondCopy).toContain("закупка не состоялась");
        expect(secondCopy).toContain("https://procurement.gov.kz/ru/registry/lots/8109");

        // Пропущенный срок тоже с кнопкой копирования.
        await tab.locator("details.radar-missed summary").click();
        const missedRow = tab.locator('.radar-missed-row[data-deal-id="9208"]');
        expect(await missedRow.locator("button[data-radar-copy]").count()).toBe(1);
        await missedRow.locator("button[data-radar-copy]").click();
        await expect.poll(() => missedRow.locator(".radar-copy-status").innerText()).toBe("Скопировано");
        const missedCopy = await copiedText(page);
        expect(missedCopy).toContain("Панель Пропущенная Срок");
        expect(missedCopy).toContain("3,0\u00a0млн\u00a0₸");
        expect(missedCopy).toContain("https://procurement.gov.kz/ru/registry/lots/9208");

        expect(await noOverflow(page)).toBe(true);
        expect(errors).toEqual([]);
      } finally { await page.close(); }
    }, 60000);
  }
});

describe("Wave 2 Radar Browser UI: KPI поиска и ?q= в hash", () => {
  it("вход по #radar-ip?q=… фильтрует список, считает KPI по найденному и подписывает блок", async () => {
    const { pult } = wave2Payloads();
    const url = writePage("wave2-deeplink-q.html", renderPultHtml(pult));
    const { page, errors } = await openPage(1440);
    try {
      // Без запроса — глобальные KPI.
      await page.goto(`${url}#radar-ip`);
      const tab = page.locator("#tab-radar-ip");
      await expect.poll(() => tab.locator(".radar-card").count()).toBe(4);
      const totalTile = tab.locator(".radar-kpis .tile").first();
      expect(await totalTile.innerText()).toMatch(/4\s+лота/);
      expect(await totalTile.innerText()).toContain("88,7\u00a0млн\u00a0₸");
      expect(await tab.locator('[data-radar-counter="missed"]').innerText()).toContain("3,0\u00a0млн\u00a0₸");
      expect(await tab.locator(".radar-kpi-caption").count()).toBe(0);
      expect(await tab.innerText()).not.toContain("Найдено по запросу");

      // Вход по ссылке с q: только найденные карточки и KPI по ним.
      await page.goto(`${url}#radar-ip?q=${encodeURIComponent("Целевой")}`);
      await expect.poll(() => tab.locator(".radar-search-input").inputValue()).toBe("Целевой");
      await expect.poll(() => tab.locator(".radar-card").count()).toBe(1);
      expect(await tab.locator('.radar-card[data-deal-id="9203"]').count()).toBe(1);
      expect(await tab.locator('.radar-card[data-deal-id="9201"]').count()).toBe(0);
      expect(await tab.locator(".radar-col[data-col=\"discussion\"] .radar-card").count()).toBe(0);
      expect(await tab.locator(".radar-col[data-col=\"secondChance\"] .radar-card").count()).toBe(0);
      const caption = tab.locator(".radar-kpi-caption");
      expect(await caption.count()).toBe(1);
      expect(await caption.innerText()).toContain("Найдено по запросу");
      expect(await caption.innerText()).toContain("Целевой");
      expect(await totalTile.innerText()).toMatch(/1\s+лот/);
      expect(await totalTile.innerText()).toContain("5,0\u00a0млн\u00a0₸");
      expect(await tab.locator('[data-radar-counter="today"]').innerText()).toContain("0");
      expect(await tab.locator('[data-radar-counter="48h"]').innerText()).toContain("5,0\u00a0млн\u00a0₸");
      expect(await tab.locator('[data-radar-counter="missed"]').innerText()).toContain("0\u00a0лотов");
      expect(await tab.locator('.radar-col[data-col="secondChance"]').innerText()).toContain("0\u00a0закупок");

      // q + f: поиск по всем колонкам (включая пропущенные) и срок 48 ч для колонки приёма.
      await page.goto(`${url}#radar-ip?q=${encodeURIComponent("Панель")}&f=48h`);
      await expect.poll(() => tab.locator(".radar-search-input").inputValue()).toBe("Панель");
      expect(await tab.locator('.radar-col[data-col="submitToday"] h3').innerText()).toContain("До 48 часов");
      expect(await tab.locator('.radar-col[data-col="submitToday"] .radar-card').evaluateAll((els) => els.map((e) => e.getAttribute("data-deal-id")))).toEqual(["9201"]);
      expect(await tab.locator('.radar-col[data-col="discussion"] .radar-card').count()).toBe(0);
      expect(await tab.locator('.radar-col[data-col="secondChance"] .radar-card[data-deal-id="9206"]').count()).toBe(1);
      expect(await tab.locator('.radar-missed-row[data-deal-id="9208"]').count()).toBe(1);
      expect(await tab.locator(".radar-kpi-caption").innerText()).toContain("Панель");
      expect(await totalTile.innerText()).toMatch(/2\s+лота/);
      expect(await totalTile.innerText()).toContain("81,7\u00a0млн\u00a0₸");
      expect(await tab.locator('[data-radar-counter="missed"]').innerText()).toContain("3,0\u00a0млн\u00a0₸");
      expect(await tab.locator('.radar-col[data-col="secondChance"]').innerText()).toContain("7,2\u00a0млн\u00a0₸");

      // Менеджер, чей план входит в сводный лот, видит сводный лот в фильтре «Менеджер».
      await page.goto("about:blank");
      await page.goto(`${url}#radar-ip`);
      const freshTab = page.locator("#tab-radar-ip");
      await expect.poll(() => freshTab.locator(".radar-card").count()).toBe(4);
      await freshTab.locator('button[data-radar-mgr="t"]').click();
      const tIds = await freshTab.locator(".radar-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-deal-id")).sort());
      expect(tIds).toEqual(["9201", "9203", "9206"]);

      expect(await noOverflow(page)).toBe(true);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60000);

  it("ввод в поиск пишет q в hash через replaceState, сохраняет f, очистка убирает q", async () => {
    const { pult } = wave2Payloads();
    const url = writePage("wave2-hash-q.html", renderPultHtml(pult));
    const { page, errors } = await openPage(1440);
    try {
      await page.goto(`${url}#radar-ip`);
      const tab = page.locator("#tab-radar-ip");
      const search = tab.locator(".radar-search-input");
      const totalTile = tab.locator(".radar-kpis .tile").first();
      await expect.poll(() => tab.locator(".radar-card").count()).toBe(4);
      const historyBefore = await page.evaluate(() => history.length);

      // Фильтр «До 48 ч» → f в hash; ввод поиска сохраняет f и добавляет q.
      await tab.locator('button[data-radar-time="48h"]').click();
      await expect.poll(async () => (await hashParams(page)).f).toBe("48h");
      await search.fill("Целевой");
      await expect.poll(async () => (await hashParams(page)).q).toBe("Целевой");
      expect((await hashParams(page)).f).toBe("48h");
      expect(await page.evaluate(() => history.length)).toBe(historyBefore);
      expect(await totalTile.innerText()).toMatch(/1\s+лот/);
      expect(await totalTile.innerText()).toContain("5,0\u00a0млн\u00a0₸");
      expect(await tab.locator(".radar-kpi-caption").innerText()).toContain("Найдено по запросу");

      // Очистка поиска убирает q, но оставляет текущий f.
      await search.fill("");
      await expect.poll(async () => (await hashParams(page)).q).toBeUndefined();
      const afterClear = await hashParams(page);
      expect(afterClear.f).toBe("48h");
      expect(await tab.locator(".radar-kpi-caption").count()).toBe(0);
      expect(await totalTile.innerText()).toMatch(/4\s+лота/);
      expect(await totalTile.innerText()).toContain("88,7\u00a0млн\u00a0₸");
      expect(await page.evaluate(() => history.length)).toBe(historyBefore);

      // Без f: ввод пишет только q, очистка возвращает чистый #radar-ip.
      await tab.locator('button[data-radar-time="all"]').click();
      await expect.poll(async () => (await hashParams(page)).raw).toBe("#radar-ip");
      await search.fill("Панель");
      await expect.poll(async () => (await hashParams(page)).q).toBe("Панель");
      expect((await hashParams(page)).f).toBeUndefined();
      expect(await page.evaluate(() => history.length)).toBe(historyBefore);
      expect(await totalTile.innerText()).toMatch(/2\s+лота/);
      expect(await totalTile.innerText()).toContain("81,7\u00a0млн\u00a0₸");
      await search.fill("");
      await expect.poll(async () => (await hashParams(page)).raw).toBe("#radar-ip");
      expect(await page.evaluate(() => history.length)).toBe(historyBefore);
      expect(await totalTile.innerText()).toMatch(/4\s+лота/);

      expect(await noOverflow(page)).toBe(true);
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60000);

  for (const width of [1440, 375]) {
    it(`вид менеджера: пустой запрос даёт 0 и «Ничего не найдено», копирование сводного лота работает на ${width}`, async () => {
      const { pult, reg } = wave2Payloads();
      const variant = buildManagerVariant({ pult, reg, planDeals: [], managerId: "s" })!;
      const pages = renderManagerVariant(variant);
      const url = writePage(`wave2-manager-${width}.html`, pages.detail);
      writePage(`wave2-manager-reg-${width}.html`, pages.reg);
      const { page, errors } = await openPage(width, { me: "t" });
      try {
        await page.goto(`${url}#radar-ip`);
        const tab = page.locator("#tab-radar-ip");
        await expect.poll(() => tab.locator(".radar-card").count()).toBe(2);
        expect(await tab.locator(".radar-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-deal-id")).sort())).toEqual(["9201", "9205"]);

        const totalTile = tab.locator(".radar-kpis .tile").first();
        expect(await totalTile.innerText()).toMatch(/2\s+лота/);
        expect(await totalTile.innerText()).toContain("58,5\u00a0млн\u00a0₸");
        expect(await tab.locator('[data-radar-counter="missed"]').innerText()).toContain("3,0\u00a0млн\u00a0₸");

        // Сводный лот в виде менеджера: только собственные планы (48,0 + 8,5 = 56,5), чужой план не раскрыт.
        const consolidated = tab.locator('.radar-card[data-deal-id="9201"]');
        const consolidatedText = await consolidated.innerText();
        expect(consolidatedText).toContain("Сводный");
        expect(consolidatedText).toContain("ваших");
        expect(consolidatedText).toContain("56,5\u00a0млн\u00a0₸");
        expect(consolidatedText).not.toContain("74,5");
        expect(consolidatedText).not.toContain("Борис");

        await consolidated.locator("button[data-radar-copy]").click();
        await expect.poll(() => consolidated.locator(".radar-copy-status").innerText()).toBe("Скопировано");
        const copy = await copiedText(page);
        expect(copy).toContain("Лот 9101-ОЛ-ОИ2");
        expect(copy).toContain("КГУ «Школа-лицей №1»");
        expect(copy).toContain("56,5\u00a0млн\u00a0₸");
        expect(copy).toContain("21.11.2026 18:00");
        expect(copy).toMatch(/Запас времени: осталось 8 ч/);
        expect(copy).toContain("https://procurement.gov.kz/ru/registry/lots/9101");

        // Несуществующий запрос: 0, «Ничего не найдено», KPI не остаются прежними.
        const search = tab.locator(".radar-search-input");
        await search.fill("несуществующий-запрос-999");
        await expect.poll(() => tab.locator(".radar-card").count()).toBe(0);
        expect(await tab.locator(".radar-empty").innerText()).toBe("Ничего не найдено");
        expect(await tab.locator(".radar-kpi-caption").innerText()).toContain("Найдено по запросу");
        expect(await totalTile.innerText()).toMatch(/0\s+лотов/);
        expect(await totalTile.innerText()).toContain("0,0\u00a0млн\u00a0₸");
        expect(await tab.locator('[data-radar-counter="missed"]').innerText()).toContain("0\u00a0лотов");
        expect((await hashParams(page)).q).toBe("несуществующий-запрос-999");
        expect(await tab.locator("details.radar-missed").count()).toBe(0);

        // Очистка возвращает глобальные KPI менеджера и убирает сообщение.
        await search.fill("");
        await expect.poll(() => tab.locator(".radar-card").count()).toBe(2);
        expect(await tab.locator(".radar-empty").count()).toBe(0);
        expect(await tab.locator(".radar-kpi-caption").count()).toBe(0);
        expect(await totalTile.innerText()).toMatch(/2\s+лота/);
        expect(await totalTile.innerText()).toContain("58,5\u00a0млн\u00a0₸");
        expect((await hashParams(page)).raw).toBe("#radar-ip");

        expect(await noOverflow(page)).toBe(true);
        expect(await page.locator('.sections a[data-t="radar"]').count()).toBe(1);
        expect(await page.locator('.sections a[data-t="competitors"]').count()).toBe(0);
        expect(errors).toEqual([]);
      } finally { await page.close(); }
    }, 60000);
  }
});
