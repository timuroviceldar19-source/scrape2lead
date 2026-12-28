import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Locator, type Page } from "playwright";
import { describe, expect, it } from "vitest";
import { buildPlanCut, buildPlansMonitorView } from "../../src/bitrix/salesPult/plans/aggregate.js";
import type { NormalizedPlanDeal, PlansGroupSliceView } from "../../src/bitrix/salesPult/plans/types.js";
import { buildManagerVariant, renderManagerVariant } from "../../src/bitrix/salesPult/variants/manager.js";
import { renderPultHtml, type RegisterPagePayload, type SalesPultPayload } from "../../src/bitrix/salesPult/site.js";
import { fixture } from "../fixtures/sales-pult/contracts.js";

const norm = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();
const M = (value: number) => Math.round(value * 1e6);

function slice(sum: number, count: number) {
  return { sum, count };
}

/**
 * Golden-модель аудита (ИП 2026-11): 388,7 млн / 29 планов.
 * inWork 217,7/19 = new 47,8/5 + published 153,1/11 (withLot 106,8/6 + withoutLot 46,3/5) + other 16,8/3;
 * won 94,0/3; lost 51,3/4; cancelled 25,7/3 = failed 19,7/2 + other 6,0/1.
 * KT 2026-11: 55,8/4 published without lot. 2027: ИП 92,8/8, КТ 39,0/3.
 */
function goldenDeals(): NormalizedPlanDeal[] {
  const deals: NormalizedPlanDeal[] = [];
  let seq = 0;
  const add = (
    group: "ИП" | "КТ",
    month: string,
    sums: number[],
    extra: Partial<NormalizedPlanDeal> | ((id: string, i: number) => Partial<NormalizedPlanDeal>) = {}
  ) => {
    sums.forEach((sum, i) => {
      seq += 1;
      const id = String(seq);
      const e = typeof extra === "function" ? extra(id, i) : extra;
      deals.push({
        id, group, month, managerId: "s", managerName: "Алия Тестовая",
        sum, qty: 1, price: sum,
        customerName: `Заказчик ${id}`, customerBin: String(100000000000 + seq),
        itemName: "Интерактивная панель", truCode: "", kind: "Интерактивные панели", method: "Конкурс",
        portalStatus: "Опубликован", dateCreate: `${month}-01`,
        isOpen: false, isNewStage: false, outcomeCategory: "open", outcomeKey: "",
        isWonCrm: false, isLostCrm: false,
        dealUrl: `https://example.invalid/deal/${id}`, planUrl: `https://example.invalid/plan/${id}`, planNumber: `P-${id}`,
        ...e
      });
    });
  };

  // ИП 2026-11 — 29 планов, 388,7 млн.
  add("ИП", "2026-11", [40, 30, 24].map(M), {
    outcomeCategory: "won", outcomeKey: "won", portalStatus: "Договор действует", isWonCrm: true
  }); // 94,0 / 3
  add("ИП", "2026-11", [20, 15, 10, 6.3].map(M), {
    outcomeCategory: "lost", outcomeKey: "lost", portalStatus: "Проиграна", isLostCrm: true
  }); // 51,3 / 4
  add("ИП", "2026-11", [10, 9.7].map(M), (id, i) => i === 0
    ? { outcomeCategory: "cancelled", outcomeKey: `failed:${id}`, portalStatus: "Отменён" }
    : { outcomeCategory: "cancelled", outcomeKey: `cancelled:${id}`, portalStatus: "Закупка не состоялась" }); // 19,7 / 2
  add("ИП", "2026-11", [6].map(M), (id) => ({
    outcomeCategory: "cancelled", outcomeKey: `cancelled:${id}`, portalStatus: "Отменён"
  })); // 6,0 / 1
  add("ИП", "2026-11", [25, 20, 18, 15, 14, 14.8].map(M), (id) => ({
    outcomeCategory: "published", outcomeKey: `published:lot:${id}`, lotRefs: [`lot-${id}`], portalStatus: "Опубликован"
  })); // 106,8 / 6
  add("ИП", "2026-11", [12, 10, 9, 8, 7.3].map(M), (id) => ({
    outcomeCategory: "published", outcomeKey: `published:free:${id}`, portalStatus: "Опубликован"
  })); // 46,3 / 5
  add("ИП", "2026-11", [10, 9.5, 9, 8.5, 10.8].map(M), (id, i) => ({
    outcomeCategory: "open", outcomeKey: "", portalStatus: "Новая", isOpen: true, isNewStage: true,
    dateCreate: i === 0 ? "2026-11-08" : "2026-11-01",
    ...(i === 0 ? { customerName: "Целевой Заказчик" } : {})
  })); // 47,8 / 5; первый создан 08.11 — попадает в «Новые за 7 дней»
  add("ИП", "2026-11", [5.8].map(M), (id) => ({
    outcomeCategory: "published", outcomeKey: `contract-draft:${id}`, portalStatus: "Проект договора", isOpen: true
  })); // черновик — в «Прочие открытые»
  add("ИП", "2026-11", [6, 5].map(M), {
    outcomeCategory: "open", outcomeKey: "", portalStatus: "В работе", isOpen: true, isNewStage: false
  }); // 16,8 / 3 всего в «Прочих открытых»

  // КТ 2026-11 — 4 опубликованных без лота, 55,8 млн.
  add("КТ", "2026-11", [13.95, 13.95, 13.95, 13.95].map(M), (id) => ({
    outcomeCategory: "published", outcomeKey: `published:kt:${id}`, portalStatus: "Опубликован"
  }));

  // ИП 2027 — 8 планов, 92,8 млн: 4 новых (42,8), 2 опубликованных с лотом (30,0), 2 победы (20,0).
  add("ИП", "2027-01", [10, 10, 10, 12.8].map(M), {
    outcomeCategory: "open", outcomeKey: "", portalStatus: "Новая", isOpen: true, isNewStage: true, dateCreate: "2027-01-05"
  });
  add("ИП", "2027-01", [15, 15].map(M), (id) => ({
    outcomeCategory: "published", outcomeKey: `published:2027lot:${id}`, lotRefs: [`lot-${id}`],
    portalStatus: "Опубликован", dateCreate: "2027-01-05"
  }));
  add("ИП", "2027-01", [10, 10].map(M), {
    outcomeCategory: "won", outcomeKey: "won", portalStatus: "Договор действует", isWonCrm: true, dateCreate: "2027-01-05"
  });

  // КТ 2027 — 3 опубликованных без лота, 39,0 млн.
  add("КТ", "2027-02", [13, 13, 13].map(M), (id) => ({
    outcomeCategory: "published", outcomeKey: `published:kt27:${id}`, portalStatus: "Опубликован", dateCreate: "2027-02-05"
  }));

  return deals;
}

