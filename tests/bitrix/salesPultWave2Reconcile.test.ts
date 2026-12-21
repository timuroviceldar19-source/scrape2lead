import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { attachRegisterContracts } from "../../src/bitrix/salesPult/contracts.js";
import { calculateDailyMetrics, calculateRollups, type DealInfo } from "../../src/bitrix/salesPult/metrics.js";
import { buildRegisterView } from "../../src/bitrix/salesPult/register/buildView.js";
import type {
  RegisterHistoryPayload,
  RegisterPortalReconciliationView,
  RegisterRow
} from "../../src/bitrix/salesPult/register/types.js";
import type { SalesPultPayload } from "../../src/bitrix/salesPult/types.js";
import { renderRegisterHtml, type RegisterPagePayload } from "../../src/bitrix/salesPult/site.js";

// Все названия, суммы, БИН и идентификаторы сделок в этом файле выдуманные.
// Репрезентативная модель аудита: CRM 45 сделок / 140,5 млн, реестр 42 договора / 111,3 млн
// (40 своих / 107,3 млн + 2 партнёрских / 4,0 млн), портал 3 / 14,0 млн = F3 7,84 + F2 3,36 + F4 2,8.

const AS_OF = "2026-10-29";
const TARGETS = {
  daily: { calls: 2, proposals: 1, contracts: 1 },
  weekly: { calls: 10, proposals: 5, contracts: 5 },
  monthly: { calls: 40, proposals: 20, contracts: 20 }
};

type Category = "own" | "partner" | "awaiting" | "closed" | "duplicate" | "extra";

function makeRow(manager: string, customer: string, sale: number, extra: Partial<RegisterRow> = {}): RegisterRow {
  return {
    date: "2026-10-12",
    type: "зцп",
    customer,
    qty: 1,
    product: "Панель",
    cost: Math.round(sale * 0.7),
    extras: 0,
    sale,
    portal: Math.round(sale * 1.12),
    val: Math.round(sale * 0.3),
    bonusMop: 0,
    bonusRop: 0,
    manager,
    note: null,
    group: "ИП",
    kind: "Интерактивные панели",
    channel: "Запрос ценовых предложений",
    ...extra
  };
}

function makeDeal(id: string, title: string, amount: number, assignedById: string, contractDate: string): DealInfo {
  return {
    id,
    title,
    amount,
    assignedById,
    stageSemanticId: "S",
    contractDate
  };
}

