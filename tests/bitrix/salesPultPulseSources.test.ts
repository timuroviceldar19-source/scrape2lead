import { describe, expect, it } from "vitest";
import { buildManagerPulse, buildMorningPulse, lossPulseItems, stockDemandPulseItems } from "../../src/bitrix/salesPult/pulse.js";
import { buildStockDemand, summarizeStagnantDemand, type StockAvailability } from "../../src/bitrix/salesPult/stock/availability.js";
import { buildDirectorDigest } from "../../src/bitrix/salesPult/chatReport.js";
import type { RecentCheaperRejectionsSummary } from "../../src/kz/competitors/losses.js";
import { buildManagerVariant, renderManagerVariant } from "../../src/bitrix/salesPult/variants/manager.js";
import { emptyRadarGroup, computeRadarKpis } from "../../src/bitrix/salesPult/radar/aggregate.js";
import type { RadarCard, RadarView } from "../../src/bitrix/salesPult/radar/types.js";
import { fixture } from "../fixtures/sales-pult/contracts.js";

// Все данные выдуманные: лоты, суммы, компании.
const AS_OF = "2026-11-17";
const NOW = "2026-11-17T04:00:00.000Z";

function summary(items: Array<{ group: "ИП" | "КТ"; ourPrice: number }>): RecentCheaperRejectionsSummary {
  return {
    count: items.length,
    sumOur: items.reduce((s, x) => s + x.ourPrice, 0),
    items: items.map((x, i) => ({
      group: x.group, lotNumber: `L-${i}`, date: "2026-11-16", kind: "Интерактивные панели",
      ourPrice: x.ourPrice, winnerPrice: x.ourPrice + 100_000, url: "https://example.invalid/lot",
      ourCompany: "ТОО «Демо Ф3»", customerName: "Школа Тест"
    }))
  };
}

describe("пульс: свежие отклонения при цене ниже победителя", () => {
  it("даёт красный пункт с суммой и ведёт на вкладку группы с большей суммой", () => {
    const items = lossPulseItems(summary([
      { group: "КТ", ourPrice: 3_000_000 },
      { group: "ИП", ourPrice: 1_000_000 },
      { group: "КТ", ourPrice: 2_000_000 }
    ]));
    expect(items).toHaveLength(1);
    const [item] = items;
    expect(item.severity).toBe("red");
    expect(item.area).toBe("losses");
    expect(item.amount).toBe(6_000_000);
    expect(item.href).toBe("#competitors-kt");
    expect(item.title).toMatch(/ниже победителя/);
    expect(item.value).toMatch(/3 заявки/);
    // данные «Конкурентов» закрыты: менеджеру и на ТВ не показываются
    expect(item.finance).toBe(true);
  });

  it("без свежих отклонений или без данных пунктов нет", () => {
    expect(lossPulseItems(summary([]))).toEqual([]);
    expect(lossPulseItems(null)).toEqual([]);
    expect(lossPulseItems(undefined)).toEqual([]);
  });

  it("попадает в пульс директора и в дайджест, но не в пульс менеджера", () => {
    const extra = lossPulseItems(summary([{ group: "ИП", ourPrice: 4_000_000 }]));
    const pulse = buildMorningPulse({ asOfDate: AS_OF, nowIso: NOW, extraItems: extra });
    expect(pulse.items.map((i) => i.key)).toContain("losses-cheaper");
    expect(buildDirectorDigest(pulse, "https://example.invalid/")).toMatch(/ниже победителя/);
    const managerPulse = buildManagerPulse(null, AS_OF, NOW);
    expect(managerPulse.items.some((i) => i.area === "losses")).toBe(false);
  });
});

