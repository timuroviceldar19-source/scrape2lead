import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { BitrixApiError } from "../../src/bitrix/client.js";
import { buildCodeXmlId, buildStoreXmlId, extractWebhookUserId, parseStockSyncConfig } from "../../src/bitrix/stockSync/config.js";
import { extractStockSnapshotFromWorkbook } from "../../src/bitrix/stockSync/extract.js";
import { buildStockSyncPlan } from "../../src/bitrix/stockSync/reconcile.js";
import { applyStockSyncPlan } from "../../src/bitrix/stockSync/apply.js";
import type { ExtractedStockRow, ExtractedStockSnapshot, StockSyncConfig } from "../../src/bitrix/stockSync/types.js";
import { DigitalTwinCatalogGateway } from "./stockSyncDigitalTwin.js";

// Все данные выдуманные — реальные названия компаний, складов и товаров в тесты не попадают.

const TEST_CONFIG: StockSyncConfig = parseStockSyncConfig({
  catalogId: 25,
  currency: "KZT",
  defaultSectionName: "Склад 1С (автосинк)",
  allowedWarehouses: ["Склад доступных товаров", "Основной склад", "Витрина"],
  excludedAccounts: ["1311"],
  syncPurchasingPrice: false,
  maxDropRatio: 0.5,
  responsibleUserId: 1,
  documentChunkSize: 200
});

function makeSnapshot(
  rows: ExtractedStockRow[],
  overrides: Partial<ExtractedStockSnapshot> = {}
): ExtractedStockSnapshot {
  return {
    sourceFileId: overrides.sourceFileId ?? "file-100",
    dataDate: overrides.dataDate ?? "2026-12-08",
    companiesCount: overrides.companiesCount ?? new Set(rows.map((r) => r.company)).size,
    rawRowCount: overrides.rawRowCount ?? rows.length,
    filteredRows: rows,
    skippedByWarehouse: overrides.skippedByWarehouse ?? 0,
    skippedByAccount: overrides.skippedByAccount ?? 0,
    sheetWarnings: overrides.sheetWarnings ?? []
  };
}

function makeSyntheticStockWorkbook(options: { headerGap?: boolean } = {}): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  const main = wb.addWorksheet("Ежед.");
  main.getCell("A1").value = "Дата";

  const ws = wb.addWorksheet("Ведомость Альфа");
  ws.getCell("A1").value = 'ТОО "Альфа Тест"';
  ws.getCell("A2").value = "Материальная ведомость за 01.12.2026 - 07.12.2026 по счетам: 1310; 1330; 1311";

  const groupRow = options.headerGap ? 3 : 7;
  if (options.headerGap) {
    ws.getCell(`A${groupRow}`).value = "Склад";
    ws.getCell(`G${groupRow}`).value = "Начальный остаток";
    ws.getCell(`K${groupRow}`).value = "Конечный остаток";
  } else {
    ["A", "B", "C", "D", "E", "F"].forEach((c) => (ws.getCell(`${c}${groupRow}`).value = "Склад"));
    ["G", "H", "I", "J"].forEach((c) => (ws.getCell(`${c}${groupRow}`).value = "Начальный остаток"));
    ["K", "L", "M"].forEach((c) => (ws.getCell(`${c}${groupRow}`).value = "Конечный остаток"));
  }
  const sub: Array<[string, string]> = [
    ["A", "№ п/п"], ["B", "Номенклатура"], ["C", "Номенклатура"], ["D", "Счет учета"], ["E", "Код"], ["F", "Ед.изм."],
    ["G", "Учетная цена"], ["H", "Учетная цена"], ["I", "Количество"], ["J", "Сумма"],
    ["K", "Учетная цена"], ["L", "Количество"], ["M", "Сумма"]
  ];
  for (const [col, label] of sub) ws.getCell(`${col}8`).value = label;

  let r = 9;
  const addWh = (name: string) => {
    ws.getCell(`A${r}`).value = name;
    r++;
  };
  const addItem = (n: number, name: string, acct: string, code: string, unit: string, unitCost: number, qty: number) => {
    ws.getCell(`A${r}`).value = n;
    ws.getCell(`B${r}`).value = name;
    ws.getCell(`D${r}`).value = acct;
    ws.getCell(`E${r}`).value = code;
    ws.getCell(`F${r}`).value = unit;
    ws.getCell(`K${r}`).value = unitCost;
    ws.getCell(`L${r}`).value = qty;
    ws.getCell(`M${r}`).value = unitCost * qty;
    r++;
  };

  addWh("Склад доступных товаров");
  addItem(1, "Панель Тест 65", "1330", "00000000001", "шт", 500_000, 4);
  addItem(2, "Кабель HDMI Тест", "1310", "00000000002", "шт", 2_000, 15);
  addItem(3, "Списанный Шнур", "1311", "00000000003", "шт", 1_000, 3);
  addWh("Склад Брак");
  addItem(4, "Сломанный Монитор", "1330", "00000000004", "шт", 90_000, 2);
  addWh("Офис");
  addItem(5, "Молоко Офисное", "1310", "00000000005", "шт", 500, 12);
  ws.getCell(`A${r}`).value = "Итого";

  return wb;
}