function reconcileFixture() {
  const rows: RegisterRow[] = [];
  const deals = new Map<string, DealInfo>();
  const expected = new Map<string, Category>();

  const addDeal = (category: Category, id: string, title: string, amount: number, managerId: string, contractDate: string) => {
    deals.set(id, makeDeal(id, title, amount, managerId, contractDate));
    expected.set(id, category);
  };

  // 38 своих договоров, подтверждённых сделками CRM: 34×1,45 млн + 1,5 млн + 20 + 15 + 10 = 95,8 млн.
  for (let i = 1; i <= 34; i++) {
    const managerId = i % 2 ? "s" : "t";
    const manager = i % 2 ? "Алия" : "Борис";
    const customer = `Школа Матч №${i}`;
    const sale = 1_450_000;
    rows.push(makeRow(manager, customer, sale));
    addDeal("own", `own-${i}`, customer, Math.round(sale * 1.16), managerId, "2026-10-12");
  }
  rows.push(makeRow("Алия", "Школа Матч №35", 1_500_000));
  addDeal("own", "own-35", "Школа Матч №35", 1_740_000, "s", "2026-10-12");

  // 20 млн: основная сделка 23,2 млн + часть по товарам договора 1,232 млн (crmExtra).
  rows.push(makeRow("Алия", "Лицей Альфа Большой", 20_000_000));
  addDeal("own", "own-36", "Лицей Альфа Большой", 23_200_000, "s", "2026-10-12");
  addDeal("extra", "extra-1", "Лицей Альфа Большой доп.", 1_232_000, "s", "2026-10-20");

  // 15 млн: основная сделка 17,4 млн + часть 0,8 млн (crmExtra).
  rows.push(makeRow("Борис", "Гимназия Бета Большая", 15_000_000));
  addDeal("own", "own-37", "Гимназия Бета Большая", 17_400_000, "t", "2026-10-12");
  addDeal("extra", "extra-2", "Гимназия Бета Большая доп.", 800_000, "t", "2026-10-20");

  // 10 млн: договор уже подтверждён сделкой; вторая сделка того же заказчика на 10,7 млн — возможный дубль.
  rows.push(makeRow("Алия", "Колледж Гамма Дубль", 10_000_000));
  addDeal("own", "own-38", "Колледж Гамма Дубль", 11_600_000, "s", "2026-10-12");
  addDeal("duplicate", "dup-1", "Колледж Гамма Дубль", 10_700_000, "t", "2026-10-21");

  // 2 своих договора без сделки CRM: 7,0 + 4,5 = 11,5 млн.
  rows.push(makeRow("Алия", "Школа Без Сделки №1", 7_000_000));
  rows.push(makeRow("Борис", "Школа Без Сделки №2", 4_500_000));

  // 2 партнёрских договора: 2,6 + 1,4 = 4,0 млн; сделки с НДС 3,016 + 1,624 = 4,64 млн.
  const partnerExtra: Partial<RegisterRow> = {
    type: "ок",
    product: "мульт сист",
    kind: "Мультимедийные системы",
    group: "Прочее",
    channel: "Открытый конкурс",
    partner: true
  };
  rows.push(makeRow("Партнёр", "Медиацентр Партнёр Первый", 2_600_000, partnerExtra));
  addDeal("partner", "partner-1", "Медиацентр Партнёр Первый", 3_016_000, "p", "2026-10-12");
  rows.push(makeRow("Партнёр", "Медиацентр Партнёр Второй", 1_400_000, partnerExtra));
  addDeal("partner", "partner-2", "Медиацентр Партнёр Второй", 1_624_000, "p", "2026-10-12");

  // Ждёт ОП: 28.10, до 29.10 один рабочий день (26.10 — праздник).
  addDeal("awaiting", "await-1", "Школа Новая Ожидание", 6_500_000, "s", "2026-10-28");
  // Закрыта >2 рабочих дней: 19.10.
  addDeal("closed", "closed-1", "Школа Старая Закрытая", 5_500_000, "t", "2026-10-19");

  expect(deals.size).toBe(45);

  const managers = [
    { id: "s", name: "Алия Тестовая", groupId: "sales", groupName: "Продажи" },
    { id: "t", name: "Борис Тестовый", groupId: "tenders", groupName: "Тендеры" },
    { id: "p", name: "Партнёр Тестовый", groupId: "partner", groupName: "Партнёры" }
  ];
  const contractTransitions = [...deals.keys()].map((id) => ({
    id: `tr-${id}`,
    dealId: id,
    stageId: "WON",
    createdTime: "2026-10-20T12:00:00+05:00"
  }));
  const dailyMetrics = managers.map((m) => calculateDailyMetrics({
    managerId: m.id,
    date: "2026-10-20",
    calls: [],
    kpTransitions: [],
    contractTransitions,
    deals
  }));

  const payload: SalesPultPayload = {
    asOfDate: AS_OF,
    generatedAt: "2026-10-29 12:00 (UTC+5)",
    portal: "https://example.invalid",
    callsAvailable: true,
    targets: TARGETS,
    dynamics: [],
    holidays: ["2026-10-26"],
    groups: managers.map((m) => ({
      id: m.groupId,
      name: m.groupName,
      managers: [{
        id: m.id,
        name: m.name,
        active: true,
        rollups: calculateRollups({ managerId: m.id, asOfDate: AS_OF, dailyMetrics, deals, targets: TARGETS })
      }]
    }))
  };

  const portalMissing: RegisterPortalReconciliationView = {
    currentMonth: "2026-10",
    previousMonth: "2026-09",
    monthlyCounts: {
      "2026-09": { f3: 34, partner: 1, total: 35, matched: 33, missing: 2 },
      "2026-10": { f3: 40, partner: 2, total: 42, matched: 39, matched1to1: 36, matchedByCustomerSum: 3, missing: 3 }
    },
    missingContracts: [
      { id: "p-1", contractNumber: "ДОГ-F3-1", signDate: "2026-10-25", customer: "Портал Заказчик Ф3", amountWithVat: 7_840_000, method: "ЗЦП", supplier: "F3" },
      { id: "p-2", contractNumber: "ДОГ-F2-1", signDate: "2026-10-24", customer: "Портал Заказчик Ф2", amountWithVat: 3_360_000, method: "ЗЦП", supplier: "F2" },
      { id: "p-3", contractNumber: "ДОГ-F4-1", signDate: "2026-10-23", customer: "Портал Заказчик Ф4", amountWithVat: 2_800_000, method: "ЗЦП", supplier: "F4" }
    ]
  };
  const history: RegisterHistoryPayload = { asOf: AS_OF, months: [], monthViews: {}, portalMissing };

  const register = buildRegisterView({
    fileName: "ОП 29.10.26.xlsx",
    asOf: AS_OF,
    month: "2026-10",
    rows,
    plans: { "Алия": 50_000_000, "Борис": 50_000_000, "Партнёр": 0, "B2B": 5_000_000 },
    missing: [],
    extraDealsCount: 2,
    history
  });
  if (register.error !== undefined) throw new Error(register.error);

  return { payload, register, deals, expected };
}