describe("пульс менеджера из его личного радара (пункты 1 и 2 вместе)", () => {
  const lot = (id: string, managerId: string, managerName: string, endAt: string, sum: number): RadarCard => ({
    id, dealUrl: `https://example.invalid/crm/deal/details/${id}/`, sourceType: "lot", lotNumber: `LOT-${id}`,
    title: `GZ LOT-${id}`, itemName: "Панель выдуманная", qty: 2, sum, method: "Запрос ценовых предложений",
    status: "Опубликован (прием заявок)", group: "ИП", kind: "Интерактивные панели", customerName: "Школа Тест",
    customerBin: "000000000001", managerId, managerName, startAt: "2026-10-20 10:00", endAt,
    hoursLeft: null, isToday: true, isWithin48h: true, column: "submitToday"
  });

  it("у менеджера в пульсе только его горящий лот; чужой лот и финансы в HTML не попадают", () => {
    const f = fixture();
    const submitToday = [
      lot("501", "s", "Алия Тестовая", "2026-10-28 15:00", 7_000_000),
      lot("502", "t", "Борис Тестовый", "2026-10-28 16:00", 9_000_000)
    ];
    const ip = { ...emptyRadarGroup("ИП"), submitToday, kpis: computeRadarKpis({ submitToday, discussion: [], secondChance: [], missed: [] }) };
    f.payload.radar = { asOf: f.payload.asOfDate, ip, kt: emptyRadarGroup("КТ") };
    const variant = buildManagerVariant({
      pult: f.payload, reg: { asOfDate: f.payload.asOfDate, generatedAt: f.payload.generatedAt, register: f.register },
      planDeals: null, managerId: "s", aliases: f.aliases
    })!;
    const pulse = variant.pult.pulse!;
    expect(pulse.items.length).toBeGreaterThan(0);
    expect(pulse.items.every((i) => i.area === "tender" && !i.finance)).toBe(true);
    expect(pulse.items.map((i) => i.key)).toEqual(["tender-today-ip"]);
    expect(pulse.items[0].href).toBe("#radar-ip?f=today");
    expect(pulse.missing).toEqual([]);
    const pages = renderManagerVariant(variant);
    expect(pages.index).toContain("LOT-501");
    expect(pages.index).not.toContain("LOT-502");
    expect(pages.index).not.toContain("Борис Тестовый");
    const html = pages.detail;
    expect(html).toContain("LOT-501");
    expect(html).not.toContain("LOT-502");
    expect(html).not.toContain("Борис Тестовый");
    expect(html).toContain("#radar-ip?f=today");
  });
});

