import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyEducationVerdicts, loadEducationVerdicts } from "../../src/kz/market/educationVerdicts.js";
import { loadPanelPrices, panelPriceFor } from "../../src/kz/market/panelShare.js";
import { EDUCATION_CODE } from "../../src/kz/market/educationImport.js";
import { loadMarketView } from "../../src/kz/market/load.js";
import { loadMarketConfig, marketConfigKey } from "../../src/kz/market/config.js";
import type { MarketUnit } from "../../src/kz/market/types.js";

// Все цены и суммы вымышлены.
const prices = {
  defaultDiagonal: 75,
  periods: [
    { from: "2026-01", to: "2026-06", panel: { "65": 50, "75": 100, "86": 120 }, board: 40 },
    { from: "2026-07", to: "2026-12", panel: { "65": 30, "75": 60, "86": 90 }, board: 20 }
  ]
};
const cfg = { ...loadMarketConfig(), ourBins: ["111111111111"], ourCompanyNames: { "111111111111": "Компания Альфа" } };
const MM = "262030.100.000011";
const unit = (id: number, sum: number, extra: Partial<MarketUnit> = {}): MarketUnit => ({
  id, sum, month: "2026-10", date: "2026-10-15", group: "ИП", code: EDUCATION_CODE,
  kind: "Учебные комплекты", qty: 1, price: sum, supplier: `supplier-${id}`, customer: `customer-${id}`,
  supplierName: `Поставщик ${id}`, customerName: `Заказчик ${id}`, method: "Открытый конкурс", us: false, ...extra
});
const dirs: string[] = [];
function files(units: MarketUnit[], verdicts: unknown, panelPrices: unknown = prices) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "market-panel-share-")); dirs.push(dir);
  const unitsFilePath = path.join(dir, "units.json");
  const educationVerdictsFilePath = path.join(dir, "verdicts.json");
  const panelPricesFilePath = path.join(dir, "prices.json");
  fs.writeFileSync(unitsFilePath, JSON.stringify({ units }));
  fs.writeFileSync(educationVerdictsFilePath, JSON.stringify(verdicts));
  fs.writeFileSync(panelPricesFilePath, JSON.stringify(panelPrices));
  return { unitsFilePath, educationVerdictsFilePath, panelPricesFilePath, todayAlmaty: "2026-11-30", cfg };
}
afterEach(() => { vi.restoreAllMocks(); dirs.splice(0).forEach(d => fs.rmSync(d, { recursive: true, force: true })); });