function attachedFixture() {
  const f = reconcileFixture();
  attachRegisterContracts(f.payload, f.register, f.deals, {});
  const reconciliation = f.payload.contractSource?.reconciliation;
  if (!reconciliation) throw new Error("contractSource.reconciliation отсутствует");
  return { ...f, reconciliation };
}

describe("W2-D: мост сверки «Реестр ↔ CRM ↔ портал» по deal id", () => {
  it("раскладывает каждую из 45 сделок CRM ровно в одну категорию; 42 = 40 + 2, суммы сходятся", () => {
    const f = attachedFixture();
    const bridge = f.reconciliation.bridge;
    expect(bridge).toBeDefined();
    if (!bridge) return;

    expect(bridge.crmTotal).toEqual({ count: 45, amount: 140_500_000 });
    expect(bridge.registerTotal).toEqual({
      contracts: 42,
      amount: 111_300_000,
      ownContracts: 40,
      ownAmount: 107_300_000,
      partnerContracts: 2,
      partnerAmount: 4_000_000
    });
    expect(bridge.registerTotal.contracts).toBe(
      bridge.registerTotal.ownContracts + bridge.registerTotal.partnerContracts
    );
    expect(bridge.inRegister.own).toMatchObject({
      count: 38, amount: 111_128_000, contracts: 38, contractAmount: 95_800_000
    });
    expect(bridge.inRegister.partner).toMatchObject({
      count: 2, amount: 4_640_000, contracts: 2, contractAmount: 4_000_000
    });

    expect(bridge.awaiting).toMatchObject({ count: 1, sum: 6_500_000 });
    expect(bridge.awaiting.deals).toEqual([
      { dealId: "await-1", title: "Школа Новая Ожидание", manager: "Алия Тестовая", amount: 6_500_000, date: "2026-10-28" }
    ]);
    expect(bridge.closed).toMatchObject({ count: 1, sum: 5_500_000 });
    expect(bridge.closed.deals).toEqual([
      { dealId: "closed-1", title: "Школа Старая Закрытая", manager: "Борис Тестовый", amount: 5_500_000, date: "2026-10-19" }
    ]);
    expect(bridge.duplicates).toMatchObject({ count: 1, sum: 10_700_000 });
    expect(bridge.duplicates.deals).toEqual([
      { dealId: "dup-1", title: "Колледж Гамма Дубль", manager: "Борис Тестовый", amount: 10_700_000, date: "2026-10-21", registerManager: "Алия" }
    ]);
    expect(bridge.crmExtra).toMatchObject({ count: 2, sum: 2_032_000, contracts: 2 });
    expect(bridge.crmExtra.deals.map((d) => d.dealId).sort()).toEqual(["extra-1", "extra-2"]);

    expect(bridge.registerUnconfirmed).toEqual({
      own: { contracts: 2, amount: 11_500_000 },
      partner: { contracts: 0, amount: 0 }
    });
    expect(bridge.classified).toEqual({ count: 45, sum: 140_500_000 });
    expect(bridge.unknown).toEqual({ count: 0, sum: 0 });
    expect(bridge.balanced).toBe(true);

    // Каждая сделка CRM ровно в одной категории, ничего не потеряно и не задвоено.
    const categories = [
      bridge.inRegister.own.deals,
      bridge.inRegister.partner.deals,
      bridge.crmExtra.deals,
      bridge.awaiting.deals,
      bridge.closed.deals,
      bridge.duplicates.deals
    ];
    const ids = categories.flatMap((list) => list.map((d) => d.dealId));
    expect(ids).toHaveLength(45);
    expect(new Set(ids).size).toBe(45);
    expect(new Set(ids)).toEqual(new Set(f.deals.keys()));
    for (const [id, category] of f.expected) {
      const found = categories.map((list, idx) => list.some((d) => d.dealId === id) ? idx : -1).filter((idx) => idx >= 0);
      expect(found, `сделка ${id} (${category}) должна быть ровно в одной категории`).toHaveLength(1);
      expect(found[0]).toBe(["own", "partner", "extra", "awaiting", "closed", "duplicate"].indexOf(category));
    }

    // Суммы по категориям складываются в итог CRM, а реестр — в свои + партнёрские.
    const sum = (list: Array<{ amount: number }>) => list.reduce((s, d) => s + d.amount, 0);
    expect(categories.reduce((s, list) => s + sum(list), 0)).toBe(bridge.crmTotal.amount);
    expect(bridge.inRegister.own.amount + bridge.inRegister.partner.amount + bridge.crmExtra.sum
      + bridge.awaiting.sum + bridge.closed.sum + bridge.duplicates.sum).toBe(140_500_000);
    expect(bridge.registerTotal.ownAmount + bridge.registerTotal.partnerAmount).toBe(111_300_000);

    // Обратная совместимость полей сверки и счётчика «ждёт ОП».
    expect(f.reconciliation.closedNotInRegister.map((d) => d.dealId)).toEqual(["closed-1"]);
    expect(f.reconciliation.possibleDuplicates).toEqual([
      { dealId: "dup-1", title: "Колледж Гамма Дубль", manager: "Борис Тестовый", registerManager: "Алия" }
    ]);
    expect(f.payload.contractSource?.awaiting).toBe(2);
    // Итог «ждёт ОП» на главной по-прежнему включает и ожидающих, и закрытых >2 дней.

    // Мост уходит в JSON (страница получает его из payload), не ломая перебор старых полей.
    const serialized = JSON.parse(JSON.stringify(f.payload));
    expect(serialized.contractSource.reconciliation.bridge).toMatchObject({
      crmTotal: { count: 45, amount: 140_500_000 },
      registerTotal: { contracts: 42, partnerContracts: 2, partnerAmount: 4_000_000 },
      awaiting: { count: 1, sum: 6_500_000 },
      closed: { count: 1, sum: 5_500_000 },
      duplicates: { count: 1 },
      crmExtra: { count: 2, sum: 2_032_000 }
    });
  });

  it("портал отдельно по поставщикам: F3 1 / 7,84 млн vs другие 2 / 6,16 млн (F2 + F4)", () => {
    const f = attachedFixture();
    const portal = f.reconciliation.bridge?.portal;
    expect(portal).toBeDefined();
    if (!portal) return;

    expect(portal.missing).toMatchObject({
      count: 3,
      sum: 14_000_000,
      f3: { count: 1, sum: 7_840_000 },
      other: { count: 2, sum: 6_160_000 }
    });
    expect(portal.missing.bySupplier).toEqual([
      { supplier: "F3", count: 1, sum: 7_840_000, f3: true },
      { supplier: "F2", count: 1, sum: 3_360_000, f3: false },
      { supplier: "F4", count: 1, sum: 2_800_000, f3: false }
    ]);
    expect(portal.monthly).toEqual(expect.arrayContaining([
      { month: "2026-09", f3: 34, partner: 1, total: 35, matched: 33, missing: 2 },
      { month: "2026-10", f3: 40, partner: 2, total: 42, matched: 39, missing: 3 }
    ]));
    // Сумма F3 + другие = все недостающие контракты портала.
    expect(portal.missing.f3.sum + portal.missing.other.sum).toBe(portal.missing.sum);
  });

  it("честно помечает несходимость итогов CRM как unknown и balanced=false", () => {
    // Итог rollup не совпадает с суммой сделок (как в синтетическом аудите: 140,5 против 122,9).
    const f1 = reconcileFixture();
    const firstManager = f1.payload.groups[0].managers[0];
    firstManager.rollups.month.contracts.totalAmount += 17_600_000;
    attachRegisterContracts(f1.payload, f1.register, f1.deals, {});
    const b1 = f1.payload.contractSource!.reconciliation.bridge!;
    expect(b1.crmTotal).toEqual({ count: 45, amount: 158_100_000 });
    expect(b1.classified).toEqual({ count: 45, sum: 140_500_000 });
    expect(b1.unknown).toEqual({ count: 0, sum: 17_600_000 });
    expect(b1.balanced).toBe(false);

    // В списке сделок не хватает одной сделки, на которую ссылается rollup.
    const f2 = reconcileFixture();
    f2.deals.delete("await-1");
    attachRegisterContracts(f2.payload, f2.register, f2.deals, {});
    const b2 = f2.payload.contractSource!.reconciliation.bridge!;
    expect(b2.crmTotal.count).toBe(45);
    expect(b2.classified.count).toBe(44);
    expect(b2.unknown).toEqual({ count: 1, sum: 6_500_000 });
    expect(b2.balanced).toBe(false);
    expect(b2.awaiting.count).toBe(0);
  });
});