describe("stockSync: конфиг и извлечение из Excel", () => {
  it("извлекает userId из URL вебхука и валидирует конфиг", () => {
    expect(extractWebhookUserId("https://example.bitrix24.kz/rest/2301/token/")).toBe(2301);
    expect(extractWebhookUserId("https://example.bitrix24.kz/invalid/")).toBeNull();
    expect(TEST_CONFIG.syncPurchasingPrice).toBe(false);
  });

  it("извлекает Код, Счет, Учетную цену и фильтрует непродажные склады и счёт 1311 (формат 08.12)", () => {
    const snap = extractStockSnapshotFromWorkbook(
      makeSyntheticStockWorkbook({ headerGap: true }),
      TEST_CONFIG,
      { sourceFileId: "f-1", dataDate: "2026-12-08" }
    );
    expect(snap.companiesCount).toBe(1);
    expect(snap.rawRowCount).toBe(5);
    expect(snap.skippedByWarehouse).toBe(2);
    expect(snap.skippedByAccount).toBe(1);
    expect(snap.filteredRows).toEqual([
      {
        company: "Альфа Тест",
        warehouse: "Склад доступных товаров",
        name: "Панель Тест 65",
        code1c: "00000000001",
        account: "1330",
        unit: "шт",
        unitCost: 500_000,
        endQty: 4,
        endSum: 2_000_000
      },
      {
        company: "Альфа Тест",
        warehouse: "Склад доступных товаров",
        name: "Кабель HDMI Тест",
        code1c: "00000000002",
        account: "1310",
        unit: "шт",
        unitCost: 2_000,
        endQty: 15,
        endSum: 30_000
      }
    ]);
  });
});