function expectSlice(actual: { sum: number; count: number }, sum: number, count: number) {
  expect(actual.sum).toBeCloseTo(sum, 4);
  expect(actual.count).toBe(count);
}

const CUT_KEYS = [
  "cancelled", "cancelledFailed", "cancelledOther",
  "inWork", "inWorkNew", "inWorkOther", "inWorkPublished", "inWorkWithLot", "inWorkWithoutLot",
  "lost", "won"
];

/** Строгие инварианты разреза и воронки для любого среза (total / месяц / all). */
function checkInvariants(s: PlansGroupSliceView, label: string) {
  const { total, cut, funnel } = s;
  expect(Object.keys(cut).sort(), `${label}: состав cut`).toEqual(CUT_KEYS);
  expect(Object.keys(funnel).sort(), `${label}: воронка без КП и заявок`).toEqual(["lots", "plans", "won"]);

  // Σ верхних плиток = итог (сумма и количество).
  const topSum = cut.inWork.sum + cut.won.sum + cut.lost.sum + cut.cancelled.sum;
  const topCount = cut.inWork.count + cut.won.count + cut.lost.count + cut.cancelled.count;
  expect(topSum, `${label}: Σ плиток = total.sum`).toBeCloseTo(total.sum, 4);
  expect(topCount, `${label}: Σ плиток = total.count`).toBe(total.count);

  // Внутри «В работе»: new + published + прочие = inWork.
  expect(cut.inWorkNew.sum + cut.inWorkPublished.sum + cut.inWorkOther.sum, `${label}: new + published + other = inWork`)
    .toBeCloseTo(cut.inWork.sum, 4);
  expect(cut.inWorkNew.count + cut.inWorkPublished.count + cut.inWorkOther.count, `${label}: count new + published + other = inWork`)
    .toBe(cut.inWork.count);

  // Внутри «Опубликовано»: withLot + withoutLot = published.
  expect(cut.inWorkWithLot.sum + cut.inWorkWithoutLot.sum, `${label}: withLot + withoutLot = published`)
    .toBeCloseTo(cut.inWorkPublished.sum, 4);
  expect(cut.inWorkWithLot.count + cut.inWorkWithoutLot.count, `${label}: count withLot + withoutLot = published`)
    .toBe(cut.inWorkPublished.count);

  // Внутри «Отменено»: failed + other = cancelled.
  expect(cut.cancelledFailed.sum + cut.cancelledOther.sum, `${label}: failed + other = cancelled`)
    .toBeCloseTo(cut.cancelled.sum, 4);
  expect(cut.cancelledFailed.count + cut.cancelledOther.count, `${label}: count failed + other = cancelled`)
    .toBe(cut.cancelled.count);

  // Воронка выводится из разреза: план = итог, лот = вышли в лот, победа = забрали мы.
  expect(funnel.plans.sum).toBeCloseTo(total.sum, 4);
  expect(funnel.plans.count).toBe(total.count);
  expect(funnel.lots.sum).toBeCloseTo(cut.inWorkWithLot.sum, 4);
  expect(funnel.lots.count).toBe(cut.inWorkWithLot.count);
  expect(funnel.won.sum).toBeCloseTo(cut.won.sum, 4);
  expect(funnel.won.count).toBe(cut.won.count);

  // Легаси-поле published — та же опубликованная база (без черновиков), что и inWorkPublished.
  expect(cut.inWorkPublished.sum).toBeCloseTo(total.publishedSum ?? 0, 4);
  expect(cut.inWorkPublished.count).toBe(total.publishedCount ?? 0);
}