describe("рынок: из комплектов и мультимедийных систем только стоимость панелей", () => {
  it("комплект с панелями идёт в рынок ценой панелей той же диагонали за то же полугодие", () => {
    const opts = files([unit(1, 1000)], [{ id: "1", verdict: "Да", source: "договор", panels: 2, diagonal: 75 }]);
    const oct = loadMarketView(opts).ip!.monthViews!["2026-10"];
    expect(oct.total.sum).toBe(120);
    expect(oct.total.qty).toBe(2);
    expect(oct.kinds.find(k => k.kind === "Учебные комплекты")).toMatchObject({ sum: 120, qty: 2, med: 60 });
    expect(oct.lost[0]).toMatchObject({ id: 1, sum: 120, qty: 2, price: 60 });
  });

  it("договор из нескольких позиций делится пропорционально, итог равен стоимости панелей", () => {
    const units = [unit(1, 300), unit(1, 700, { unitIndex: 1 })];
    const out = applyEducationVerdicts(units, [{ id: "1", verdict: "Да", source: "договор", panels: 10, diagonal: 86 }], prices).units;
    expect(out.map(u => [u.sum, u.qty, u.price])).toEqual([[270, 3, 90], [630, 7, 90]]);
    expect(units.map(u => u.sum)).toEqual([300, 700]);
  });

  it("стоимость панелей не больше суммы договора", () => {
    const out = applyEducationVerdicts([unit(1, 100)], [{ id: "1", verdict: "Да", source: "договор", panels: 50, diagonal: 75 }], prices).units;
    expect(out).toEqual([{ ...unit(1, 100), sum: 100, qty: 50, price: 2 }]);
  });

  it("мультимедийная система: диагональ не указана — берётся основная; нет цены диагонали — ближайшая", () => {
    const units = [unit(1, 1000, { code: MM, kind: "Мультимедийные системы" }), unit(2, 1000, { code: MM, kind: "Мультимедийные системы" }),
      unit(3, 1000, { code: "262030.100.000013", kind: "Мультимедийные системы" }), unit(4, 1000, { code: MM, kind: "Мультимедийные системы" })];
    const out = applyEducationVerdicts(units, [
      { id: "1", verdict: "Да", source: "объявление", panels: 1, diagonal: null },
      { id: "2", verdict: "Да", source: "объявление", panels: 1, diagonal: 70 },
      { id: "3", verdict: "Да", source: "объявление", panels: 1, diagonal: 98 },
      { id: "4", verdict: "Да", source: "объявление", panels: 1, diagonal: 55 }
    ], prices).units;
    expect(out.map(u => u.sum)).toEqual([60, 30, 90, 30]);
  });

  it("интерактивные доски в комплекте считаются по цене доски", () => {
    const out = applyEducationVerdicts([unit(1, 1000)], [{ id: "1", verdict: "Да", source: "договор", panels: 1, diagonal: 65, boards: 2 }], prices).units;
    expect(out[0]).toMatchObject({ sum: 70, qty: 3 });
    const boardsOnly = applyEducationVerdicts([unit(2, 1000)], [{ id: "2", verdict: "Да", source: "договор", boards: 1 }], prices).units;
    expect(boardsOnly[0]).toMatchObject({ sum: 20, qty: 1 });
  });

  it("месяц берёт цену своего полугодия; после последнего периода — цену последнего, до первого — первого", () => {
    const at = (month: string) => panelPriceFor(prices, month, 75);
    expect([at("2026-01"), at("2026-06"), at("2026-07"), at("2026-12"), at("2027-02"), at("2025-12")]).toEqual([100, 100, 60, 60, 60, 100]);
    const out = applyEducationVerdicts([unit(1, 1000, { month: "2026-03", date: "2026-03-02" })], [{ id: "1", verdict: "Да", source: "договор", panels: 1, diagonal: 75 }], prices).units;
    expect(out[0].sum).toBe(100);
  });

  it("мультимедийные системы без решения не входят в суммы и видны «На проверке», с «Нет» исключаются", () => {
    const units = [
      unit(1, 500, { code: MM, kind: "Мультимедийные системы" }),
      unit(2, 800, { code: "262030.100.000013", kind: "Мультимедийные системы" }),
      unit(3, 100, { code: "262030.100.000021", kind: "Интерактивные панели" })
    ];
    const opts = files(units, [{ id: "1", verdict: "Нет", source: "объявление" }]);
    const view = loadMarketView(opts);
    expect(view.educationPending).toEqual({ "2026-10": { contracts: 1, sum: 800, ids: [2] } });
    expect(view.ip!.monthViews!["2026-10"].total.sum).toBe(100);
    expect(view.ip!.monthViews!["2026-10"].kinds.map(k => k.kind)).toEqual(["Интерактивные панели"]);
  });

  it("мультимедийные системы больше не скрыты целиком: на рынок идут их панели", () => {
    expect(loadMarketConfig().hiddenKinds ?? []).not.toContain("Мультимедийные системы");
    const units = [unit(1, 900, { code: MM, kind: "Мультимедийные системы", supplier: "111111111111", us: true }), unit(2, 50, { code: "262030.100.000021", kind: "Интерактивные панели" })];
    const opts = files(units, [{ id: "1", verdict: "Да", source: "объявление", panels: 1, diagonal: 86 }]);
    const oct = loadMarketView({ ...opts, cfg: { ...cfg, hiddenKinds: [] } }).ip!.monthViews!["2026-10"];
    expect(oct.total.sum).toBe(140);
    expect(oct.us).toMatchObject({ sum: 90, rank: 1 });
  });

  it("лог: только количество договоров, без сумм и имён", () => {
    const opts = files([unit(1, 7654321), unit(2, 1234567), unit(3, 555)], [
      { id: "1", verdict: "Да", source: "договор", panels: 1, diagonal: 75 }, { id: "2", verdict: "Нет", source: "договор" }
    ]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    loadMarketView(opts);
    const lines = log.mock.calls.flat().map(String);
    expect(lines).toContain("[Рынок] Комплекты и мультимедийные системы: панели посчитаны в договорах: 1, без панели: 1, на проверке: 1");
    expect(lines.join(" ")).not.toMatch(/7654321|1234567|Поставщик|Заказчик/);
  });

  it.each([
    [{ id: "1", verdict: "Да", source: "договор" }],
    [{ id: "1", verdict: "Да", source: "договор", diagonal: 75 }],
    [{ id: "1", verdict: "Да", source: "договор", panels: 2 }],
    [{ id: "1", verdict: "Да", source: "договор", panels: 0, diagonal: 75 }],
    [{ id: "1", verdict: "Да", source: "договор", panels: 1.5, diagonal: 75 }],
    [{ id: "1", verdict: "Да", source: "договор", panels: 1, diagonal: "75" }],
    [{ id: "1", verdict: "Да", source: "договор", boards: 0 }],
    [{ id: "1", verdict: "Нет", source: "договор", panels: 1, diagonal: 75 }],
    [{ id: "1", verdict: "Нет", source: "договор", boards: 1 }],
    [{ id: "1", verdict: "Да", source: "договор", panels: 1, diagonal: 75, sum: 10 }]
  ].map(decisions => ({ decisions })))("не принимает неверное решение %#", ({ decisions }) => {
    const opts = files([unit(1, 10)], decisions);
    expect(() => loadEducationVerdicts(opts.educationVerdictsFilePath)).toThrow();
    expect(() => loadMarketView(opts)).toThrow();
  });

  it.each([
    null, {}, { ...prices, periods: [] },
    { ...prices, periods: [{ ...prices.periods[0], panel: {} }] },
    { ...prices, periods: [{ ...prices.periods[0], board: 0 }] },
    { ...prices, periods: [{ ...prices.periods[0], panel: { "75": -1 } }] },
    { ...prices, periods: [{ ...prices.periods[0], from: "2026-07" }] },
    { ...prices, periods: [prices.periods[1], prices.periods[0]] },
    { ...prices, periods: [prices.periods[0], { ...prices.periods[1], from: "2026-06" }] },
    { ...prices, extra: 1 }
  ].map(panelPrices => ({ panelPrices })))("не принимает неверную таблицу цен %#", ({ panelPrices }) => {
    const opts = files([], [], panelPrices);
    expect(() => loadPanelPrices(opts.panelPricesFilePath)).toThrow();
    expect(() => loadMarketView(opts)).toThrow();
  });

  it("падает без таблицы цен даже при пустом кэше", () => {
    const opts = files([], []);
    fs.unlinkSync(opts.panelPricesFilePath);
    expect(() => loadMarketView(opts)).toThrow(/цен панелей/);
  });

  it("реальные файлы: у каждого «Да» есть панели или доски, таблица цен покрывает 2026 год, ключ рынка прежний", () => {
    const rows = loadEducationVerdicts();
    expect(rows.length).toBeGreaterThanOrEqual(259);
    expect(rows.every(r => r.verdict === "Нет" || (r.panels ?? 0) + (r.boards ?? 0) > 0)).toBe(true);
    const allowed = new Set(["id", "verdict", "source", "panels", "diagonal", "boards"]);
    expect(rows.every(r => Object.keys(r).every(k => allowed.has(k)))).toBe(true);
    const table = loadPanelPrices();
    expect(table.periods[0].from).toBe("2026-01");
    expect(table.periods.at(-1)!.to).toBe("2026-12");
    expect(marketConfigKey(loadMarketConfig())).toBe("8828053341ebd421");
  });
});