describe("W2-D: блок сверки в браузере (reg.html, 1440 и 375 px)", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser?.close();
  });

  for (const width of [1440, 375]) {
    it(`раскладывает категории, суммы и ссылки на сделки; портал по поставщикам; без переполнения (${width}px)`, async () => {
      const f = attachedFixture();
      const regPayload: RegisterPagePayload = {
        asOfDate: AS_OF,
        generatedAt: "2026-10-29 12:00 (UTC+5)",
        portal: "https://example.invalid",
        register: f.register,
        reconciliation: f.reconciliation
      };
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      try {
        await page.route("https://fonts.**", (route) => route.abort());
        await page.setContent(renderRegisterHtml(regPayload));

        const rec = page.locator("#r-reconciliation");
        expect(await rec.count()).toBe(1);
        expect(await rec.isVisible()).toBe(true);
        const text = (await rec.innerText()).replace(/\s+/g, " ");
        expect(text).toContain("CRM: 45");
        expect(text).toContain("140,5 млн");
        expect(text).toContain("реестр: 42");
        expect(text).toContain("111,3 млн");
        expect(text).toContain("40 своих");
        expect(text).toContain("2 партнёрских");
        expect(text).toContain("4,0 млн");

        expect(text).toContain("Ждут ОП");
        expect(text).toContain("6 500 000");
        expect(text).toContain("Закрыты >2 раб. дней");
        expect(text).toContain("5 500 000");
        expect(text).toContain("Возможные дубли");
        expect(text).toContain("10 700 000");
        expect(text).toContain("crmExtra");
        expect(text).toContain("2 032 000");
        expect(text).toContain("В реестре без сделки CRM");
        expect(text).toContain("11 500 000");
        expect(text).not.toContain("33,2");

        for (const id of ["await-1", "closed-1", "dup-1", "extra-1", "extra-2"]) {
          expect(
            await rec.locator(`a[href="https://example.invalid/crm/deal/details/${id}/"]`).count(),
            `ссылка на сделку ${id}`
          ).toBe(1);
        }

        const portal = page.locator("#r-portal");
        expect(await portal.count()).toBe(1);
        const portalText = (await portal.innerText()).replace(/\s+/g, " ");
        expect(portalText).toMatch(/F3:\s*1\b/);
        expect(portalText).toContain("7,84");
        expect(portalText).toMatch(/другие поставщики:\s*2/i);
        expect(portalText).toContain("6,16");
        expect(portalText).toContain("F2");
        expect(portalText).toContain("F4");

        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);
  }
});