describe("пульс: склад без расхода нужен в открытых лотах (пункты 1 и 4 вместе)", () => {
  const stock: StockAvailability = {
    asOf: "2026-11-16", stale: false,
    rows: [
      { key: "ИП|Интерактивные панели|75", group: "ИП", kind: "Интерактивные панели", diagonal: 75, qty: 12, stagnantQty: 9 },
      { key: "ИП|Интерактивные панели|86", group: "ИП", kind: "Интерактивные панели", diagonal: 86, qty: 4, stagnantQty: 4 },
      { key: "КТ|Ноутбуки|", group: "КТ", kind: "Ноутбуки", diagonal: null, qty: 30, stagnantQty: 0 },
      { key: "КТ|Мониторы|", group: "КТ", kind: "Мониторы", diagonal: null, qty: 5, stagnantQty: 5 }
    ]
  };
  const lotCard = (id: string, group: "ИП" | "КТ", kind: string, itemName: string, qty: number): RadarCard => ({
    id, dealUrl: "", sourceType: "lot", lotNumber: `LOT-${id}`, title: "", itemName, qty, sum: 1, method: "",
    status: "Опубликован (прием заявок)", group, kind, customerName: "", customerBin: "", managerId: "s", managerName: "s",
    startAt: null, endAt: null, hoursLeft: null, isToday: false, isWithin48h: false, column: "submitToday"
  });
  const radar = (): RadarView => ({
    asOf: "2026-11-17",
    ip: { ...emptyRadarGroup("ИП"), submitToday: [
      lotCard("701", "ИП", "Интерактивные панели", "Интерактивная панель 75", 3),
      // без диагонали: подходит и 75″, и 86″ — но это один лот
      lotCard("702", "ИП", "Интерактивные панели", "Интерактивная панель", 6)
    ] },
    kt: { ...emptyRadarGroup("КТ"), submitToday: [lotCard("703", "КТ", "Ноутбуки", "Ноутбук", 40)] }
  });

  it("каждый лот считается один раз, даже если подходит нескольким строкам склада", () => {
    const summary = summarizeStagnantDemand(stock, radar(), null)!;
    expect(summary).toMatchObject({ lots: 2, qty: 9, stagnantQty: 13 });
    // для строки спроса на «Финансах» лот без диагонали по-прежнему виден у обеих строк
    const perRow = buildStockDemand(stock, radar(), null);
    expect(perRow.find((d) => d.key.endsWith("|75"))?.lots).toBe(2);
    expect(perRow.find((d) => d.key.endsWith("|86"))?.lots).toBe(1);
  });

  it("берёт только виды, где есть и товар без расхода, и спрос; ведёт на склад «Финансов»", () => {
    const items = stockDemandPulseItems(summarizeStagnantDemand(stock, radar(), null));
    expect(items).toHaveLength(1);
    const [item] = items;
    expect(item).toMatchObject({ key: "stock-demand", severity: "yellow", area: "stock", finance: true, href: "./fin.html#f-stock" });
    expect(item.value).toBe("2 лота");
    expect(item.detail).toContain("без расхода 13 шт");
    expect(item.detail).toContain("панели 75″");
    // ноутбуки — спрос есть, но всё продаётся; мониторы — лежат, но спроса нет
    expect(item.detail).not.toMatch(/ноутбук|монитор/i);
  });

  it("нет склада, нет спроса или отчёт устарел — без пункта или с пометкой даты", () => {
    expect(summarizeStagnantDemand(null, radar(), null)).toBeNull();
    expect(stockDemandPulseItems(null)).toEqual([]);
    expect(stockDemandPulseItems(summarizeStagnantDemand(stock, null, null))).toEqual([]);
    expect(stockDemandPulseItems(summarizeStagnantDemand({ ...stock, stale: true }, radar(), null))[0].detail).toContain("на 16.11");
  });
});

describe("вид менеджера: подсказки склада только по его карточкам", () => {
  it("buildManagerVariant сам выкидывает ID чужих сделок из stock.hints", () => {
    const f = fixture();
    const mk = (id: string, managerId: string): RadarCard => ({
      id, dealUrl: "", sourceType: "lot", lotNumber: `LOT-${id}`, title: "", itemName: "Интерактивная панель 75", qty: 2, sum: 1,
      method: "", status: "Опубликован (прием заявок)", group: "ИП", kind: "Интерактивные панели", customerName: "", customerBin: "",
      managerId, managerName: managerId, startAt: null, endAt: null, hoursLeft: null, isToday: false, isWithin48h: false, column: "submitToday"
    });
    const submitToday = [mk("601", "s"), mk("602", "t")];
    f.payload.radar = { asOf: f.payload.asOfDate, ip: { ...emptyRadarGroup("ИП"), submitToday }, kt: emptyRadarGroup("КТ") };
    f.payload.stock = {
      asOf: "2026-10-27", stale: false,
      rows: [{ key: "ИП|Интерактивные панели|75", group: "ИП", kind: "Интерактивные панели", diagonal: 75, qty: 5, stagnantQty: 0 }],
      hints: [{ qty: 5, diagonal: 75, approx: false, ids: ["601", "602"] }]
    };
    const variant = buildManagerVariant({
      pult: f.payload, reg: { asOfDate: f.payload.asOfDate, generatedAt: f.payload.generatedAt, register: f.register },
      planDeals: null, managerId: "s", aliases: f.aliases
    })!;
    expect(variant.pult.stock?.hints).toEqual([{ qty: 5, diagonal: 75, approx: false, ids: ["601"] }]);
    expect(renderManagerVariant(variant).index).not.toContain("\"602\"");
  });
});
