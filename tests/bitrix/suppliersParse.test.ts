import { describe, expect, it } from "vitest";
import * as XLSX from "@e965/xlsx";
import { detectSupplierIdentity, parseSupplierWorkbook } from "../../src/bitrix/suppliers/parseWorkbook.js";
import { selectLatestSupplierFiles } from "../../src/bitrix/suppliers/load.js";

function makeWorkbook(sheets: Record<string, unknown[][]>): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

describe("detectSupplierIdentity", () => {
  it("распознаёт всех 12 поставщиков по имени файла", () => {
    expect(detectSupplierIdentity("Al-Style_price (67).xlsx")).toEqual({ key: "al-style", name: "Al-Style" });
    expect(detectSupplierIdentity("Azerti (65).xls")).toEqual({ key: "azerti", name: "Azerti" });
    expect(detectSupplierIdentity("Marvel_Stock_08_12_2026.xlsx")).toEqual({ key: "marvel", name: "Marvel" });
    expect(detectSupplierIdentity("Comportal (68).xls")).toEqual({ key: "comportal", name: "Comportal" });
    expect(detectSupplierIdentity("vs trade (42).xlsx")).toEqual({ key: "vs-trade", name: "VS Trade" });
    expect(detectSupplierIdentity("SDC (47).xlsx")).toEqual({ key: "sdc", name: "SDC" });
    expect(detectSupplierIdentity("07 12 abris distribution kazakhstan_pricelist.xlsx")).toEqual({ key: "abris", name: "Abris" });
    expect(detectSupplierIdentity("ПрайсЛист FDcom за 07.12.2026 .xlsx")).toEqual({ key: "fdcom", name: "FDcom" });
    expect(detectSupplierIdentity("Прайс ВИНТ 07_12_2026.xlsx")).toEqual({ key: "vint", name: "ВИНТ" });
    expect(detectSupplierIdentity("AST (56).xls")).toEqual({ key: "ast", name: "AST" });
    expect(detectSupplierIdentity("STN_partner_price_08.12.2026.xls")).toEqual({ key: "stn", name: "STN" });
    expect(detectSupplierIdentity("Pulser (66).xls")).toEqual({ key: "pulser", name: "Pulser" });
    // Опечатки в именах файлов склеиваются к тем же поставщикам.
    expect(detectSupplierIdentity("AZETRI.xls").key).toBe("azerti");
    expect(detectSupplierIdentity("VS Trede 22.09.2026.xlsx").key).toBe("vs-trade");
    expect(detectSupplierIdentity("FD COM.xlsx").key).toBe("fdcom");
    expect(detectSupplierIdentity("Wint.xlsx").key).toBe("vint");
  });

  it("отбирает только актуальные прайсы (не старше 14 дней) и отбрасывает счета-фактуры", () => {
    const picked = selectLatestSupplierFiles([
      { ID: 1, NAME: "Azerti (65).xls", TYPE: "file", UPDATE_TIME: "2026-12-08T09:00:00Z" },
      { ID: 2, NAME: "AZERTY.xls", TYPE: "file", UPDATE_TIME: "2026-06-29T09:00:00Z" },
      { ID: 3, NAME: "Price_Elco_06.11.2026.xlsx", TYPE: "file", UPDATE_TIME: "2026-11-06T09:00:00Z" },
      { ID: 4, NAME: "Электронный счет-фактура 001.xlsx", TYPE: "file", UPDATE_TIME: "2026-12-08T09:05:00Z" }
    ]);
    expect(picked.map((x) => x.supplierKey)).toEqual(["azerti"]);
  });
});