describe("W2-C: разрез планов, подплитки и воронка (golden)", () => {
  it("ИП 2026-11: 388,7 млн / 29 планов, непересекающиеся плитки и подплитки", () => {
    const view = buildPlansMonitorView(goldenDeals(), { asOfDate: "2026-11-10" });
    const s = view.ip!.monthViews["2026-11"];
    expect(s.total.sum).toBeCloseTo(388.7e6, 4);
    expect(s.total.count).toBe(29);

    expectSlice(s.cut.inWork, 217.7e6, 19);
    expectSlice(s.cut.won, 94.0e6, 3);
    expectSlice(s.cut.lost, 51.3e6, 4);
    expectSlice(s.cut.cancelled, 25.7e6, 3);
    expectSlice(s.cut.cancelledFailed, 19.7e6, 2);
    expectSlice(s.cut.cancelledOther, 6.0e6, 1);
    expectSlice(s.cut.inWorkNew, 47.8e6, 5);
    expectSlice(s.cut.inWorkPublished, 153.1e6, 11);
    expectSlice(s.cut.inWorkWithLot, 106.8e6, 6);
    expectSlice(s.cut.inWorkWithoutLot, 46.3e6, 5);
    expectSlice(s.cut.inWorkOther, 16.8e6, 3);

    // Легаси-поля сохранены и совпадают с разрезом на golden-фикстуре.
    expect(s.total).toMatchObject({
      publishedCount: 11, withLotCount: 6, publishedWithoutLotCount: 5,
      wonCount: 3, lostCount: 4, cancelledCount: 3, newCount: 5
    });
    expect(s.total.publishedSum).toBeCloseTo(153.1e6, 4);
    expect(s.total.withLotSum).toBeCloseTo(106.8e6, 4);
    expect(s.total.publishedWithoutLotSum).toBeCloseTo(46.3e6, 4);
    expect(s.total.wonSum).toBeCloseTo(94.0e6, 4);
    expect(s.total.lostSum).toBeCloseTo(51.3e6, 4);
    expect(s.total.cancelledSum).toBeCloseTo(25.7e6, 4);
    expect(s.total.newSum).toBeCloseTo(47.8e6, 4);

    // Воронка.
    expect(s.funnel.plans).toEqual(slice(388.7e6, 29));
    expect(s.funnel.lots).toEqual(slice(106.8e6, 6));
    expect(s.funnel.won).toEqual(slice(94.0e6, 3));

    const kt = view.kt!.monthViews["2026-11"];
    expect(kt.total.sum).toBeCloseTo(55.8e6, 4);
    expect(kt.total.count).toBe(4);
    expectSlice(kt.cut.inWork, 55.8e6, 4);
    expectSlice(kt.cut.won, 0, 0);
    expectSlice(kt.cut.lost, 0, 0);
    expectSlice(kt.cut.cancelled, 0, 0);
    expectSlice(kt.cut.inWorkNew, 0, 0);
    expectSlice(kt.cut.inWorkPublished, 55.8e6, 4);
    expectSlice(kt.cut.inWorkWithLot, 0, 0);
    expectSlice(kt.cut.inWorkWithoutLot, 55.8e6, 4);
    expectSlice(kt.cut.inWorkOther, 0, 0);
    expect(kt.funnel.plans).toEqual(slice(55.8e6, 4));
    expect(kt.funnel.lots).toEqual(slice(0, 0));
    expect(kt.funnel.won).toEqual(slice(0, 0));
  });

  it("инварианты разреза выполняются на каждом срезе: total, каждый месяц и all", () => {
    const view = buildPlansMonitorView(goldenDeals(), { asOfDate: "2026-11-10" });
    const ip = view.ip!, kt = view.kt!;
    expect(Object.keys(ip.monthViews).sort()).toEqual(["2026-11", "2027-01", "all"]);
    expect(Object.keys(kt.monthViews).sort()).toEqual(["2026-11", "2027-02", "all"]);
    checkInvariants(ip, "ИП all");
    checkInvariants(kt, "КТ all");
    for (const [month, s] of Object.entries(ip.monthViews)) checkInvariants(s, `ИП ${month}`);
    for (const [month, s] of Object.entries(kt.monthViews)) checkInvariants(s, `КТ ${month}`);

    // «all» = сумма месяцев: 481,5 млн / 37 планов у ИП, 94,8 млн / 7 у КТ.
    expect(ip.total.sum).toBeCloseTo(481.5e6, 4);
    expect(ip.total.count).toBe(37);
    expectSlice(ip.cut.inWork, 290.5e6, 25);
    expectSlice(ip.cut.won, 114.0e6, 5);
    expectSlice(ip.cut.lost, 51.3e6, 4);
    expectSlice(ip.cut.cancelled, 25.7e6, 3);
    expectSlice(ip.cut.inWorkNew, 90.6e6, 9);
    expectSlice(ip.cut.inWorkPublished, 183.1e6, 13);
    expectSlice(ip.cut.inWorkWithLot, 136.8e6, 8);
    expectSlice(ip.cut.inWorkWithoutLot, 46.3e6, 5);
    expectSlice(ip.cut.inWorkOther, 16.8e6, 3);
    expect(kt.total.sum).toBeCloseTo(94.8e6, 4);
    expect(kt.total.count).toBe(7);
    expectSlice(kt.cut.inWork, 94.8e6, 7);
    expectSlice(kt.cut.inWorkPublished, 94.8e6, 7);
    expectSlice(kt.cut.inWorkWithoutLot, 94.8e6, 7);

    // 127,1 млн из старой смеси «все месяцы» не участвует в модели.
    expect(JSON.stringify(view)).not.toMatch(/127[.,]1\s*млн/);
    for (const file of [
      "src/bitrix/salesPult/plans/aggregate.ts",
      "src/bitrix/salesPult/plans/types.ts",
      "src/bitrix/salesPult/page/plans.client.js"
    ]) {
      expect(fs.readFileSync(file, "utf8"), file).not.toMatch(/127[.,]1\s*млн|127[.,]1\s*e6|127100000/);
    }
  });

  it("2027: ИП 92,8/8 и КТ 39,0/3 — только факт, без придуманных целей и прогнозов", () => {
    const view = buildPlansMonitorView(goldenDeals(), { asOfDate: "2026-11-10" });
    const ip27 = view.ip!.monthViews["2027-01"];
    expect(ip27.total.sum).toBeCloseTo(92.8e6, 4);
    expect(ip27.total.count).toBe(8);
    expectSlice(ip27.cut.inWork, 72.8e6, 6);
    expectSlice(ip27.cut.won, 20.0e6, 2);
    expectSlice(ip27.cut.lost, 0, 0);
    expectSlice(ip27.cut.cancelled, 0, 0);
    expectSlice(ip27.cut.inWorkNew, 42.8e6, 4);
    expectSlice(ip27.cut.inWorkPublished, 30.0e6, 2);
    expectSlice(ip27.cut.inWorkWithLot, 30.0e6, 2);
    expectSlice(ip27.cut.inWorkWithoutLot, 0, 0);
    expectSlice(ip27.cut.inWorkOther, 0, 0);
    expect(ip27.funnel.plans).toEqual(slice(92.8e6, 8));
    expect(ip27.funnel.lots).toEqual(slice(30.0e6, 2));
    expect(ip27.funnel.won).toEqual(slice(20.0e6, 2));

    const kt27 = view.kt!.monthViews["2027-02"];
    expect(kt27.total.sum).toBeCloseTo(39.0e6, 4);
    expect(kt27.total.count).toBe(3);
    expectSlice(kt27.cut.inWork, 39.0e6, 3);
    expectSlice(kt27.cut.won, 0, 0);
    expectSlice(kt27.cut.inWorkPublished, 39.0e6, 3);
    expectSlice(kt27.cut.inWorkWithLot, 0, 0);
    expectSlice(kt27.cut.inWorkWithoutLot, 39.0e6, 3);
    expectSlice(kt27.cut.inWorkNew, 0, 0);
    expectSlice(kt27.cut.inWorkOther, 0, 0);
    expect(kt27.funnel.plans).toEqual(slice(39.0e6, 3));
    expect(kt27.funnel.lots).toEqual(slice(0, 0));
    expect(kt27.funnel.won).toEqual(slice(0, 0));
  });

  it("пересечение new+published решается явным правилом: опубликованный не считается «Ждут разбора»", () => {
    const [sample] = goldenDeals();
    const mk = (id: string, sum: number, extra: Partial<NormalizedPlanDeal>): NormalizedPlanDeal => ({
      ...sample, id, sum, price: sum, customerName: `Заказчик ${id}`, customerBin: `bin-${id}`, ...extra
    });
    const deals: NormalizedPlanDeal[] = [
      mk("o1", 5e6, {
        outcomeCategory: "published", outcomeKey: "published:overlap", lotRefs: ["lot-o1"],
        portalStatus: "Опубликован", isOpen: true, isNewStage: true
      }),
      mk("o2", 3e6, { outcomeCategory: "open", outcomeKey: "", portalStatus: "Новая", isOpen: true, isNewStage: true }),
      mk("o3", 2e6, {
        outcomeCategory: "published", outcomeKey: "contract-draft:o3", portalStatus: "Проект договора",
        isOpen: true, isNewStage: false
      })
    ];
    const cut = buildPlanCut(deals);
    expectSlice(cut.inWork, 10e6, 3);
    expectSlice(cut.inWorkNew, 3e6, 1);
    expectSlice(cut.inWorkPublished, 5e6, 1);
    expectSlice(cut.inWorkWithLot, 5e6, 1);
    expectSlice(cut.inWorkWithoutLot, 0, 0);
    expectSlice(cut.inWorkOther, 2e6, 1);

    const view = buildPlansMonitorView(deals, { asOfDate: "2026-11-10" });
    checkInvariants(view.ip!, "ИП overlap");
    // Легаси-счётчик «Новых» не меняем: старые тесты и контракт W1-K смотрят на newCount по стадии.
    expect(view.ip!.total.newCount).toBe(2);
  });
});