describe("Software Factory Holdout Scenarios (S1–S10) на Digital Twin Bitrix24", () => {
  it("S1: первичная синхронизация переиспользует существующие товары без дублей и проводит документ S", async () => {
    const twin = new DigitalTwinCatalogGateway({
      products: [
        {
          id: 501,
          iblockId: 25,
          name: "Панель Тест 65",
          active: true,
          xmlId: "legacy-1c-uuid-0001",
          measure: 9,
          price: null,
          purchasingPrice: null,
          sectionId: 157
        }
      ]
    });

    const snap = makeSnapshot([
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Панель Тест 65", code1c: "00000000001", account: "1330", unit: "шт", unitCost: 500_000, endQty: 4, endSum: 2_000_000 },
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Новый Ноутбук 15", code1c: "00000000002", account: "1330", unit: "шт", unitCost: 250_000, endQty: 7, endSum: 1_750_000 }
    ]);

    const state = await twin.readState(25);
    const plan = buildStockSyncPlan(snap, state, TEST_CONFIG);
    expect(plan.blocked).toBe(false);
    expect(plan.storesToCreate).toHaveLength(1);
    expect(plan.productsToCreate).toHaveLength(1);
    expect(plan.stats.matchedProductsCount).toBe(1);
    expect(plan.receiptLines).toHaveLength(2);
    expect(plan.writeOffLines).toHaveLength(0);

    const res = await applyStockSyncPlan(plan, twin, TEST_CONFIG, { dryRun: false });
    expect(res.executed).toBe(true);
    expect(res.createdStoreIds).toHaveLength(1);
    expect(res.createdProductIds).toHaveLength(1);
    expect(res.receiptDocIds).toHaveLength(1);
    expect(res.writeOffDocIds).toHaveLength(0);

    const storeId = res.createdStoreIds[0];
    const newProductId = res.createdProductIds[0];
    expect(twin.getStock(501, storeId)).toBe(4);
    expect(twin.getStock(newProductId, storeId)).toBe(7);
    expect(twin.documents[0].status).toBe("Y");
    // Не трогаем дефолтный склад ID=1
    expect(twin.getStock(501, 1)).toBe(0);
  });

  it("S2: повторный запуск на том же Excel идемпотентен — 0 новых товаров и 0 документов", async () => {
    const twin = new DigitalTwinCatalogGateway();
    const snap = makeSnapshot([
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Панель Тест 65", code1c: "00000000001", account: "1330", unit: "шт", unitCost: 500_000, endQty: 4, endSum: 2_000_000 }
    ]);

    const plan1 = buildStockSyncPlan(snap, await twin.readState(25), TEST_CONFIG);
    await applyStockSyncPlan(plan1, twin, TEST_CONFIG, { dryRun: false });
    expect(twin.documents).toHaveLength(1);

    const plan2 = buildStockSyncPlan(snap, await twin.readState(25), TEST_CONFIG);
    expect(plan2.storesToCreate).toHaveLength(0);
    expect(plan2.productsToCreate).toHaveLength(0);
    expect(plan2.receiptLines).toHaveLength(0);
    expect(plan2.writeOffLines).toHaveLength(0);

    const res2 = await applyStockSyncPlan(plan2, twin, TEST_CONFIG, { dryRun: false });
    expect(res2.receiptDocIds).toHaveLength(0);
    expect(res2.writeOffDocIds).toHaveLength(0);
    expect(twin.documents).toHaveLength(1);
  });

  it("S3: дневное движение создаёт дельта-документы S (прирост) и D (убыль), неизменённые не трогает", async () => {
    const twin = new DigitalTwinCatalogGateway();
    const day1 = makeSnapshot([
      { company: "Альфа", warehouse: "Основной склад", name: "Товар А", code1c: "00001", account: "1330", unit: "шт", unitCost: 10_000, endQty: 10, endSum: 100_000 },
      { company: "Альфа", warehouse: "Основной склад", name: "Товар Б", code1c: "00002", account: "1330", unit: "шт", unitCost: 20_000, endQty: 5, endSum: 100_000 },
      { company: "Альфа", warehouse: "Основной склад", name: "Товар В", code1c: "00003", account: "1330", unit: "шт", unitCost: 30_000, endQty: 3, endSum: 90_000 }
    ], { sourceFileId: "day-1", dataDate: "2026-12-08" });

    const r1 = await applyStockSyncPlan(buildStockSyncPlan(day1, await twin.readState(25), TEST_CONFIG), twin, TEST_CONFIG, { dryRun: false });
    const storeId = r1.createdStoreIds[0];

    const day2 = makeSnapshot([
      { company: "Альфа", warehouse: "Основной склад", name: "Товар А", code1c: "00001", account: "1330", unit: "шт", unitCost: 10_000, endQty: 14, endSum: 140_000 }, // +4
      { company: "Альфа", warehouse: "Основной склад", name: "Товар Б", code1c: "00002", account: "1330", unit: "шт", unitCost: 20_000, endQty: 2, endSum: 40_000 },   // -3
      { company: "Альфа", warehouse: "Основной склад", name: "Товар В", code1c: "00003", account: "1330", unit: "шт", unitCost: 30_000, endQty: 3, endSum: 90_000 }    // 0
    ], { sourceFileId: "day-2", dataDate: "2026-12-09" });

    const plan2 = buildStockSyncPlan(day2, await twin.readState(25), TEST_CONFIG);
    expect(plan2.receiptLines).toHaveLength(1);
    expect(plan2.receiptLines[0].amount).toBe(4);
    expect(plan2.writeOffLines).toHaveLength(1);
    expect(plan2.writeOffLines[0].amount).toBe(3);
    expect(plan2.stats.unchangedPairsCount).toBe(1);

    await applyStockSyncPlan(plan2, twin, TEST_CONFIG, { dryRun: false });
    const pA = twin.products.find((p) => p.name === "Товар А")!.id;
    const pB = twin.products.find((p) => p.name === "Товар Б")!.id;
    const pC = twin.products.find((p) => p.name === "Товар В")!.id;
    expect(twin.getStock(pA, storeId)).toBe(14);
    expect(twin.getStock(pB, storeId)).toBe(2);
    expect(twin.getStock(pC, storeId)).toBe(3);
  });

  it("S4: позиция продана в ноль или пропала из Excel — списывается документом D без удаления карточки", async () => {
    const twin = new DigitalTwinCatalogGateway();
    const day1 = makeSnapshot([
      { company: "Альфа", warehouse: "Витрина", name: "Панель 75", code1c: "00010", account: "1330", unit: "шт", unitCost: 800_000, endQty: 2, endSum: 1_600_000 },
      { company: "Альфа", warehouse: "Витрина", name: "Панель 65", code1c: "00011", account: "1330", unit: "шт", unitCost: 600_000, endQty: 3, endSum: 1_800_000 }
    ], { sourceFileId: "d1", dataDate: "2026-12-08" });

    const r1 = await applyStockSyncPlan(buildStockSyncPlan(day1, await twin.readState(25), TEST_CONFIG), twin, TEST_CONFIG, { dryRun: false });
    const storeId = r1.createdStoreIds[0];

    // Панель 75 пропала из ведомости, Панель 65 осталась (падение 50% <= maxDropRatio 0.5 -> проходит)
    const day2 = makeSnapshot([
      { company: "Альфа", warehouse: "Витрина", name: "Панель 65", code1c: "00011", account: "1330", unit: "шт", unitCost: 600_000, endQty: 3, endSum: 1_800_000 }
    ], { sourceFileId: "d2", dataDate: "2026-12-09" });

    const plan2 = buildStockSyncPlan(day2, await twin.readState(25), TEST_CONFIG);
    expect(plan2.blocked).toBe(false);
    expect(plan2.writeOffLines).toHaveLength(1);
    expect(plan2.writeOffLines[0].amount).toBe(2);

    await applyStockSyncPlan(plan2, twin, TEST_CONFIG, { dryRun: false });
    const p75 = twin.products.find((p) => p.name === "Панель 75");
    expect(p75).toBeDefined();
    expect(twin.getStock(p75!.id, storeId)).toBe(0);
  });

  it("S5: активный резерв менеджера (reserved=5, excelQty=3) — не падает, не списывает ниже резерва, пишет warning", async () => {
    const storeXml = buildStoreXmlId("Альфа", "Склад доступных товаров");
    const prodXml = buildCodeXmlId("Альфа", "00020");
    const twin = new DigitalTwinCatalogGateway({
      stores: [{ id: 10, title: "Альфа — Склад доступных товаров", active: true, xmlId: storeXml }],
      products: [
        { id: 700, iblockId: 25, name: "Моноблок Тест", active: true, xmlId: prodXml, measure: 9, price: null, purchasingPrice: null, sectionId: null },
        { id: 701, iblockId: 25, name: "Клавиатура Тест", active: true, xmlId: buildCodeXmlId("Альфа", "00021"), measure: 9, price: null, purchasingPrice: null, sectionId: null }
      ],
      storeProducts: [
        { id: 1, productId: 700, storeId: 10, amount: 8, quantityReserved: 5 },
        { id: 2, productId: 701, storeId: 10, amount: 10, quantityReserved: 0 }
      ]
    });

    const snap = makeSnapshot([
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Моноблок Тест", code1c: "00020", account: "1330", unit: "шт", unitCost: 300_000, endQty: 3, endSum: 900_000 },
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Клавиатура Тест", code1c: "00021", account: "1310", unit: "шт", unitCost: 5_000, endQty: 6, endSum: 30_000 }
    ]);

    const plan = buildStockSyncPlan(snap, await twin.readState(25), TEST_CONFIG);
    expect(plan.blocked).toBe(false);
    expect(plan.warnings.some((w) => w.code === "reserved_exceeds_target")).toBe(true);
    // Для Моноблока списываем максимум до резерва: 8 - 5 = 3 (не 5!), для Клавиатуры: 10 - 6 = 4
    const monoLine = plan.writeOffLines.find((l) => l.productId === 700);
    const kbdLine = plan.writeOffLines.find((l) => l.productId === 701);
    expect(monoLine?.amount).toBe(3);
    expect(kbdLine?.amount).toBe(4);

    await applyStockSyncPlan(plan, twin, TEST_CONFIG, { dryRun: false });
    expect(twin.getStock(700, 10)).toBe(5);
    expect(twin.getStock(701, 10)).toBe(6);
  });

  it("S6: битый/пустой Excel (0 строк) — Fail-Closed, 0 документов списания, старые остатки не обнуляются", async () => {
    const storeXml = buildStoreXmlId("Альфа", "Основной склад");
    const twin = new DigitalTwinCatalogGateway({
      stores: [{ id: 10, title: "Альфа — Основной склад", active: true, xmlId: storeXml }],
      products: [{ id: 800, iblockId: 25, name: "Панель 86", active: true, xmlId: buildCodeXmlId("Альфа", "00030"), measure: 9, price: null, purchasingPrice: null, sectionId: null }],
      storeProducts: [{ id: 1, productId: 800, storeId: 10, amount: 12, quantityReserved: 0 }]
    });

    const emptySnap = makeSnapshot([], { companiesCount: 0, rawRowCount: 0 });
    const plan = buildStockSyncPlan(emptySnap, await twin.readState(25), TEST_CONFIG);
    expect(plan.blocked).toBe(true);
    expect(plan.blockReason).toBe("empty_source");
    expect(plan.writeOffLines).toHaveLength(0);

    const res = await applyStockSyncPlan(plan, twin, TEST_CONFIG, { dryRun: false });
    expect(res.executed).toBe(false);
    expect(twin.getStock(800, 10)).toBe(12);
    expect(twin.documents).toHaveLength(0);
  });

  it("S7: резкое падение склада (>50% позиций исчезло) — срабатывает large_drop_guard до ручного --allow-large-drop", async () => {
    const storeXml = buildStoreXmlId("Альфа", "Склад доступных товаров");
    const products = Array.from({ length: 10 }, (_, i) => ({
      id: 900 + i,
      iblockId: 25,
      name: `Товар ${i + 1}`,
      active: true,
      xmlId: buildCodeXmlId("Альфа", String(100 + i)),
      measure: 9,
      price: null,
      purchasingPrice: null,
      sectionId: null
    }));
    const storeProducts = products.map((p, i) => ({ id: i + 1, productId: p.id, storeId: 10, amount: 5, quantityReserved: 0 }));
    const twin = new DigitalTwinCatalogGateway({
      stores: [{ id: 10, title: "Альфа — Склад доступных товаров", active: true, xmlId: storeXml }],
      products,
      storeProducts
    });

    // В Excel осталось только 2 из 10 позиций (падение 80% > 50%)
    const droppedSnap = makeSnapshot([
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Товар 1", code1c: "100", account: "1330", unit: "шт", unitCost: 10_000, endQty: 5, endSum: 50_000 },
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Товар 2", code1c: "101", account: "1330", unit: "шт", unitCost: 10_000, endQty: 5, endSum: 50_000 }
    ]);

    const blockedPlan = buildStockSyncPlan(droppedSnap, await twin.readState(25), TEST_CONFIG);
    expect(blockedPlan.blocked).toBe(true);
    expect(blockedPlan.blockReason).toBe("large_drop_guard");

    const allowedPlan = buildStockSyncPlan(droppedSnap, await twin.readState(25), TEST_CONFIG, { allowLargeDrop: true });
    expect(allowedPlan.blocked).toBe(false);
    expect(allowedPlan.writeOffLines).toHaveLength(8);
  });

  it("S8: переименование товара в 1С при том же 1С-коде — находится по xmlId без дубля и обновляет имя", async () => {
    const storeXml = buildStoreXmlId("Альфа", "Основной склад");
    const prodXml = buildCodeXmlId("Альфа", "00000009999");
    const twin = new DigitalTwinCatalogGateway({
      stores: [{ id: 10, title: "Альфа — Основной склад", active: true, xmlId: storeXml }],
      products: [{ id: 950, iblockId: 25, name: "Старое Название ПК", active: true, xmlId: prodXml, measure: 9, price: null, purchasingPrice: null, sectionId: null }],
      storeProducts: [{ id: 1, productId: 950, storeId: 10, amount: 3, quantityReserved: 0 }]
    });

    const renamedSnap = makeSnapshot([
      { company: "Альфа", warehouse: "Основной склад", name: "Новое Название ПК Pro", code1c: "00000009999", account: "1330", unit: "шт", unitCost: 400_000, endQty: 3, endSum: 1_200_000 }
    ]);

    const plan = buildStockSyncPlan(renamedSnap, await twin.readState(25), TEST_CONFIG);
    expect(plan.productsToCreate).toHaveLength(0);
    expect(plan.productsToRename).toEqual([{ skuKey: "b24:950", productId: 950, newName: "Новое Название ПК Pro" }]);

    await applyStockSyncPlan(plan, twin, TEST_CONFIG, { dryRun: false });
    expect(twin.products).toHaveLength(1);
    expect(twin.products[0].name).toBe("Новое Название ПК Pro");
  });

  it("S9: Cost-Leak Guard — ручная продажная цена не затирается, себестоимость не попадает в PRICE", async () => {
    const twin = new DigitalTwinCatalogGateway({
      products: [
        {
          id: 960,
          iblockId: 25,
          name: "Ноутбук Премиум",
          active: true,
          xmlId: "legacy-uuid-960",
          measure: 9,
          price: 950_000,
          purchasingPrice: null,
          sectionId: null
        }
      ]
    });

    const snap = makeSnapshot([
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Ноутбук Премиум", code1c: "00051", account: "1330", unit: "шт", unitCost: 610_000, endQty: 2, endSum: 1_220_000 },
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Мышь Новая", code1c: "00052", account: "1310", unit: "шт", unitCost: 4_500, endQty: 10, endSum: 45_000 }
    ]);

    const plan = buildStockSyncPlan(snap, await twin.readState(25), TEST_CONFIG);
    await applyStockSyncPlan(plan, twin, TEST_CONFIG, { dryRun: false });

    const existing = twin.products.find((p) => p.id === 960)!;
    const created = twin.products.find((p) => p.name === "Мышь Новая")!;
    expect(existing.price).toBe(950_000);
    expect(created.price).toBeNull();
    expect(created.purchasingPrice).toBeNull();
  });

  it("S10: сбой в середине проведения документа — повторный прогон допроводит черновик без задвоения остатков", async () => {
    const twin = new DigitalTwinCatalogGateway();
    twin.injectFault({
      method: "conductDocument",
      failOnCall: 1,
      error: new BitrixApiError("transient 503", "SERVER_ERROR", 503)
    });

    const snap = makeSnapshot([
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Панель 75", code1c: "00070", account: "1330", unit: "шт", unitCost: 700_000, endQty: 5, endSum: 3_500_000 }
    ], { sourceFileId: "file-crash", dataDate: "2026-12-09" });

    // Попытка 1: документ S создан и наполнен, но упал на conductDocument -> остаток ещё 0
    const plan1 = buildStockSyncPlan(snap, await twin.readState(25), TEST_CONFIG);
    await expect(applyStockSyncPlan(plan1, twin, TEST_CONFIG, { dryRun: false })).rejects.toThrow(/transient 503/);
    const storeId = twin.stores.find((s) => s.xmlId === buildStoreXmlId("Альфа", "Склад доступных товаров"))!.id;
    const prodId = twin.products.find((p) => p.name === "Панель 75")!.id;
    expect(twin.getStock(prodId, storeId)).toBe(0);
    expect(twin.documents).toHaveLength(1);
    expect(twin.documents[0].status).toBe("N");

    // Попытка 2: находит непроведённый черновик с тем же тегом идемпотентности и допроводит его без дубля!
    const plan2 = buildStockSyncPlan(snap, await twin.readState(25), TEST_CONFIG);
    const res2 = await applyStockSyncPlan(plan2, twin, TEST_CONFIG, { dryRun: false });
    expect(res2.receiptDocIds).toHaveLength(1);
    expect(twin.documents).toHaveLength(1);
    expect(twin.documents[0].status).toBe("Y");
    expect(twin.getStock(prodId, storeId)).toBe(5);
  });

  it("дополнительные инварианты: кросс-компанейский товар (1 карточка на 2 склада), дубли в каталоге пропускаются, dry-run ничего не пишет", async () => {
    const twin = new DigitalTwinCatalogGateway({
      products: [
        { id: 101, iblockId: 25, name: "Дубль Товар", active: true, xmlId: "old-1", measure: 9, price: null, purchasingPrice: null, sectionId: null },
        { id: 102, iblockId: 25, name: "Дубль Товар", active: true, xmlId: "old-2", measure: 9, price: null, purchasingPrice: null, sectionId: null }
      ]
    });

    const snap = makeSnapshot([
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Общая Панель 75", code1c: "A001", account: "1330", unit: "шт", unitCost: 500_000, endQty: 3, endSum: 1_500_000 },
      { company: "Бета", warehouse: "Склад доступных товаров", name: "Общая Панель 75", code1c: "B001", account: "1330", unit: "шт", unitCost: 510_000, endQty: 2, endSum: 1_020_000 },
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Дубль Товар", code1c: "A002", account: "1330", unit: "шт", unitCost: 10_000, endQty: 5, endSum: 50_000 }
    ]);

    const plan = buildStockSyncPlan(snap, await twin.readState(25), TEST_CONFIG);
    expect(plan.storesToCreate).toHaveLength(2);
    expect(plan.productsToCreate).toHaveLength(1);
    expect(plan.stats.ambiguousMatchesCount).toBe(1);
    expect(plan.warnings.some((w) => w.code === "ambiguous_catalog_match")).toBe(true);

    // dry-run ничего не меняет в Digital Twin
    const dryRes = await applyStockSyncPlan(plan, twin, TEST_CONFIG, { dryRun: true });
    expect(dryRes.executed).toBe(false);
    expect(twin.stores).toHaveLength(1);
    expect(twin.products).toHaveLength(2);
    expect(twin.documents).toHaveLength(0);

    // execute создаёт 2 склада и 1 карточку товара с остатками на обоих складах
    const execRes = await applyStockSyncPlan(plan, twin, TEST_CONFIG, { dryRun: false });
    expect(execRes.executed).toBe(true);
    expect(execRes.createdStoreIds).toHaveLength(2);
    expect(execRes.createdProductIds).toHaveLength(1);
    const sharedProdId = execRes.createdProductIds[0];
    const storeAlpha = twin.stores.find((s) => s.xmlId === buildStoreXmlId("Альфа", "Склад доступных товаров"))!.id;
    const storeBeta = twin.stores.find((s) => s.xmlId === buildStoreXmlId("Бета", "Склад доступных товаров"))!.id;
    expect(twin.getStock(sharedProdId, storeAlpha)).toBe(3);
    expect(twin.getStock(sharedProdId, storeBeta)).toBe(2);
  });

  it("выключенный складской учёт в Bitrix24 блокирует боевое выполнение с понятной ошибкой", async () => {
    const twin = new DigitalTwinCatalogGateway({ inventoryModeEnabled: false });
    const snap = makeSnapshot([
      { company: "Альфа", warehouse: "Склад доступных товаров", name: "Панель 65", code1c: "001", account: "1330", unit: "шт", unitCost: 400_000, endQty: 2, endSum: 800_000 }
    ]);
    const plan = buildStockSyncPlan(snap, await twin.readState(25), TEST_CONFIG);
    await expect(applyStockSyncPlan(plan, twin, TEST_CONFIG, { dryRun: false })).rejects.toThrow(/Складской учёт в Bitrix24 выключен/);
  });

  it("S11: старый 1С-товар с типом SKU-родитель (type=3) оприходуется по ID вариации (stockElementId, type=4)", async () => {
    const twin = new DigitalTwinCatalogGateway({
      products: [
        {
          id: 5255,
          iblockId: 25,
          name: "Камера 4K Тест",
          active: true,
          xmlId: "legacy-1c-uuid-5255",
          measure: 9,
          price: null,
          purchasingPrice: null,
          sectionId: 141,
          productType: 3,
          stockElementId: 11705
        }
      ]
    });

    const snap = makeSnapshot([
      { company: "Альфа", warehouse: "Витрина", name: "Камера 4K Тест", code1c: "00001958", account: "1310", unit: "шт", unitCost: 41_964, endQty: 3, endSum: 125_892 }
    ]);

    const plan = buildStockSyncPlan(snap, await twin.readState(25), TEST_CONFIG);
    expect(plan.productsToCreate).toHaveLength(0);
    expect(plan.receiptLines[0].productId).toBe(11705);

    const res = await applyStockSyncPlan(plan, twin, TEST_CONFIG, { dryRun: false });
    expect(res.executed).toBe(true);
    const storeId = res.createdStoreIds[0];
    expect(twin.getStock(11705, storeId)).toBe(3);
    expect(twin.documents[0].status).toBe("Y");

    // Повторный запуск на тех же данных — 0 дельт (идемпотентность по offerId 11705!)
    const plan2 = buildStockSyncPlan(snap, await twin.readState(25), TEST_CONFIG);
    expect(plan2.receiptLines).toHaveLength(0);
    expect(plan2.writeOffLines).toHaveLength(0);
  });

  it("две строки в Excel с разными 1С-кодами и одинаковым именем на одном складе суммируются и идемпотентны после создания", async () => {
    const twin = new DigitalTwinCatalogGateway();
    const snap = makeSnapshot([
      { company: "Альфа", warehouse: "Основной склад", name: "Блок Питания 750W", code1c: "0000101", account: "1310", unit: "шт", unitCost: 30_000, endQty: 4, endSum: 120_000 },
      { company: "Альфа", warehouse: "Основной склад", name: "Блок Питания 750W", code1c: "0000102", account: "1310", unit: "шт", unitCost: 30_000, endQty: 4, endSum: 120_000 }
    ]);

    const r1 = await applyStockSyncPlan(buildStockSyncPlan(snap, await twin.readState(25), TEST_CONFIG), twin, TEST_CONFIG, { dryRun: false });
    const storeId = r1.createdStoreIds[0];
    const prodId = r1.createdProductIds[0];
    expect(twin.getStock(prodId, storeId)).toBe(8);

    // Повторный прогон: обе строки резолвятся в b24:<prodId>, суммируются обратно в 8 -> 0 дельт!
    const plan2 = buildStockSyncPlan(snap, await twin.readState(25), TEST_CONFIG);
    expect(plan2.receiptLines).toHaveLength(0);
    expect(plan2.writeOffLines).toHaveLength(0);
  });
});