describe("parseSupplierWorkbook: форматы всех прайсов поставщиков", () => {
  it("разбирает формат Al-Style / Azerti с секциями-категориями и пропускает лист Уценка", () => {
    const buf = makeWorkbook({
      Уценка: [
        ["Код", "Артикул", "Наименование", "Цена дил.", "Остаток"],
        ["1", "BAD-1", "Ноутбук Уценённый 15.6", 90000, 3]
      ],
      Каталог: [
        ["Код", "Артикул", "Наименование", "Полное наименование", "Цена дил.", "Цена роз.", "Статус", "Остаток"],
        ["Ноутбуки", "", "", "", "", "", "", ""],
        ["101", "NB-001", "Model A15", "Model A15 15.6 i5/16GB/512GB", 265000, 299000, "В наличии", 14],
        ["102", "NB-002", "Model Zero", "Model Zero 15.6 i5/8/256", 210000, 240000, "Нет", 0],
        ["104", "NB-REQ", "Model ByRequest", "Ноутбук проектный по запросу", 1, 1, "В наличии", 5],
        ["103", "BAG-1", "Сумка для ноутбука 15.6", "Сумка для ноутбука 15.6 черная", 6500, 9000, "В наличии", 20]
      ]
    });

    const result = parseSupplierWorkbook(buf, { fileName: "Al-Style_price (67).xlsx", usdKztRate: 500 });
    expect(result.offers).toHaveLength(1);
    expect(result.offers[0]).toMatchObject({
      supplier: "Al-Style",
      supplierKey: "al-style",
      category: "laptop",
      sku: "NB-001",
      priceKzt: 265000,
      stockQty: 14,
      stockLabel: "14"
    });
  });

  it("разбирает формат Marvel: переводит USD в тенге, берёт первую колонку «Свободно», отбрасывает «из ремонта», «мятая» и «Call»", () => {
    const buf = makeWorkbook({
      Stock: [
        ["Категория 1", "Категория 2", "Вендор", "Артикул", "Наименование", "Упаковка", "Цена", "Валюта", "Склад", "Свободно", "Ближний транзит", "Свободно"],
        ["Компьютеры", "Моноблоки", "DemoBrand", "AIO-10", "Моноблок 24 i5/16/512", "OK", 700, "USD", 5, 5, "", ""],
        ["Компьютеры", "Моноблоки", "DemoBrand", "AIO-11", "Моноблок 24 i5/16/512", "из ремонта", 400, "USD", 2, 2, "", ""],
        ["Компьютеры", "Моноблоки", "DemoBrand", "AIO-12", "Моноблок 24 i5/16/512", "мятая", 650, "USD", 3, 3, "", ""],
        ["Компьютеры", "Ноутбуки", "DemoBrand", "NB-CALL", "Ноутбук 14 i7/16/512", "OK", "Call", "USD", 4, 4, "", ""],
        ["Оргтехника и расходные материалы", "Принтеры", "DemoBrand", "PRN-1", "МФУ лазерное A4", "OK", 145000, "KZT", 9, 9, "", ""]
      ]
    });

    const result = parseSupplierWorkbook(buf, { fileName: "Marvel_Stock_08_12_2026.xlsx", usdKztRate: 500 });
    expect(result.offers).toHaveLength(2);
    expect(result.offers[0]).toMatchObject({
      category: "monoblock",
      sku: "AIO-10",
      priceKzt: 350000,
      originalPrice: 700,
      originalCurrency: "USD",
      stockQty: 5
    });
    expect(result.offers[1]).toMatchObject({
      category: "printer",
      sku: "PRN-1",
      priceKzt: 145000,
      stockQty: 9
    });
  });

  it("разбирает формат Comportal со строковой ценой с пробелами и запятой", () => {
    const buf = makeWorkbook({
      Контакты: [["Тел", "123"]],
      "Полный прайс-лист": [
        ["Прайс"],
        [],
        [],
        [],
        ["Код", "Артикул", "Описание товара", "Цена, KZT", "Остаток", "Резерв", "", "", "Срок гарантии"],
        ["Процессоры", "", "", "", "", "", "", "", ""],
        ["5001", "CPU-I5", "Процессор Core i5-12400F OEM", "110 128,98", 12, 0, "", "", "12 мес"]
      ]
    });

    const result = parseSupplierWorkbook(buf, { fileName: "Comportal (68).xls", usdKztRate: 500 });
    expect(result.offers).toHaveLength(1);
    expect(result.offers[0]).toMatchObject({
      supplier: "Comportal",
      category: "components",
      sku: "CPU-I5",
      priceKzt: 110129,
      stockQty: 12,
      warranty: "12 мес"
    });
  });

  it("разбирает формат VS Trade: читает курс USD/KZT с Главной и пропускает нецелевые листы", () => {
    const buf = makeWorkbook({
      Главная: [["", "", "Курс USD/KZT = 460"]],
      "Бытовая техника": [
        [],
        [],
        ["ID товара", "Артикул", "Описание", "Код производителя", "Срок гарантии", "", "D3 (USD)", "Дил. тг.", "Наличие"],
        ["1", "WASH-1", "Стиральная машина", "W1", "12", "", 300, 138000, 5]
      ],
      Комплектующие: [
        [],
        [],
        ["ID товара", "Артикул", "Описание", "Код производителя", "Срок гарантии", "", "D3 (USD)", "Дил. тг.", "Наличие"],
        ["2", "SSD-1T", "Накопитель SSD 1TB M.2 NVMe", "P-SSD", "36", "", 60, "", 18],
        ["3", "RAM-16", "Оперативная память 16GB DDR5", "P-RAM", "36", "", 55, 25300, 7]
      ]
    });

    const result = parseSupplierWorkbook(buf, { fileName: "vs trade (42).xlsx", usdKztRate: 500 });
    expect(result.detectedUsdKztRate).toBe(460);
    expect(result.offers).toHaveLength(2);
    expect(result.offers.find((o) => o.sku === "SSD-1T")).toMatchObject({
      priceKzt: 27600,
      originalPrice: 60,
      originalCurrency: "USD",
      stockQty: 18
    });
    expect(result.offers.find((o) => o.sku === "RAM-16")).toMatchObject({
      priceKzt: 25300,
      stockQty: 7
    });
  });

  it("разбирает форматы SDC (сдвиг колонок + дедуп), Abris («Уточнить»), ВИНТ («>100»), STN («50+»)", () => {
    const sdcBuf = makeWorkbook({
      "общий на 1 стр": [
        ["Part Number", "Product name", "Free stock", "Dealer price, KZT"],
        ["PN-PC1", "Системный блок Office i5/16/512", 4, 240000]
      ],
      BrandA: [
        ["№", "Articul", "Product name", "Free stock", "Dealer price, KZT"],
        [1, "PN-PC1", "Системный блок Office i5/16/512", 4, 240000],
        [2, "PN-IFP75", "Интерактивная панель 75\" 4K", 3, 1250000]
      ]
    });
    const sdc = parseSupplierWorkbook(sdcBuf, { fileName: "SDC (47).xlsx", usdKztRate: 500 });
    expect(sdc.offers).toHaveLength(2);
    expect(sdc.offers.find((o) => o.sku === "PN-IFP75")?.category).toBe("panel");

    const abrisBuf = makeWorkbook({
      GSM: [["Бренд", "Группа", "Артикул", "Наименование KZ", "Свободный остаток", "Partner price KZT"], ["B", "Phones", "P1", "Смартфон 128GB", 10, 150000]],
      IT: [
        [],
        [],
        [],
        [],
        ["Бренд", "Группа", "Артикул", "Наименование KZ", "Свободный остаток", "Partner price KZT"],
        ["B", "Notebooks", "NB-A1", "Ноутбук 15.6 i5/16/512", 6, 310000],
        ["B", "Notebooks", "NB-A2", "Ноутбук 15.6 i7/16/512", "Уточнить у менеджера", 410000]
      ]
    });
    const abris = parseSupplierWorkbook(abrisBuf, { fileName: "07 12 abris distribution kazakhstan_pricelist.xlsx", usdKztRate: 500 });
    expect(abris.offers).toHaveLength(1);
    expect(abris.offers[0].sku).toBe("NB-A1");

    const vintBuf = makeWorkbook({
      Лист1: [
        [],
        [],
        [],
        [],
        ["Артикул", "Наименование", "", "Цена Оптовая", "Цена Розничная", "Остаток"],
        ["V-SSD", "SSD 512GB NVMe", "", 18500, 22000, ">100"]
      ]
    });
    const vint = parseSupplierWorkbook(vintBuf, { fileName: "Прайс ВИНТ 07_12_2026.xlsx", usdKztRate: 500 });
    expect(vint.offers).toHaveLength(1);
    expect(vint.offers[0]).toMatchObject({ priceKzt: 18500, stockQty: 100, stockLabel: ">100" });

    const stnBuf = makeWorkbook({
      Прайс: [
        [],
        [],
        [],
        ["Артикул", "Номенклатура", "Количество", "Премьер-Партнерская, KZT", "Розничная, KZT"],
        ["S-PRN", "Принтер лазерный A4 Wi-Fi", "50+", 74000, 89000]
      ]
    });
    const stn = parseSupplierWorkbook(stnBuf, { fileName: "STN_partner_price_08.12.2026.xls", usdKztRate: 500 });
    expect(stn.offers).toHaveLength(1);
    expect(stn.offers[0]).toMatchObject({ category: "printer", priceKzt: 74000, stockQty: 50, stockLabel: "50+" });
  });

  it("разбирает формат Pulser с двухстрочной шапкой (Розничная / Оптовая) без колонки остатка", () => {
    const rows: unknown[][] = Array.from({ length: 20 }, () => []);
    rows.push(["", "Код", "Наименование товара", "Цена", "", "Гарантия"]);
    rows.push(["", "", "", "Розничная", "Оптовая", ""]);
    rows.push(["", "", "010_Ноутбуки", "", "", ""]);
    rows.push(["", "209901", "Model Z15 i5-1235U / 16GB / 512GB", 315000, 289000, "12"]);

    const buf = makeWorkbook({ Прайс: rows });
    const pulser = parseSupplierWorkbook(buf, { fileName: "Pulser (66).xls", usdKztRate: 500 });
    expect(pulser.offers).toHaveLength(1);
    expect(pulser.offers[0]).toMatchObject({
      supplier: "Pulser",
      category: "laptop",
      sku: "209901",
      priceKzt: 289000,
      stockQty: null,
      stockLabel: "в наличии"
    });
  });
});
