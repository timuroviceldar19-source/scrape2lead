import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";
import { buildPlansMonitorView } from "../../src/bitrix/salesPult/plans/aggregate.js";
import type { NormalizedPlanDeal, PlanOutcome } from "../../src/bitrix/salesPult/plans/types.js";
import { renderPultHtml, type SalesPultPayload } from "../../src/bitrix/salesPult/site.js";

function fixture() {
  const deals: NormalizedPlanDeal[] = [];
  for (const group of ["ИП", "КТ"] as const) {
    const add = (month: string, manager: string, outcomeCategory: PlanOutcome, count: number, sum: number) => {
      for (let i = 0; i < count; i++) deals.push({
        id: String(deals.length + 1), group, month, managerId: manager, managerName: `Вымышленный ${manager}`,
        sum, qty: 1, price: sum, customerName: "Выдуманная школа", customerBin: "000000000000",
        itemName: "Тестовый товар", truCode: "", kind: "Тестовый вид", method: "Тестовый способ",
        portalStatus: "Тестовый статус", dateCreate: "2026-11-01", isOpen: outcomeCategory === "open",
        isNewStage: outcomeCategory === "open", outcomeCategory, outcomeKey: outcomeCategory,
        isWonCrm: false, isLostCrm: false, dealUrl: "https://example.com/deal", planUrl: "https://example.com/plan", planNumber: "123"
      });
    };
    // November: 9/22 => 29%, 1/0 => insufficient, 0/10 => exactly threshold.
    add("2026-11", "Альфа", "won", 9, 100);
    add("2026-11", "Альфа", "lost", 22, 200);
    add("2026-11", "Альфа", "open", 2, 300);
    add("2026-11", "Альфа", "cancelled", 20, 400);
    add("2026-11", "Альфа", "published", 20, 500);
    add("2026-11", "Бета", "won", 1, 100);
    add("2026-11", "Гамма", "lost", 10, 200);
    add("2026-10", "Альфа", "won", 4, 700);
    add("2026-10", "Альфа", "lost", 1, 300);
    add("2026-09", "Альфа", "won", 10, 0);
  }
  const p: SalesPultPayload = JSON.parse(fs.readFileSync("tests/fixtures/sales-pult/midday.json", "utf8"));
  p.plans = buildPlansMonitorView(deals, { asOfDate: "2026-11-10" });
  return p;
}
async function withPage(width: number, run: (page: Page) => Promise<void>, payload = fixture()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-win-share-"));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    page.setDefaultTimeout(5000);
    await page.route("https://fonts.googleapis.com/**", r => r.abort());
    const file = path.join(dir, "index.html");
    fs.writeFileSync(file, renderPultHtml(payload));
    await page.goto(pathToFileURL(file).href);
    await run(page);
  } finally { await browser.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

it.each([1440, 375])("доля побед менеджеров и итога, смена месяца на обеих страницах, %s px", async width => {
  await withPage(width, async page => {
    for (const tab of ["plans-ip", "plans-kt"]) {
      await page.locator('.sections [data-t="plans"]').click(); await page.locator(`#productSwitch [data-product="${tab.slice(6)}"]`).click();
      await page.locator('#planMonths [data-month="2026-11"]').click();
      const pane = page.locator(`#tab-${tab}`);
      const managers = pane.locator(".share");
      const alpha = managers.locator("summary.r").filter({ hasText: "Вымышленный Альфа" });
      const beta = managers.locator(".r").filter({ hasText: "Вымышленный Бета" });
      const gamma = managers.locator(".r").filter({ hasText: "Вымышленный Гамма" });
      expect(await alpha.locator(".plan-win-share").textContent()).toBe("29%");
      expect(await alpha.locator(".plan-win-share .hbar > span").getAttribute("style")).toContain("width:29%");
      expect(await beta.locator(".plan-win-share").textContent()).toBe("предварительно: 1 из 1 · 100%");
      expect(await beta.locator(".plan-win-share .hbar").count()).toBe(0);
      expect(await gamma.locator(".plan-win-share").textContent()).toBe("0%");
      expect(await gamma.locator(".hbar > span").getAttribute("style")).toContain("width:0%");
      expect(await alpha.locator(".plan-win-counts .plan-win-desktop").textContent()).toBe("9\u00a0/\u00a022");
      expect(await managers.locator(".r.head > span").allTextContents()).toEqual([
        "№", "Менеджер", "Доля побед", "Выиграл / Проиграл", "Сумма", "Шт. / В работе / Новых"
      ]);
      expect(await managers.textContent()).toContain("Доля побед — выигранные (F3 и партнёр) из закупок с известным итогом; показывается от 10 итогов, до 10 решённых — предварительно (N из M решённых, X%)");
      // Sorting and expansion remain intact.
      expect(await managers.locator(".nm").allTextContents()).toEqual(["Вымышленный Альфа", "Вымышленный Гамма", "Вымышленный Бета"]);
      await alpha.click();
      expect(await managers.locator("details[open] .plan-list-row").count()).toBe(2);
      const tile = pane.locator(".plans-outcomes .plan-win-total");
      expect(await tile.locator(".v").textContent()).toBe("24%по сумме 14% · из 42 с итогом");
      expect(await pane.locator(".plans-outcomes > div > .label").allTextContents()).toEqual([
        "В работе", "Забрали мы (F3 + партнёр)", "Ушло конкурентам", "Отменено / изменено"
      ]);
      expect(await pane.locator(".readout:not(.plans-outcomes) .label").allTextContents()).toEqual([
        "Ждут разбора (стадия «Новая»)", "Опубликовано / Договор", "Прочие открытые (черновики и др.)"
      ]);
      if (width === 1440) {
        expect(await alpha.locator(".plan-win-counts").innerText()).toBe("9\u00a0/\u00a022");
        const boxes = await pane.locator(".plans-outcomes > div").evaluateAll(els => els.map(el => ({ top: el.getBoundingClientRect().top, left: el.getBoundingClientRect().left })));
        expect(boxes).toHaveLength(4);
        expect(new Set(boxes.map(b => Math.round(b.top))).size).toBe(1);
        expect(boxes[1].left).toBeGreaterThan(boxes[0].left);
        expect(boxes[2].left).toBeGreaterThan(boxes[1].left);
        expect(boxes[3].left).toBeGreaterThan(boxes[2].left);
      } else {
        expect(await alpha.locator(".plan-win-share").evaluate(el => getComputedStyle(el, "::before").content)).toContain("доля побед");
        expect(await alpha.locator(".plan-win-counts").innerText()).toBe("выиграл 9 · проиграл 22");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      await page.locator('#planMonths [data-month="2026-10"]').click();
      // 4 победы / 1 поражение: до 10 решённых — честно «предварительно» с числом решённых.
      expect(await tile.locator(".v").textContent()).toBe("предварительно (4 из 5 решённых, 80%)");
      expect(await managers.locator(".plan-win-share").textContent()).toBe("предварительно: 4 из 5 · 80%");
      expect(await managers.locator(".plan-win-share .hbar").count()).toBe(0);
      expect(await managers.textContent()).not.toContain("мало итогов");
      await page.locator('#planMonths [data-month="2026-09"]').click();
      expect(await managers.locator(".plan-win-share").textContent()).toBe("100%");
      expect(await tile.locator(".v").textContent()).toBe("100%из 10 с итогом");
      await page.locator('#planMonths [data-month="all"]').click();
      expect(await tile.locator(".v").textContent()).toBe("42%по сумме 36% · из 57 с итогом");
    }
  });
}, 60000);

it("полоски доли побед имеют одинаковую ширину при 9% и 92% на 1440 px", async () => {
  const payload = fixture();
  for (const group of [payload.plans!.ip!, payload.plans!.kt!]) {
    Object.assign(group.monthViews.all.managers[0], { wonCount: 9, lostCount: 91 });
    Object.assign(group.monthViews.all.managers[1], { wonCount: 92, lostCount: 8 });
  }
  await withPage(1440, async page => {
    for (const tab of ["plans-ip", "plans-kt"]) {
      await page.locator('.sections [data-t="plans"]').click(); await page.locator(`#productSwitch [data-product="${tab.slice(6)}"]`).click();
      const shares = page.locator(`#tab-${tab} .share .plan-win-share`);
      expect(await shares.nth(0).textContent()).toBe("9%");
      expect(await shares.nth(1).textContent()).toBe("92%");
      const widths = await shares.locator(".hbar").evaluateAll(els => els.map(el => el.getBoundingClientRect().width));
      expect(widths[0]).toBeGreaterThan(0);
      expect(widths[0]).toBeCloseTo(widths[1], 5);
    }
  }, payload);
});

// Форма данных как в реальном срезе: «Опубликовано / Договор» = вышли в лот + без лота, черновик договора не считается.
function publishedFixture() {
  const deals: NormalizedPlanDeal[] = [];
  const add = (
    group: "ИП" | "КТ", month: string, manager: string, outcome: PlanOutcome, count: number, sum: number,
    extra: Partial<NormalizedPlanDeal> = {}
  ) => {
    for (let i = 0; i < count; i++) deals.push({
      id: String(deals.length + 1), group, month, managerId: manager, managerName: `Вымышленный ${manager}`,
      sum, qty: 1, price: sum, customerName: "Выдуманная школа", customerBin: "000000000000",
      itemName: "Тестовый товар", truCode: "", kind: "Тестовый вид", method: "Тестовый способ",
      portalStatus: "Опубликован", dateCreate: "2026-11-01", isOpen: false,
      isNewStage: false, outcomeCategory: outcome, outcomeKey: outcome,
      isWonCrm: false, isLostCrm: false, dealUrl: "https://example.com/deal", planUrl: "https://example.com/plan", planNumber: "123",
      ...extra
    });
  };
  // ИП, ноябрь 2026: 3 победы / 4 поражения => «предварительно (3 из 7 решённых, 43%)».
  add("ИП", "2026-11", "Альфа", "won", 3, 10e6, { portalStatus: "Договор действует" });
  add("ИП", "2026-11", "Альфа", "lost", 4, 5e6, { portalStatus: "Закупка не состоялась" });
  // 6 вышли в лот (106,8 млн) + 5 без лота (46,3 млн) = 11 на 153,1 млн; черновик «Проект договора» 5,8 млн не в счёте.
  add("ИП", "2026-11", "Альфа", "published", 6, 17.8e6, { outcomeKey: "published:lot", lotRefs: ["lot-1"] });
  add("ИП", "2026-11", "Альфа", "published", 5, 9.26e6, { outcomeKey: "published:free" });
  add("ИП", "2026-11", "Альфа", "published", 1, 5.8e6, { outcomeKey: "contract-draft:1", portalStatus: "Проект договора" });
  // ИП, декабрь 2026: решённых закупок нет => «нет итогов».
  add("ИП", "2026-12", "Альфа", "open", 1, 1e6, { portalStatus: "Новая", outcomeKey: "", isOpen: true });
  // КТ, ноябрь 2026: в лот не вышли, 4 опубликованы без лота на 55,8 млн.
  add("КТ", "2026-11", "Альфа", "published", 4, 13.95e6, { outcomeKey: "published:kt" });
  const p: SalesPultPayload = JSON.parse(fs.readFileSync("tests/fixtures/sales-pult/midday.json", "utf8"));
  p.plans = buildPlansMonitorView(deals, { asOfDate: "2026-11-10" });
  return p;
}

const norm = (value: string | null) => (value ?? "").replace(/\s+/g, " ");

it("инвариант опубликованного: publishedCount = withLotCount + publishedWithoutLotCount, черновик договора не считается", () => {
  const plans = publishedFixture().plans!;
  for (const part of [plans.ip!, plans.kt!]) {
    const slices = [part.total, ...Object.values(part.monthViews).map(v => v.total)];
    for (const slice of slices) {
      expect(slice.publishedCount).toBe((slice.withLotCount || 0) + (slice.publishedWithoutLotCount || 0));
    }
  }
  expect(plans.ip!.monthViews["2026-11"].total).toMatchObject({
    publishedSum: 153.1e6, publishedCount: 11, withLotCount: 6, withLotSum: 106.8e6,
    publishedWithoutLotCount: 5, publishedWithoutLotSum: 46.3e6, wonCount: 3, lostCount: 4
  });
  expect(plans.ip!.total).toMatchObject({ publishedSum: 153.1e6, publishedCount: 11 });
  expect(plans.kt!.total).toMatchObject({
    publishedSum: 55.8e6, publishedCount: 4, withLotCount: 0, publishedWithoutLotCount: 4, publishedWithoutLotSum: 55.8e6
  });
});

it.each([1440, 375])("одна опубликованная база с подписью, «без лота» с суммой и счётом, предварительная доля побед (%s px)", async width => {
  await withPage(width, async page => {
    await page.locator('.sections [data-t="plans"]').click();
    await page.locator('#productSwitch [data-product="ip"]').click();
    await page.locator('#planMonths [data-month="2026-11"]').click();
    const ip = page.locator("#tab-plans-ip");
    // Доля побед: 3 из 7 решённых — предварительно, без «мало итогов».
    const winTile = ip.locator(".plans-outcomes .plan-win-total");
    expect(await winTile.locator(".v").textContent()).toBe("предварительно (3 из 7 решённых, 43%)");
    const ipShare = ip.locator(".share .plan-win-share").first();
    expect(await ipShare.textContent()).toBe("предварительно: 3 из 7 · 43%");
    expect(await ipShare.getAttribute("title")).toBe("предварительно (3 из 7 решённых, 43%)");
    expect(await ip.locator(".plans-outcomes").innerText()).not.toContain("мало итогов");
    // «Опубликовано / Договор» и «Вышли в лот» считаются от одной базы 11 опубл. / 153,1 млн.
    const pubTile = ip.locator(".readout:not(.plans-outcomes) > div").filter({ hasText: "Опубликовано / Договор" });
    expect(norm(await pubTile.locator(":scope > .v").textContent())).toBe("153,1 млн ₸ · 11 шт.");
    const lotTile = ip.locator(".plans-summary .plan-lot-total");
    expect(norm(await lotTile.locator(".v").textContent())).toBe("106,8 млн ₸ · 6 шт.");
    const sub = norm(await lotTile.locator(".sub").textContent());
    expect(sub).toBe("6 из 11 опубл. (55%) · без лота: 5 опубл. · 46,3 млн ₸");
    // Доля опубликованных — ровно один раз и с подписью базы; старой «% от опубл.» нет.
    expect((sub.match(/%/g) || []).length).toBe(1);
    expect(await ip.locator(".plans-summary").innerText()).not.toContain("от опубл.");
    // Декабрь без решённых: пустое состояние «нет итогов».
    await page.locator('#planMonths [data-month="2026-12"]').click();
    expect(await ip.locator(".plans-outcomes .plan-win-total .v").textContent()).toBe("нет итоговпока нет решённых закупок");
    expect(await ip.locator(".share .plan-win-share").first().textContent()).toBe("нет итогов");
    // КТ: в лот не вышли — 0 из 4 опубл., все 4 без лота на 55,8 млн.
    await page.locator('#productSwitch [data-product="kt"]').click();
    await page.locator('#planMonths [data-month="2026-11"]').click();
    const kt = page.locator("#tab-plans-kt");
    const ktLot = kt.locator(".plans-summary .plan-lot-total");
    expect(norm(await ktLot.locator(".v").textContent())).toBe("0 млн ₸ · 0 шт.");
    expect(norm(await ktLot.locator(".sub").textContent())).toBe("0 из 4 опубл. (0%) · без лота: 4 опубл. · 55,8 млн ₸");
    const ktPub = kt.locator(".readout:not(.plans-outcomes) > div").filter({ hasText: "Опубликовано / Договор" });
    expect(norm(await ktPub.locator(":scope > .v").textContent())).toBe("55,8 млн ₸ · 4 шт.");
    expect(await kt.locator(".plans-outcomes .plan-win-total .v").textContent()).toBe("нет итоговпока нет решённых закупок");
    // Старой суммы 127,1 (смесь «все месяцы») на экране нет.
    const bodyText = await page.locator("body").innerText();
    expect(bodyText).not.toContain("127,1");
    expect(bodyText).not.toContain("127.1");
    if (width === 375) expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }, publishedFixture());
}, 60000);