type SliceData = { sum: number; count: number };
type SummaryData = {
  total: SliceData;
  check: SliceData;
  tiles: Array<SliceData & { key: string | null }>;
  parts: Record<string, SliceData & { withoutSum: number | null; withoutCount: number | null }>;
  funnel: Record<string, SliceData & { share: number; sharePlan: number | null }>;
  new7: SliceData | null;
  text: string;
};

async function summaryData(pane: Locator): Promise<SummaryData> {
  return pane.locator(".plans-summary").evaluate((el) => {
    const sliceOf = (node: Element | null): { sum: number; count: number } | null => node ? {
      sum: Number(node.getAttribute("data-sum")), count: Number(node.getAttribute("data-count"))
    } : null;
    const cutBox = el.querySelector("[data-plan-cut-check-sum]");
    return {
      total: {
        sum: Number(el.getAttribute("data-plan-total-sum")),
        count: Number(el.getAttribute("data-plan-total-count"))
      },
      check: {
        sum: Number(cutBox?.getAttribute("data-plan-cut-check-sum")),
        count: Number(cutBox?.getAttribute("data-plan-cut-check-count"))
      },
      tiles: [...el.querySelectorAll("[data-plan-cut]")].map((n) => ({
        key: n.getAttribute("data-plan-cut"),
        sum: Number(n.getAttribute("data-sum")),
        count: Number(n.getAttribute("data-count"))
      })),
      parts: Object.fromEntries([...el.querySelectorAll("[data-plan-part]")].map((n) => [
        n.getAttribute("data-plan-part") as string,
        {
          sum: Number(n.getAttribute("data-sum")),
          count: Number(n.getAttribute("data-count")),
          withoutSum: n.hasAttribute("data-without-sum") ? Number(n.getAttribute("data-without-sum")) : null,
          withoutCount: n.hasAttribute("data-without-count") ? Number(n.getAttribute("data-without-count")) : null
        }
      ])),
      funnel: Object.fromEntries([...el.querySelectorAll("[data-funnel-step]")].map((n) => [
        n.getAttribute("data-funnel-step") as string,
        {
          sum: Number(n.getAttribute("data-sum")),
          count: Number(n.getAttribute("data-count")),
          share: Number(n.getAttribute("data-share")),
          sharePlan: n.hasAttribute("data-share-plan") ? Number(n.getAttribute("data-share-plan")) : null
        }
      ])),
      new7: sliceOf(el.querySelector("[data-plan-new7]")),
      text: (el.textContent || "").replace(/\s+/g, " ").trim()
    };
  }) as Promise<SummaryData>;
}

function goldenPayload(): SalesPultPayload {
  const p: SalesPultPayload = JSON.parse(fs.readFileSync("tests/fixtures/sales-pult/midday.json", "utf8"));
  p.plans = buildPlansMonitorView(goldenDeals(), { asOfDate: "2026-11-10" });
  return p;
}

async function withPage(html: string, width: number, run: (page: Page) => Promise<void>, hash = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wave2-plans-"));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    page.setDefaultTimeout(5000);
    await page.route("https://fonts.googleapis.com/**", (r) => r.abort());
    const file = path.join(dir, "index.html");
    fs.writeFileSync(file, html);
    await page.goto(pathToFileURL(file).href + hash);
    await run(page);
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

function expectCutTiles(data: SummaryData, expected: Array<[string, number, number]>) {
  expect(data.tiles.map((t) => t.key)).toEqual(expected.map(([key]) => key));
  expect(data.tiles.map((t) => [t.sum, t.count])).toEqual(expected.map(([, sum, count]) => [sum, count]));
  const sum = data.tiles.reduce((s, t) => s + t.sum, 0);
  const count = data.tiles.reduce((s, t) => s + t.count, 0);
  expect(sum).toBe(data.total.sum);
  expect(count).toBe(data.total.count);
  expect(data.check).toEqual({ sum: data.total.sum, count: data.total.count });
}

describe("W2-C: браузер — разрез, подплитки, воронка и «Найти открытый план»", () => {
  it.each([1440, 375])("ИП/КТ 2026 и 2027, 1440/375 px: %s px", async (width) => {
    await withPage(renderPultHtml(goldenPayload()), width, async (page) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const ipPane = page.locator("#tab-plans-ip");
      await ipPane.locator(".plans-summary").waitFor({ state: "visible" });

      // --- ИП 2026 (по умолчанию выбран весь 2026 год) ---
      const ip26 = await summaryData(ipPane);
      expect(ip26.total).toEqual({ sum: 388700000, count: 29 });
      expectCutTiles(ip26, [
        ["inWork", 217700000, 19], ["won", 94000000, 3], ["lost", 51300000, 4], ["cancelled", 25700000, 3]
      ]);
      expect(ip26.parts.inWorkNew).toEqual({ sum: 47800000, count: 5, withoutSum: null, withoutCount: null });
      expect(ip26.parts.inWorkPublished).toEqual({ sum: 153100000, count: 11, withoutSum: null, withoutCount: null });
      expect(ip26.parts.inWorkWithLot).toEqual({ sum: 106800000, count: 6, withoutSum: 46300000, withoutCount: 5 });
      expect(ip26.parts.inWorkOther).toEqual({ sum: 16800000, count: 3, withoutSum: null, withoutCount: null });

      // Подплитки внутри «В работе»: new + published + прочие = inWork; withLot + withoutLot = published.
      expect(ip26.parts.inWorkNew.sum + ip26.parts.inWorkPublished.sum + ip26.parts.inWorkOther.sum).toBe(217700000);
      expect(ip26.parts.inWorkNew.count + ip26.parts.inWorkPublished.count + ip26.parts.inWorkOther.count).toBe(19);
      expect(ip26.parts.inWorkWithLot.sum + (ip26.parts.inWorkWithLot.withoutSum ?? 0)).toBe(153100000);
      expect(ip26.parts.inWorkWithLot.count + (ip26.parts.inWorkWithLot.withoutCount ?? 0)).toBe(11);

      // Воронка: план = итог, лот = вышли в лот, победа = забрали мы.
      expect(ip26.funnel.plan).toEqual({ sum: 388700000, count: 29, share: 100, sharePlan: null });
      expect(ip26.funnel.lot).toEqual({
        sum: 106800000, count: 6, share: Math.round(106800000 / 388700000 * 100), sharePlan: null
      });
      expect(ip26.funnel.won).toEqual({
        sum: 94000000, count: 3,
        share: Math.round(94000000 / 106800000 * 100),
        sharePlan: Math.round(94000000 / 388700000 * 100)
      });

      // Тексты: 4 непересекающиеся плитки, подписи подплиток, сумма плиток = итог, воронка без КП.
      for (const expected of [
        "В работе", "217,7 млн ₸ · 19 шт.", "= Ждут разбора + Опубликовано / Договор + прочие открытые",
        "Забрали мы (F3 + партнёр)", "94 млн ₸ · 3 шт.",
        "Ушло конкурентам", "51,3 млн ₸ · 4 шт.",
        "Отменено / изменено", "25,7 млн ₸ · 3 шт.",
        "в т.ч. закупка не состоялась: 19,7 млн ₸ · 2 шт.", "отменена: 6 млн ₸ · 1 шт.",
        "Σ плиток разреза = итог: 388,7 млн ₸ · 29 шт.",
        "Новые за 7 дней (по дате создания, вне разреза):",
        "Ждут разбора (стадия «Новая»)", "47,8 млн ₸ · 5 шт.",
        "Опубликовано / Договор", "153,1 млн ₸ · 11 шт.",
        "в т.ч. вышли в лот", "106,8 млн ₸ · 6 шт.",
        "6 из 11 опубл. (55%) · без лота: 5 опубл. · 46,3 млн ₸",
        "Прочие открытые (черновики и др.)", "16,8 млн ₸ · 3 шт.",
        "Воронка: План → Лот → Победа", "КП и заявки не отслеживаются",
        "вышли в лот · 27% от плана", "забрали мы · 88% от лота · 24% от плана",
        "388,7 млн ₸ · 29 шт.", "106,8 млн ₸ · 6 шт.", "94 млн ₸ · 3 шт."
      ]) {
        expect(ip26.text, `сводка содержит «${expected}»`).toContain(expected);
      }
      expect(ip26.text).not.toContain("127,1");
      expect(ip26.text).not.toContain("127.1");
      expect(ip26.text).not.toContain("NaN");
      expect(ip26.text).not.toContain("Infinity");

      // Доля побед (W1): одна строка «предварительно», как раньше.
      expect(norm(await ipPane.locator('[data-plan-cut="won"] .plan-win-total .v').textContent()))
        .toBe("предварительно (3 из 7 решённых, 43%)");
      // Одна опубликованная база и одна доля в подписи «без лота».
      const pubSub = norm(await ipPane.locator(".plans-summary .plan-lot-total .sub").textContent());
      expect(pubSub).toBe("6 из 11 опубл. (55%) · без лота: 5 опубл. · 46,3 млн ₸");
      expect(pubSub.split("%").length - 1).toBe(1);
      expect(ip26.text).not.toContain("от опубл.");

      // «Новые за 7 дней» — чип вне разреза и вне воронки, в итог не входит.
      expect(await ipPane.locator("[data-plan-cut] [data-plan-new7]").count()).toBe(0);
      expect(await ipPane.locator("[data-funnel-step] [data-plan-new7]").count()).toBe(0);
      expect(ip26.new7).not.toBeNull();
      expect(ip26.new7).toEqual({ sum: 10000000, count: 1 });
      expect(ip26.text).toContain("Новые за 7 дней (по дате создания, вне разреза): 10 млн ₸ · 1 шт.");

      // Видимость подплиток и воронки + геометрия плиток.
      expect(await ipPane.locator("[data-plan-open-parts]").isVisible()).toBe(true);
      expect(await ipPane.locator("[data-plan-funnel]").isVisible()).toBe(true);
      for (const key of ["plan", "lot", "won"]) {
        expect(await ipPane.locator(`[data-funnel-step="${key}"]`).isVisible(), `шаг воронки ${key}`).toBe(true);
      }
      const boxes = await ipPane.locator("[data-plan-cut]").evaluateAll((els) => els.map((el) => {
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), left: Math.round(r.left), right: r.right };
      }));
      expect(boxes).toHaveLength(4);
      for (const box of boxes) expect(box.right).toBeLessThanOrEqual(width + 1);
      if (width === 1440) {
        expect(new Set(boxes.map((b) => b.top)).size).toBe(1);
        expect(boxes[1].left).toBeGreaterThan(boxes[0].left);
        expect(boxes[2].left).toBeGreaterThan(boxes[1].left);
        expect(boxes[3].left).toBeGreaterThan(boxes[2].left);
      } else {
        expect(boxes[0].top).toBe(boxes[1].top);
        expect(boxes[2].top).toBeGreaterThan(boxes[0].top);
        expect(boxes[2].top).toBe(boxes[3].top);
        expect(boxes[2].left).toBe(boxes[0].left);
      }
      await expectNoOverflow(page);

      // «Найти открытый план»: фокус в поиске и фильтрация открытых планов.
      const findOpen = ipPane.locator(".plans-summary [data-plan-find-open]");
      expect(await findOpen.count()).toBe(1);
      expect(norm(await findOpen.innerText())).toContain("Найти открытый план");
      await findOpen.click();
      const searchInput = ipPane.locator(".plan-search-input");
      await expect.poll(() => searchInput.evaluate((el) => document.activeElement === el)).toBe(true);
      await searchInput.fill("Целевой");
      await expect.poll(() => ipPane.locator(".plans-table [data-plan-id]").count()).toBe(1);
      expect(await ipPane.locator(".plans-table .r[data-plan-id]").first().innerText()).toContain("Целевой Заказчик");

      // --- КТ 2026: 55,8 млн / 4, опубликованы без лота ---
      await page.locator('#productSwitch [data-product="kt"]').click();
      const ktPane = page.locator("#tab-plans-kt");
      await ktPane.locator(".plans-summary").waitFor({ state: "visible" });
      const kt26 = await summaryData(ktPane);
      expect(kt26.total).toEqual({ sum: 55800000, count: 4 });
      expectCutTiles(kt26, [
        ["inWork", 55800000, 4], ["won", 0, 0], ["lost", 0, 0], ["cancelled", 0, 0]
      ]);
      expect(kt26.parts.inWorkNew).toEqual({ sum: 0, count: 0, withoutSum: null, withoutCount: null });
      expect(kt26.parts.inWorkPublished).toEqual({ sum: 55800000, count: 4, withoutSum: null, withoutCount: null });
      expect(kt26.parts.inWorkWithLot).toEqual({ sum: 0, count: 0, withoutSum: 55800000, withoutCount: 4 });
      expect(kt26.parts.inWorkOther).toEqual({ sum: 0, count: 0, withoutSum: null, withoutCount: null });
      expect(kt26.funnel.plan).toEqual({ sum: 55800000, count: 4, share: 100, sharePlan: null });
      expect(kt26.funnel.lot).toEqual({ sum: 0, count: 0, share: 0, sharePlan: null });
      expect(kt26.funnel.won).toEqual({ sum: 0, count: 0, share: 0, sharePlan: 0 });
      for (const expected of [
        "55,8 млн ₸ · 4 шт.",
        "0 из 4 опубл. (0%) · без лота: 4 опубл. · 55,8 млн ₸",
        "вышли в лот · 0% от плана", "забрали мы · 0% от лота · 0% от плана"
      ]) expect(kt26.text, `КТ 2026 содержит «${expected}»`).toContain(expected);
      expect(kt26.text).not.toContain("NaN");
      expect(kt26.text).not.toContain("Infinity");
      await expectNoOverflow(page);

      // --- ИП 2027: 92,8 млн / 8; воронка 92,8 → 30,0 → 20,0 ---
      await page.locator('#productSwitch [data-product="ip"]').click();
      await ipPane.locator(".plans-summary").waitFor({ state: "visible" });
      expect(await page.locator('#planMonths [data-month="2027-all"]').count()).toBe(1);
      await page.locator('#planMonths [data-month="2027-all"]').click();
      await expect.poll(() => ipPane.locator(".plans-summary").getAttribute("data-slice")).toBe("2027-all");
      const ip27 = await summaryData(ipPane);
      expect(ip27.total).toEqual({ sum: 92800000, count: 8 });
      expectCutTiles(ip27, [
        ["inWork", 72800000, 6], ["won", 20000000, 2], ["lost", 0, 0], ["cancelled", 0, 0]
      ]);
      expect(ip27.parts.inWorkNew).toEqual({ sum: 42800000, count: 4, withoutSum: null, withoutCount: null });
      expect(ip27.parts.inWorkPublished).toEqual({ sum: 30000000, count: 2, withoutSum: null, withoutCount: null });
      expect(ip27.parts.inWorkWithLot).toEqual({ sum: 30000000, count: 2, withoutSum: 0, withoutCount: 0 });
      expect(ip27.parts.inWorkOther).toEqual({ sum: 0, count: 0, withoutSum: null, withoutCount: null });
      expect(ip27.funnel.plan).toEqual({ sum: 92800000, count: 8, share: 100, sharePlan: null });
      expect(ip27.funnel.lot).toEqual({
        sum: 30000000, count: 2, share: Math.round(30000000 / 92800000 * 100), sharePlan: null
      });
      expect(ip27.funnel.won).toEqual({
        sum: 20000000, count: 2,
        share: Math.round(20000000 / 30000000 * 100),
        sharePlan: Math.round(20000000 / 92800000 * 100)
      });
      expect(norm(await ipPane.locator(".plans-summary .hero-num .big").textContent())).toBe("92,8");
      for (const expected of [
        "92,8 млн ₸ · 8 шт.", "42,8 млн ₸ · 4 шт.", "30 млн ₸ · 2 шт.", "20 млн ₸ · 2 шт.",
        "вышли в лот · 32% от плана", "забрали мы · 67% от лота · 22% от плана"
      ]) expect(ip27.text, `ИП 2027 содержит «${expected}»`).toContain(expected);
      expect(ip27.text).not.toContain("388,7");
      expect(ip27.text).not.toContain("217,7");
      expect(ip27.text).not.toContain("127,1");
      expect(ip27.text).not.toMatch(/прогноз|цель|forecast|goal/i);
      expect(ip27.text).not.toContain("NaN");
      expect(ip27.text).not.toContain("Infinity");
      expect(await ipPane.locator("[data-plan-funnel]").isVisible()).toBe(true);
      await expectNoOverflow(page);

      // --- КТ 2027: 39,0 млн / 3, опубликованы без лота ---
      await page.locator('#productSwitch [data-product="kt"]').click();
      await ktPane.locator(".plans-summary").waitFor({ state: "visible" });
      await page.locator('#planMonths [data-month="2027-all"]').click();
      await expect.poll(() => ktPane.locator(".plans-summary").getAttribute("data-slice")).toBe("2027-all");
      const kt27 = await summaryData(ktPane);
      expect(kt27.total).toEqual({ sum: 39000000, count: 3 });
      expectCutTiles(kt27, [
        ["inWork", 39000000, 3], ["won", 0, 0], ["lost", 0, 0], ["cancelled", 0, 0]
      ]);
      expect(kt27.parts.inWorkNew).toEqual({ sum: 0, count: 0, withoutSum: null, withoutCount: null });
      expect(kt27.parts.inWorkPublished).toEqual({ sum: 39000000, count: 3, withoutSum: null, withoutCount: null });
      expect(kt27.parts.inWorkWithLot).toEqual({ sum: 0, count: 0, withoutSum: 39000000, withoutCount: 3 });
      expect(kt27.parts.inWorkOther).toEqual({ sum: 0, count: 0, withoutSum: null, withoutCount: null });
      expect(kt27.funnel.plan).toEqual({ sum: 39000000, count: 3, share: 100, sharePlan: null });
      expect(kt27.funnel.lot).toEqual({ sum: 0, count: 0, share: 0, sharePlan: null });
      expect(kt27.funnel.won).toEqual({ sum: 0, count: 0, share: 0, sharePlan: 0 });
      expect(norm(await ktPane.locator(".plans-summary .hero-num .big").textContent())).toBe("39");
      expect(kt27.text).toContain("39 млн ₸ · 3 шт.");
      expect(kt27.text).toContain("0 из 3 опубл. (0%) · без лота: 3 опубл. · 39 млн ₸");
      expect(kt27.text).not.toContain("NaN");
      expect(kt27.text).not.toContain("Infinity");
      await expectNoOverflow(page);

      expect(errors).toEqual([]);
    }, "#plans-ip");
  }, 90000);
});

describe("W2-C: вид менеджера (VIEWER) — тот же разрез и воронка", () => {
  function managerHtml(): string {
    const f = fixture();
    const deals = goldenDeals();
    f.payload.plans = buildPlansMonitorView(deals, { asOfDate: "2026-11-10" });
    const reg: RegisterPagePayload = {
      asOfDate: f.payload.asOfDate, generatedAt: f.payload.generatedAt, portal: f.payload.portal, register: f.register
    };
    const variant = buildManagerVariant({
      pult: structuredClone(f.payload), reg, planDeals: deals, managerId: "s", aliases: f.aliases
    });
    expect(variant).not.toBeNull();
    expect(variant!.pult.viewer).toMatchObject({ kind: "manager", managerId: "s" });
    expect(variant!.pult.plans?.ip?.monthViews?.["2026-11"]?.cut.inWork).toEqual({ sum: 217700000, count: 19 });
    expect(variant!.pult.plans?.ip?.monthViews?.["2026-11"]?.funnel.lots).toEqual({ sum: 106800000, count: 6 });
    const rendered = renderManagerVariant(variant!);
    expect(rendered.index).toContain("HUNTER");
    const html = rendered.detail;
    const payload = JSON.parse(/const PAYLOAD = (.*?);\s*const VIEW/s.exec(html)![1]) as {
      viewer?: { kind?: string }; plans?: { asOf: string; ip?: { total: { sum: number; count: number } } };
    };
    expect(payload.viewer?.kind).toBe("manager");
    expect(payload.plans?.ip?.total.count).toBe(37);
    expect(payload.plans?.ip?.total.sum).toBeCloseTo(481.5e6, 2);
    return html;
  }

  it.each([1440, 375])("менеджер видит 4 плитки, подплитки и воронку без оверфлоу: %s px", async (width) => {
    const html = managerHtml();
    await withPage(html, width, async (page) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const pane = page.locator("#tab-plans-ip");
      await pane.locator(".plans-summary").waitFor({ state: "visible" });
      const data = await summaryData(pane);
      expect(data.total).toEqual({ sum: 388700000, count: 29 });
      expectCutTiles(data, [
        ["inWork", 217700000, 19], ["won", 94000000, 3], ["lost", 51300000, 4], ["cancelled", 25700000, 3]
      ]);
      expect(data.parts.inWorkNew).toEqual({ sum: 47800000, count: 5, withoutSum: null, withoutCount: null });
      expect(data.parts.inWorkPublished).toEqual({ sum: 153100000, count: 11, withoutSum: null, withoutCount: null });
      expect(data.parts.inWorkWithLot).toEqual({ sum: 106800000, count: 6, withoutSum: 46300000, withoutCount: 5 });
      expect(data.parts.inWorkOther).toEqual({ sum: 16800000, count: 3, withoutSum: null, withoutCount: null });
      expect(data.funnel.plan).toEqual({ sum: 388700000, count: 29, share: 100, sharePlan: null });
      expect(data.funnel.lot).toEqual({ sum: 106800000, count: 6, share: 27, sharePlan: null });
      expect(data.funnel.won).toEqual({ sum: 94000000, count: 3, share: 88, sharePlan: 24 });
      expect(data.text).toContain("КП и заявки не отслеживаются");
      expect(data.text).not.toContain("NaN");
      expect(await pane.locator("[data-plan-open-parts]").isVisible()).toBe(true);
      expect(await pane.locator("[data-plan-funnel]").isVisible()).toBe(true);
      expect(await pane.locator(".plans-summary [data-plan-find-open]").count()).toBe(1);
      expect(await pane.locator(".plan-search-input").count()).toBe(1);
      await expectNoOverflow(page);
      expect(errors).toEqual([]);
    }, "#plans-ip");
  }, 60000);
});
