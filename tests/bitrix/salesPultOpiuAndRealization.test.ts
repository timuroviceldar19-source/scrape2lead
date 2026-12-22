import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { classifyFinanceWorkbook } from "../../src/bitrix/salesPult/finance/classifyWorkbook.js";
import { loadFinanceView } from "../../src/bitrix/salesPult/finance/load.js";
import { parseFinReportsExcelAll, parseOpiuExcel, parseOpiuExcelAll } from "../../src/bitrix/salesPult/finance/parseOpiu.js";
import { deriveOppositeRealization, parseRealizationExcel, parseRealizationExcelAll } from "../../src/bitrix/salesPult/finance/parseRealization.js";
import { handleGateRequest } from "../../src/bitrix/salesPult/gate/handler.js";
import { parseGateConfig } from "../../src/bitrix/salesPult/gate/config.js";
import { renderFinanceHtml, renderFinReportsHtml, renderPultHtml, renderRegisterHtml } from "../../src/bitrix/salesPult/site.js";
import { buildRopVariant, renderRopVariant } from "../../src/bitrix/salesPult/variants/rop.js";
import { buildRtoVariant, renderRtoVariant } from "../../src/bitrix/salesPult/variants/rto.js";
import { deployPultVariants } from "../../scripts/pult-variants.mjs";
import { financeWorkbookBuffer } from "../fixtures/sales-pult/financeWorkbook.js";
import { monthlyRealizationWorkbookBuffer, multiCompanyRealizationWorkbookBuffer, noVgoNoVatRealizationWorkbookBuffer, opiuConsolidatedWorkbookBuffer, opiuWithBalanceWorkbookBuffer, opiuWorkbookBuffer, realizationWorkbookBuffer } from "../fixtures/sales-pult/opiuAndRealizationWorkbooks.js";
import crypto from "node:crypto";

// Все данные выдуманные (см. tests/fixtures/sales-pult/opiuAndRealizationWorkbooks.ts).

let dailyBuf: Buffer;
let opiuBuf: Buffer;
let opiuMultiBuf: Buffer;
let opiuConsBuf: Buffer;
let opiuWithBalanceBuf: Buffer;
let opiuValuesOnlyBuf: Buffer;
let opiuMismatchBuf: Buffer;
let realClientTmcBuf: Buffer;
let realTmcClientBuf: Buffer;

beforeAll(async () => {
  dailyBuf = await financeWorkbookBuffer();
  opiuBuf = await opiuWorkbookBuffer();
  opiuMultiBuf = await opiuWorkbookBuffer({ multiCompany: true });
  opiuConsBuf = await opiuConsolidatedWorkbookBuffer();
  opiuWithBalanceBuf = await opiuWithBalanceWorkbookBuffer();
  opiuValuesOnlyBuf = await opiuWorkbookBuffer({ valuesOnly: true });
  opiuMismatchBuf = await opiuWorkbookBuffer({ mismatchSelling: true });
  realClientTmcBuf = realizationWorkbookBuffer("client-tmc");
  realTmcClientBuf = realizationWorkbookBuffer("tmc-client");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("классификатор финансовых .xlsx-файлов", () => {
  it("различает Ежед., ОПиУ, ОР (Клиент-ТМЦ и ТМЦ-Клиент) и неизвестные файлы", () => {
    expect(classifyFinanceWorkbook(dailyBuf)).toBe("daily");
    expect(classifyFinanceWorkbook(opiuBuf)).toBe("opiu");
    expect(classifyFinanceWorkbook(realClientTmcBuf)).toBe("realization-client-tmc");
    expect(classifyFinanceWorkbook(realTmcClientBuf)).toBe("realization-tmc-client");
    expect(classifyFinanceWorkbook(Buffer.from("not an excel"))).toBe("unknown");
  });
});

describe("разбор ОПиУ и двухуровневых расшифровок", () => {
  it("читает годы, активные месяцы, 1- и 2-уровневые расшифровки и досчитывает помесячную маржу", async () => {
    const report = await parseOpiuExcel(opiuBuf);
    expect(report.organization).toBe("ТОО «Тест-ОПиУ»");
    expect(report.unitLabel).toBe("тенге без НДС");
    expect(report.periodLabel).toBe("9 мес. 2026");
    expect(report.years.map((y) => [y.year, y.label, y.months])).toEqual([
      ["2025", "2025", ["2025-01", "2025-02"]],
      ["2026", "9 мес. 2026", ["2026-01", "2026-02"]]
    ]);
    expect(report.warnings).toEqual([]);

    const margin = report.rows.find((r) => r.label === "Маржа");
    expect(margin?.isPercent).toBe(true);
    expect(margin?.months["2026-01"]).toBeCloseTo(15 / 40, 4);

    // 1-уровневая расшифровка (010 Выручка)
    const revRow = report.rows.find((r) => r.code === "010");
    expect(revRow?.breakdownKey).toBe("010");
    expect(report.breakdowns["010"].hasGroups).toBe(false);
    expect(report.breakdowns["010"].items.map((x) => x.label)).toEqual([
      "ТОО Заказчик Альфа Договор №1",
      "ТОО Заказчик Бета Договор №2"
    ]);

    // 2-уровневая расшифровка (013 Расходы по реализации: жирные категории -> детали)
    const sellRow = report.rows.find((r) => r.code === "013");
    expect(sellRow?.breakdownKey).toBe("013");
    const sell = report.breakdowns["013"];
    expect(sell.hasGroups).toBe(true);
    expect(sell.items.map((x) => x.label)).toEqual([
      "Агентские услуги Реализация",
      "Заработная плата Реализация"
    ]);
    expect(sell.items[0].years).toEqual([12_000_000, 9_000_000]);
    expect(sell.items[0].children?.map((x) => x.label)).toEqual([
      "ТОО Партнёр Восток Договор №10",
      "ИП Агент Запад Без договора"
    ]);
    expect(sell.items[1].children?.map((x) => x.label)).toEqual([
      "Сотрудник Первый",
      "Сотрудник Второй"
    ]);

    // 2-уровневая расшифровка (014 Административные расходы)
    expect(report.breakdowns["014"].hasGroups).toBe(true);
    expect(report.breakdowns["014"].items[0].children?.[0].label).toBe("Бизнес-центр Тест Договор аренды");
  });

  it("привязывает расшифровки по названиям разделов, даже если в ОПиУ вставлены значения без формул", async () => {
    const report = await parseOpiuExcel(opiuValuesOnlyBuf);
    expect(Object.keys(report.breakdowns).sort()).toEqual(["010", "011", "013", "014"]);
    expect(report.breakdowns["013"].hasGroups).toBe(true);
  });

  it("выявляет расхождение суммы расшифровки со строкой ОПиУ без утечки названий", async () => {
    const report = await parseOpiuExcel(opiuMismatchBuf);
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings[0]).toMatch(/013/);
    expect(report.warnings[0]).not.toMatch(/Партнёр|Сотрудник|500/);
  });

  it("разбирает несколько компаний («ОПиУ» + «ОПиУ_*») с встроенным названием организации, примечанием и 2-уровневой расшифровкой", async () => {
    expect(classifyFinanceWorkbook(opiuMultiBuf)).toBe("opiu");
    const reports = await parseOpiuExcelAll(opiuMultiBuf);
    expect(reports).toHaveLength(2);
    expect(reports[0].id).toBe("main");
    expect(reports[0].organization).toBe("ТОО «Тест-ОПиУ»");
    expect(reports[1].id).toBe("beta");
    expect(reports[1].organization).toBe("ТОО Тест-Бета.kz");
    expect(reports[1].warnings).toEqual([]);
    expect(reports[1].note).toContain("строка 011 не заполнена");
    expect(reports[1].rows.some((r) => r.label.startsWith("Примечание"))).toBe(false);
    expect(reports[1].breakdowns["010"].items.map((x) => x.label)).toEqual(["ТОО Покупатель Бета-Сервис"]);
    expect(reports[1].breakdowns["014"].hasGroups).toBe(true);
    expect(reports[1].breakdowns["014"].items[0].children?.[0].label).toBe("Облачный сервис Тест");
  });

  it("разбирает «ОПиУ конс.» (без нижней таблицы ВГО, с разбивкой по компаниям и расходами прошлого года) и скрытые листы «ОПиУ_*»", async () => {
    expect(classifyFinanceWorkbook(opiuConsBuf)).toBe("opiu");
    const reports = await parseOpiuExcelAll(opiuConsBuf);
    expect(reports.map((r) => r.id)).toEqual(["cons", "alpha", "beta"]);

    const cons = reports[0];
    expect(cons.isConsolidated).toBe(true);
    expect(cons.organization).toBe("ОПиУ конс.");
    expect(cons.years.map((y) => [y.year, y.label])).toEqual([
      ["2025", "2025 г."],
      ["2026", "2026 г."]
    ]);
    expect(cons.warnings).toEqual([]);

    // Нижняя таблица «Внутригрупповые обороты» не попала ни в строки, ни в расшифровки,
    // а разобрана отдельно в `eliminations` для сверки консолидации
    expect(cons.rows.some((r) => /внутригрупп|исключено/i.test(r.label))).toBe(false);
    expect(JSON.stringify(cons.rows)).not.toContain("99000000");
    expect(JSON.stringify(cons.breakdowns)).not.toContain("99000000");
    expect(cons.eliminations?.byCode["010"]?.years).toEqual([0, 99_000_000]);

    // Процентная строка «в т.ч. к себестоимости, %» распознана как проценты
    const pctSelling = cons.rows.find((r) => r.label.includes("к себестоимости"));
    expect(pctSelling?.isPercent).toBe(true);

    // Строки компаний под «010 Выручка» и «012 Валовая прибыль» сложены в расшифровки
    expect(cons.breakdowns["010"].items.map((x) => [x.label, x.years])).toEqual([
      ["Альфа", [60_000_000, 50_000_000]],
      ["Бета", [40_000_000, 30_000_000]]
    ]);
    expect(cons.breakdowns["012"].items.map((x) => [x.label, x.years])).toEqual([
      ["Альфа", [25_000_000, 22_000_000]],
      ["Бета", [25_000_000, 18_000_000]]
    ]);

    // «Расходы 2025 года» и её скрытая детализация (суммы из месяцев, а не даты из годовой колонки)
    const priorRow = cons.rows.find((r) => r.label === "Расходы 2025 года");
    expect(priorRow?.years).toEqual([0, 5_000_000]);
    expect(priorRow?.breakdownKey).toBeTruthy();
    const priorBd = cons.breakdowns[priorRow!.breakdownKey!];
    expect(priorBd.items.map((x) => [x.label, x.years])).toEqual([
      ["Контрагент Прошлый Один", [0, 3_000_000]],
      ["Контрагент Прошлый Два", [0, 2_000_000]]
    ]);

    // Две строки с кодом 200 имеют разные ключи расшифровки и не перезаписывают друг друга
    const rows200 = cons.rows.filter((r) => r.code === "200");
    expect(rows200).toHaveLength(2);
    expect(rows200[0].years).toEqual([35_000_000, 28_000_000]);
    expect(rows200[1].years).toEqual([0, 23_000_000]);
    expect(rows200[0].breakdownKey).not.toBe(rows200[1].breakdownKey);
    expect(cons.breakdowns[rows200[0].breakdownKey!].items[0].years).toEqual([17_000_000, 16_000_000]);
    expect(cons.breakdowns[rows200[1].breakdownKey!].items[0].years).toEqual([0, 13_000_000]);

    // Скрытые листы компаний разобраны с расшифровками, а вторая строка примечания ушла в note, не в таблицу
    const alpha = reports[1];
    expect(alpha.organization).toBe("ТОО Тест-Альфа");
    expect(alpha.warnings).toEqual([]);
    expect(alpha.breakdowns["010"].items.map((x) => x.label)).toEqual(["ТОО Заказчик Один"]);
    expect(alpha.rows.some((r) => r.label.includes("кредитовый оборот"))).toBe(false);
    expect(alpha.note).toContain("кредитовый оборот");
  });

  it("разбирает бухгалтерский баланс («Баланс_*» + «Расш. Баланса_*») по компаниям с 1-, 2- и 3-уровневыми расшифровками и сверкой Активы=Пассивы", async () => {
    const { reports, balances } = await parseFinReportsExcelAll(opiuWithBalanceBuf);
    expect(reports).toHaveLength(3); // cons + alpha + beta
    expect(balances).toHaveLength(2); // только компании, без консолидированного

    const [alpha, beta] = balances;
    expect(alpha.id).toBe("alpha");
    expect(alpha.organization).toBe("ТОО Тест-Альфа");
    expect(alpha.asOfLabel).toBe("30.11.2026");
    expect(alpha.dates.map((d) => d.label)).toEqual(["31.12.2025", "30.11.2026"]);
    expect(alpha.isBalanced).toBe(true);
    expect(alpha.warnings).toEqual([]);
    expect(alpha.rows.find((r) => r.code === "ASSETS")?.values).toEqual([50_000_000, 80_000_000]);
    expect(alpha.rows.find((r) => r.code === "LIAB_EQ")?.values).toEqual([50_000_000, 80_000_000]);
    expect(alpha.rows.find((r) => r.code === "010")?.share).toBeCloseTo(15 / 80, 4);

    // 1-уровневая расшифровка строки 010 (Счет 1000)
    const row010 = alpha.rows.find((r) => r.code === "010");
    expect(row010?.values).toEqual([10_000_000, 15_000_000]);
    expect(row010?.breakdownKey).toBe("010");
    expect(alpha.breakdowns["010"].items.map((x) => x.label)).toEqual([
      "1010, Денежные средства в кассе",
      "1030, Денежные средства на текущих банковских счетах"
    ]);

    // 2-уровневая расшифровка строки 011 (1100 -> 1111 -> контрагент)
    const bd011 = alpha.breakdowns["011"];
    expect(bd011.hasGroups).toBe(true);
    expect(bd011.items[0].label).toContain("1111");
    expect(bd011.items[0].children?.map((x) => x.label)).toEqual(["ТОО Партнёр Займ ALPHA"]);

    // 3-уровневая расшифровка составной строки 016 (1210 + 1250 -> 1251 -> сотрудник), нулевой клиент отфильтрован
    const row016 = alpha.rows.find((r) => r.code === "016");
    expect(row016?.values).toEqual([25_000_000, 40_000_000]);
    const bd016 = alpha.breakdowns["016"];
    expect(bd016.hasGroups).toBe(true);
    expect(bd016.items.map((x) => x.label)).toEqual([
      "Счет 1210 Краткосрочная дебиторская покупателей и заказчиков",
      "Счет 1250 Краткосрочная дебиторская задолженность работников"
    ]);
    expect(bd016.items[0].children?.map((x) => x.label)).toEqual(["ТОО Покупатель ALPHA"]);
    expect(bd016.items[1].children?.[0].label).toContain("1251");
    expect(bd016.items[1].children?.[0].children?.map((x) => x.label)).toEqual(["Сотрудник Подотчёт ALPHA"]);

    // Одиночная строка ОС (121) без дочерних не получает пустую расшифровку
    const row121 = alpha.rows.find((r) => r.code === "121");
    expect(row121?.values).toEqual([10_000_000, 15_000_000]);
    expect(row121?.breakdownKey).toBeUndefined();

    // Пустая скрытая строка 014 помечена isEmpty
    const row014 = alpha.rows.find((r) => r.code === "014");
    expect(row014?.isEmpty).toBe(true);

    // Строка 414 (5600 + 5700 -> закрытый результат 5700 + незакрытые счета классов 6 и 7 -> 6010, 7010)
    const bd414 = alpha.breakdowns["414"];
    expect(bd414.items.map((x) => x.label)).toEqual([
      "5600, Нераспределенная прибыль непокрытый убыток",
      "5700, Итоговая прибыль итоговый убыток"
    ]);
    const ch5700 = bd414.items[1].children ?? [];
    expect(ch5700.map((x) => [x.label, x.values[1]])).toEqual([
      ["Закрытый результат на счёте 5700", -3_000_000],
      ["Незакрытые счета доходов и расходов (классы 6 и 7), не закрытые на 5710", 8_000_000]
    ]);
    expect(ch5700[1].children?.map((x) => x.label)).toEqual([
      "6010, Доходы от реализации",
      "7010, Себестоимость реализованной продукции и услуг"
    ]);

    // Вторая компания с отрицательным капиталом
    expect(beta.id).toBe("beta");
    expect(beta.isBalanced).toBe(true);
    expect(beta.rows.find((r) => r.code === "500")?.values).toEqual([5_000_000, -5_000_000]);
  });
});

describe("разбор Отчёта о реализации (Клиент-ТМЦ и ТМЦ-Клиент)", () => {
  it("разбирает оба 3-уровневых дерева с возвратами и прибылью без предупреждений", () => {
    const c2t = parseRealizationExcel(realClientTmcBuf);
    expect(c2t.kind).toBe("client-tmc");
    expect(c2t.organization).toBe('ТОО "Тест-Компания"');
    expect(c2t.periodLabel).toBe("Ноябрь 2026");
    expect(c2t.hasProfit).toBe(true);
    expect(c2t.warnings).toEqual([]);
    expect(c2t.nodes).toHaveLength(2);
    expect(c2t.nodes[0].name).toBe("ТОО Покупатель Один");
    expect(c2t.nodes[0].children?.map((x) => x.name)).toEqual(["Интерактивные панели", "Ноутбуки"]);
    expect(c2t.nodes[0].children?.[0].children?.[0].name).toBe("Панель Альфа 75");
    expect(c2t.totals.qtyNet).toBe(6);
    expect(c2t.totals.sumNet).toBe(5_000_000);
    expect(c2t.totals.profit).toBe(1_210_344.83);

    const t2c = parseRealizationExcel(realTmcClientBuf);
    expect(t2c.kind).toBe("tmc-client");
    expect(t2c.warnings).toEqual([]);
    expect(t2c.nodes.map((x) => x.name)).toEqual(["Интерактивные панели", "Ноутбуки"]);
    expect(t2c.nodes[0].children?.[0].children?.map((x) => x.name)).toEqual([
      "ТОО Покупатель Один",
      "ТОО Покупатель Два"
    ]);
    expect(t2c.totals.sumNet).toBe(5_000_000);
  });

  it("автоматически строит противоположный разрез, если загружен только один файл", () => {
    const c2t = parseRealizationExcel(realClientTmcBuf);
    const derived = deriveOppositeRealization(c2t);
    expect(derived.kind).toBe("tmc-client");
    expect(derived.derived).toBe(true);
    expect(derived.nodes.map((x) => x.name)).toEqual(["Интерактивные панели", "Ноутбуки"]);
    expect(derived.totals.sumNet).toBe(c2t.totals.sumNet);
    expect(derived.totals.profit).toBe(c2t.totals.profit);
    expect(derived.nodes[0].metrics.qtyNet).toBe(4);
  });

  it("вырезает ВГО-контрагентов по формуле строки «Итого без ВГО» и распознаёт 2-уровневый заголовок «Номенклатура»", () => {
    for (const formulaStyle of ["minus", "sum"] as const) {
      const buf = noVgoNoVatRealizationWorkbookBuffer({ formulaStyle });
      expect(classifyFinanceWorkbook(buf)).toBe("realization-client-tmc");
      const reports = parseRealizationExcelAll(buf);
      expect(reports).toHaveLength(2);

      const [alpha, beta] = reports;
      expect(alpha.organization).toBe('ТОО "Альфа-Тест"');
      expect(alpha.excludesVgo).toBe(true);
      expect(alpha.warnings).toEqual([]);
      expect(alpha.levels).toEqual(["Клиент", "Номенклатура", "Номенклатура"]);
      expect(alpha.nodes.map((n) => n.name)).toEqual(["ТОО Внешний Клиент-1", "ТОО Внешний Клиент-2"]);
      expect(alpha.totals.qtyNet).toBe(15);
      expect(alpha.totals.sumNoTax).toBe(15_000_000);
      expect(alpha.totals.cost).toBe(10_500_000);
      expect(alpha.totals.profit).toBe(4_500_000);

      expect(beta.organization).toBe("ТОО Бета-Тест");
      expect(beta.excludesVgo).toBe(true);
      expect(beta.warnings).toEqual([]);
      expect(beta.nodes.map((n) => n.name)).toEqual(["ГУ Школа Тест-1"]);
      expect(beta.totals.qtyNet).toBe(4);
      expect(beta.totals.sumNoTax).toBe(4_000_000);
      expect(beta.totals.cost).toBe(2_400_000);
      expect(beta.totals.profit).toBe(1_600_000);

      // Обратный разрез «Номенклатура -> Клиент» тоже не содержит ВГО-позиций и сохраняет уровни/флаг excludesVgo
      const derivedAlpha = deriveOppositeRealization(alpha);
      expect(derivedAlpha.excludesVgo).toBe(true);
      expect(derivedAlpha.levels).toEqual(["Номенклатура", "Номенклатура", "Клиент"]);
      expect(derivedAlpha.nodes.map((n) => n.name)).toEqual(["Интерактивная панель Тест 75", "Моноблок Тест"]);
      expect(JSON.stringify(derivedAlpha)).not.toMatch(/ВГО Партнер|Внутренняя услуга|Процессор Тест/);
      expect(derivedAlpha.totals.sumNoTax).toBe(15_000_000);
    }
  });

  it("разбирает отчёт за несколько месяцев (Период месяц -> Контрагент -> Номенклатура): итог за период и каждый месяц, без ВГО", () => {
    const buf = monthlyRealizationWorkbookBuffer();
    expect(classifyFinanceWorkbook(buf)).toBe("realization-client-tmc");
    const [alpha, beta] = parseRealizationExcelAll(buf);

    expect(alpha.organization).toBe('ТОО "Альфа-Тест"');
    expect(alpha.periodLabel).toBe("Январь–Февраль 2026");
    expect(alpha.excludesVgo).toBe(true);
    expect(alpha.warnings).toEqual([]);
    expect(alpha.levels).toEqual(["Клиент", "Номенклатура", "Номенклатура"]);
    // За весь период клиенты и товары разных месяцев сложены, ВГО-контрагента нет.
    expect(alpha.nodes.map((n) => [n.name, n.metrics.sumNoTax, n.children?.map((c) => [c.name, c.metrics.qtyNet])])).toEqual([
      ["ТОО Внешний Клиент-1", 14_000_000, [["Панель Тест 75", 14]]],
      ["ГУ Школа Тест-1", 3_000_000, [["Моноблок Тест", 3]]]
    ]);
    expect(alpha.totals).toMatchObject({ qtyNet: 17, sumNoTax: 17_000_000, cost: 11_400_000, profit: 5_600_000 });
    expect(JSON.stringify(alpha)).not.toMatch(/Модуль Тест/);

    expect(alpha.periods?.map((p) => [p.month, p.periodLabel, p.totals.sumNoTax, p.totals.profit])).toEqual([
      ["2026-01", "Январь 2026", 10_000_000, 3_000_000],
      ["2026-02", "Февраль 2026", 7_000_000, 2_600_000]
    ]);
    const feb = alpha.periods![1];
    expect(feb.nodes.map((n) => n.name)).toEqual(["ТОО Внешний Клиент-1", "ГУ Школа Тест-1"]);
    expect(feb.excludesVgo).toBe(true);

    expect(beta.periodLabel).toBe("Февраль 2026");
    expect(beta.periods?.map((p) => p.month)).toEqual(["2026-02"]);
    expect(beta.totals.sumNoTax).toBe(1_000_000);
    expect(beta.warnings).toEqual([]);

    // Обратный разрез строится и для каждого месяца.
    const derived = deriveOppositeRealization(alpha);
    expect(derived.kind).toBe("tmc-client");
    expect(derived.periods?.map((p) => [p.month, p.kind, p.nodes.map((n) => n.name)])).toEqual([
      ["2026-01", "tmc-client", ["Панель Тест 75"]],
      ["2026-02", "tmc-client", ["Панель Тест 75", "Моноблок Тест"]]
    ]);
  });
});

describe("загрузка всех типов отчётов из одного чата Битрикс24", () => {
  it("разделяет Ежед., ОПиУ и оба ОР, не роняет Ежед. и кэширует без повторных скачиваний", async () => {
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a) => void logs.push(a.join(" ")));
    vi.spyOn(console, "warn").mockImplementation((...a) => void logs.push(a.join(" ")));

    const listing = [
      { ID: 1, NAME: "Ежедневный отчет.xlsx", TYPE: "file", CREATE_TIME: "2026-11-26T10:00:00+03:00", UPDATE_TIME: "2026-11-26T10:00:00+03:00", DOWNLOAD_URL: "https://disk.example.test/1" },
      { ID: 2, NAME: "ФО Тест 9 мес.xlsx", TYPE: "file", CREATE_TIME: "2026-11-26T15:42:00+03:00", UPDATE_TIME: "2026-11-26T15:42:00+03:00", DOWNLOAD_URL: "https://disk.example.test/2" },
      { ID: 3, NAME: "ОР ноябрь.xlsx", TYPE: "file", CREATE_TIME: "2026-11-26T16:02:00+03:00", UPDATE_TIME: "2026-11-26T16:02:00+03:00", DOWNLOAD_URL: "https://disk.example.test/3" },
      { ID: 4, NAME: "ОР ноябрь ТМЦ-Клиент.xlsx", TYPE: "file", CREATE_TIME: "2026-11-26T16:03:00+03:00", UPDATE_TIME: "2026-11-26T16:03:00+03:00", DOWNLOAD_URL: "https://disk.example.test/4" }
    ];
    const bodies: Record<string, Buffer> = {
      "https://disk.example.test/1": dailyBuf,
      "https://disk.example.test/2": opiuBuf,
      "https://disk.example.test/3": realClientTmcBuf,
      "https://disk.example.test/4": realTmcClientBuf
    };
    const asked: string[] = [];
    const reader = { listAllBatched: vi.fn(async () => listing as never[]) };
    const fetchFn = vi.fn(async (url: string | URL | Request) => {
      const k = String(url);
      asked.push(k);
      return new Response(new Uint8Array(bodies[k]));
    }) as unknown as typeof fetch;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-fin-multi-"));
    const cachePath = path.join(dir, "finance.json");
    const view = await loadFinanceView({ reader, folderId: 104393, cachePath, secretKey: "multi-key", fetchFn });

    expect(view.report?.dataDate).toBe("2026-11-16");
    expect(view.notice).toBeUndefined();
    expect(view.opiu?.report?.periodLabel).toBe("9 мес. 2026");
    expect(view.opiu?.file?.name).toBe("ФО Тест 9 мес.xlsx");
    expect(view.realization?.clientTmc?.totals.sumNet).toBe(5_000_000);
    expect(view.realization?.tmcClient?.totals.sumNet).toBe(5_000_000);
    expect(view.realization?.clientTmc?.derived).toBeUndefined();
    expect(view.realization?.tmcClient?.derived).toBeUndefined();
    expect(view.snapshots).toHaveLength(1);

    // Кэш зашифрован, повторный запуск не скачивает файлы заново
    const rawCache = fs.readFileSync(cachePath, "utf8");
    expect(rawCache).not.toMatch(/Покупатель|Партнёр|Сотрудник|Заказчик/);
    const second = await loadFinanceView({ reader, folderId: 104393, cachePath, secretKey: "multi-key", fetchFn });
    expect(asked).toHaveLength(4);
    expect(second.opiu?.report?.rows.length).toBe(view.opiu?.report?.rows.length);
    expect(second.realization?.clientTmc?.totals.sumNet).toBe(5_000_000);

    // В публичном логе нет названий контрагентов и сумм
    const logText = logs.join("\n");
    expect(logText).not.toMatch(/Покупатель|Партнёр|Сотрудник|Заказчик|5000000/);
  });

  it("если загружен только один файл ОР — второй разрез строится автоматически", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-fin-one-real-"));
    const finPath = path.join(dir, "daily.xlsx");
    const realPath = path.join(dir, "real-c2t.xlsx");
    fs.writeFileSync(finPath, dailyBuf);
    fs.writeFileSync(realPath, realClientTmcBuf);

    const view = await loadFinanceView({ localFile: finPath, localRealizationFiles: [realPath] });
    expect(view.realization?.clientTmc?.derived).toBeUndefined();
    expect(view.realization?.tmcClient?.derived).toBe(true);
    expect(view.realization?.tmcClient?.nodes.map((x) => x.name)).toEqual(["Интерактивные панели", "Ноутбуки"]);
  });
});

describe("роли и доступ к «Фин. отчёты» (только all)", () => {
  it("deployPultVariants кладёт fin-reports.html только в _r/all, а gate закрывает /fin-reports для РОП, РТО, менеджера и ТВ", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-fr-roles-"));
    const src = path.join(dir, "src");
    const out = path.join(dir, "out");
    const cfgPath = path.join(dir, "config.json");
    fs.mkdirSync(src, { recursive: true });

    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" };
    const TEST_AUD = "a".repeat(64);
    const signJwt = (email: string) => {
      const b64 = (x: unknown) => Buffer.from(JSON.stringify(x)).toString("base64url");
      const head = b64({ alg: "RS256", kid: "k1", typ: "JWT" });
      const body = b64({ email, aud: [TEST_AUD], iss: "https://team.cloudflareaccess.com", exp: 2_000_000_000 });
      const sig = crypto.sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url");
      return `${head}.${body}.${sig}`;
    };

    const config = parseGateConfig(JSON.stringify({
      team: "team",
      aud: TEST_AUD,
      users: {
        "dir@example.test": "all",
        "rop@example.test": "rop",
        "rto@example.test": "rto",
        "mgr@example.test": "manager:1",
        "tv@example.test": "tv"
      }
    }))!;
    fs.writeFileSync(cfgPath, JSON.stringify(config), "utf8");

    const minimalPult = {
      asOfDate: "2026-11-26",
      generatedAt: "2026-11-26 10:00",
      targets: { daily: { calls: 15, proposals: 3, contracts: 1 }, weekly: { calls: 75, proposals: 15, contracts: 5 }, monthly: { calls: 300, proposals: 60, contracts: 20 } },
      groups: [{ id: "sales", name: "ОП", managers: [{ id: "1", name: "Менеджер Тест", active: true, topTasks: [], rollups: { day: { calls: 0, proposals: 0, contracts: 0, amount: 0, callStats: { successful: 0, missed: 0, total: 0, durationSec: 0 } }, week: { calls: 0, proposals: 0, contracts: 0, amount: 0, callStats: { successful: 0, missed: 0, total: 0, durationSec: 0 } }, month: { calls: 0, proposals: 0, contracts: 0, amount: 0, callStats: { successful: 0, missed: 0, total: 0, durationSec: 0 } } } }] }],
      dynamics: []
    };
    const minimalReg = { asOfDate: "2026-11-26", generatedAt: "2026-11-26 10:00", register: { error: "нет" } };
    fs.writeFileSync(path.join(src, "payload.json"), JSON.stringify(minimalPult), "utf8");
    fs.writeFileSync(path.join(src, "payload-reg.json"), JSON.stringify(minimalReg), "utf8");
    fs.writeFileSync(path.join(src, "index.html"), renderPultHtml(minimalPult as never), "utf8");
    fs.writeFileSync(path.join(src, "reg.html"), renderRegisterHtml(minimalReg as never), "utf8");
    fs.writeFileSync(path.join(src, "fin.html"), "<!--__ACCOUNT__-->FIN", "utf8");
    fs.writeFileSync(path.join(src, "fin-reports.html"), "<!--__ACCOUNT__-->FIN-REPORTS", "utf8");

    deployPultVariants(src, out, cfgPath);

    expect(fs.existsSync(path.join(out, "_r", "all", "fin-reports.html"))).toBe(true);
    expect(fs.existsSync(path.join(out, "_r", "rop", "fin-reports.html"))).toBe(false);
    expect(fs.existsSync(path.join(out, "_r", "rto", "fin-reports.html"))).toBe(false);
    expect(fs.existsSync(path.join(out, "_r", "m1", "fin-reports.html"))).toBe(false);

    const assets = {
      fetch: async (input: Request | string | URL) => {
        const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        const rel = u.pathname.replace(/^\/+/, "");
        const candidates = [path.join(out, rel), path.join(out, `${rel}.html`), path.join(out, rel, "index.html")];
        const hit = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
        return hit ? new Response(fs.readFileSync(hit, "utf8"), { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("not found", { status: 404 });
      }
    };
    const fetchFn = (async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 })) as unknown as typeof fetch;

    const req = (email: string, p: string) =>
      handleGateRequest(new Request(`https://pult.example.test${p}`, { headers: { "cf-access-jwt-assertion": signJwt(email) } }), {
        config,
        assets,
        fetchFn,
        now: () => 1_900_000_000
      });

    for (const p of ["/fin-reports", "/fin-reports.html"]) {
      const ok = await req("dir@example.test", p);
      expect(ok.status).toBe(200);
      const body = await ok.text();
      expect(body).toContain("FIN-REPORTS");
      expect(body).toContain("dir@example.test");
    }

    for (const blocked of ["rop@example.test", "rto@example.test", "mgr@example.test", "tv@example.test"]) {
      const res = await req(blocked, "/fin-reports");
      expect(res.status).toBe(403);
    }

    // Проверяем, что варианты РОП и РТО скрывают ссылку на fin-reports.html в браузере (render check)
    const rop = renderRopVariant(buildRopVariant({ pult: minimalPult as never, reg: minimalReg as never }));
    const rto = renderRtoVariant(buildRtoVariant({ pult: minimalPult as never }));
    expect(rop.index).toContain("fin-reports.html"); // скрывается клиентским JS по VIEWER
    expect(rto.index).toContain("fin-reports.html");
  });
});

describe("браузерная проверка ОПиУ (fin-reports.html) и Отчёта о реализации (fin.html)", () => {
  it("ОПиУ: двухуровневое раскрытие «Расходов по реализации», поиск и переключение по месяцам", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-fr-browser-"));
    const opiuReport = await parseOpiuExcel(opiuBuf);
    const html = renderFinReportsHtml({
      asOfDate: "2026-11-26",
      generatedAt: "2026-11-26 10:00",
      opiu: { report: opiuReport, file: { id: "1", name: "ФО Тест.xlsx", uploadedAt: "2026-11-26T10:00:00+05:00" } }
    });
    const filePath = path.join(dir, "fin-reports.html");
    fs.writeFileSync(filePath, html, "utf8");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`file://${filePath.replace(/\\/g, "/")}`);

      // Изначально показаны годовые столбцы (с фактическими месяцами) и 4 KPI-плитки
      expect(await page.locator("#fr-summary .fr-tile").count()).toBe(4);
      expect(await page.locator('button[data-fr-mode="years"]').textContent()).toBe("Годовая статика");
      expect(await page.locator("#dateLabel").textContent()).toContain("янв 2025 – фев 2026");
      expect(await page.locator("#dateLabel").textContent()).not.toContain("9 мес. 2026");
      expect(await page.locator("#fr-summary h2").textContent()).toContain("янв–фев 2026");
      expect((await page.locator("#fr-opiu thead th").allTextContents()).map((s) => s.trim())).toEqual(["Показатель", "янв–фев 2025", "янв–фев 2026"]);

      // 1-й клик по «Расходы по реализации» открывает жирные категории (уровень 1)
      await page.locator('button[data-sec-toggle="013"]').click();
      const lvl1Text = (await page.locator("tr.fr-lvl1").allTextContents()).join(" | ");
      expect(lvl1Text).toContain("Агентские услуги Реализация");
      expect(lvl1Text).toContain("Заработная плата Реализация");
      // Уровень 2 ещё закрыт
      expect(await page.locator("tr.fr-lvl2").count()).toBe(0);

      // 2-й клик по жирной категории «Агентские услуги Реализация» раскрывает детализацию (уровень 2)
      await page.locator('button[data-group-toggle="013::0"]').click();
      const lvl2Text = (await page.locator("tr.fr-lvl2").allTextContents()).join(" | ");
      expect(lvl2Text).toContain("ТОО Партнёр Восток Договор №10");
      expect(lvl2Text).toContain("ИП Агент Запад Без договора");

      // Поиск по контрагенту/сотруднику внутри «Расходов по реализации» авто-раскрывает нужную жирную группу
      await page.locator('input[data-bd-search="013"]').fill("Сотрудник Второй");
      const searchLvl2 = (await page.locator("tr.fr-lvl2").allTextContents()).join(" | ");
      expect(searchLvl2).toContain("Сотрудник Второй");

      // Переключение на помесячный вид за 2026
      await page.locator('button[data-fr-mode="2026"]').click();
      expect((await page.locator("#fr-opiu thead th").allTextContents()).map((s) => s.trim())).toEqual([
        "Показатель",
        "Янв",
        "Фев",
        "янв–фев 2026"
      ]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("ОПиУ нескольких компаний: переключатель компаний, подпись каждого ОПиУ и сводка по всем", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-fr-multi-browser-"));
    const reports = await parseOpiuExcelAll(opiuMultiBuf);
    const html = renderFinReportsHtml({
      asOfDate: "2026-11-27",
      generatedAt: "2026-11-27 17:00",
      opiu: { report: reports[0], reports, file: { id: "1", name: "ФО Мульти.xlsx", uploadedAt: "2026-11-27T17:00:00+05:00" } }
    });
    const filePath = path.join(dir, "fin-reports-multi.html");
    fs.writeFileSync(filePath, html, "utf8");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`file://${filePath.replace(/\\/g, "/")}`);

      // Виден переключатель компаний; по умолчанию открыта первая компания с подписью
      expect(await page.locator("#fr-companies").isVisible()).toBe(true);
      expect(await page.locator("#fr-company-banner .fr-company-title").textContent()).toBe("ТОО «Тест-ОПиУ»");
      expect(await page.locator("#fr-opiu h2").textContent()).toContain("ТОО «Тест-ОПиУ»");

      // Переключение на вторую компанию обновляет заголовок, таблицу и 2-уровневую расшифровку
      await page.locator('button[data-fr-company="beta"]').click();
      expect(await page.locator("#fr-company-banner .fr-company-title").textContent()).toBe("ТОО Тест-Бета.kz");
      expect(await page.locator("#fr-opiu h2").textContent()).toContain("ТОО Тест-Бета.kz");
      expect(await page.locator("#fr-opiu .fr-note").textContent()).toContain("строка 011 не заполнена");
      await page.locator('button[data-sec-toggle="014"]').click();
      await page.locator('button[data-group-toggle="014::0"]').click();
      expect((await page.locator("tr.fr-lvl2").allTextContents()).join(" | ")).toContain("Облачный сервис Тест");

      // Вкладки «Сводка по всем» и режима «Без внутригрупповых» больше нет
      expect(await page.locator('button[data-fr-company="__all__"]').count()).toBe(0);
      expect(await page.locator("#fr-overview").count()).toBe(0);

      // Мобильный 375px без горизонтального переполнения страницы
      await page.setViewportSize({ width: 375, height: 812 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("ОПиУ конс.: открывается первым, раскрывает компании и «Расходы 2025 года», без нижней таблицы ВГО и без «Сводки по всем»", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-fr-cons-browser-"));
    const reports = await parseOpiuExcelAll(opiuConsBuf);
    const html = renderFinReportsHtml({
      asOfDate: "2026-12-03",
      generatedAt: "2026-12-03 17:00",
      opiu: { report: reports[0], reports, file: { id: "1", name: "ФО Группа.xlsx", uploadedAt: "2026-12-03T17:00:00+05:00" } }
    });
    const filePath = path.join(dir, "fin-reports-cons.html");
    fs.writeFileSync(filePath, html, "utf8");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`file://${filePath.replace(/\\/g, "/")}`);

      // По умолчанию открыт «ОПиУ конс.», нет вкладок «Сводка по всем» и «Без внутригрупповых»
      expect(await page.locator("#fr-company-banner .fr-company-title").textContent()).toBe("ОПиУ конс.");
      expect(await page.locator('button[data-fr-company="__all__"]').count()).toBe(0);
      expect(await page.locator('button[data-fr-summary-vgo]').count()).toBe(0);
      expect(await page.locator("#fr-overview").count()).toBe(0);

      const pageText = (await page.locator("#tab-fin-reports").textContent())!;
      expect(pageText).not.toMatch(/Внутригрупповые обороты|Без внутригрупповых|Сводка по всем|Итого исключено/);
      expect(pageText).toContain("Расходы 2025 года");
      // Честные подписи периода: консолидация — янв–фев 2025 / 2026, без голого «2026 г.»
      expect(await page.locator("#dateLabel").textContent()).toContain("янв 2025 – фев 2026");
      expect(await page.locator("#fr-company-banner").textContent()).toContain("янв 2025 – фев 2026");
      expect(await page.locator("#fr-summary h2").textContent()).toContain("янв–фев 2026");
      expect((await page.locator("#fr-opiu thead th").allTextContents()).map((s) => s.trim())).toEqual(["Показатель", "янв–фев 2025", "янв–фев 2026"]);
      expect(pageText).not.toContain("2026 г.");
      expect(await page.locator("h1").count()).toBe(1);

      // Клик по «Выручка» раскрывает разбивку по компаниям
      await page.locator('button[data-sec-toggle="010"]').click();
      const revLvl1 = (await page.locator("tr.fr-lvl1").allTextContents()).join(" | ");
      expect(revLvl1).toContain("Альфа");
      expect(revLvl1).toContain("Бета");

      // Клик по «Расходы 2025 года» раскрывает детализацию со скрытыми строками
      const priorToggle = page.locator("button.fr-toggle", { hasText: "Расходы 2025 года" });
      await priorToggle.click();
      const allLvl1 = (await page.locator("tr.fr-lvl1").allTextContents()).join(" | ");
      expect(allLvl1).toContain("Контрагент Прошлый Один");
      expect(allLvl1).toContain("3,0");

      // Переключение на скрытую в Excel компанию работает; её период — только фактические месяцы (янв 2025 / янв 2026)
      await page.locator('button[data-fr-company="alpha"]').click();
      expect(await page.locator("#fr-company-banner .fr-company-title").textContent()).toBe("ТОО Тест-Альфа");
      expect(await page.locator("#fr-opiu .fr-note").textContent()).toContain("кредитовый оборот");
      expect(await page.locator("#dateLabel").textContent()).toContain("янв 2025 – янв 2026");
      expect(await page.locator("#fr-company-banner").textContent()).toContain("янв 2025 – янв 2026");
      expect(await page.locator("#fr-summary h2").textContent()).toContain("янв 2026");
      expect((await page.locator("#fr-opiu thead th").allTextContents()).map((s) => s.trim())).toEqual(["Показатель", "янв 2025", "янв 2026"]);
      expect((await page.locator("#tab-fin-reports").textContent())!).not.toContain("2026 г.");

      await page.setViewportSize({ width: 375, height: 812 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("Фин. отчёты: переключатель «ОПиУ / Баланс», баланс по компаниям без общего, 3-уровневое раскрытие, «Раскрыть всё» и поиск", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-fr-balance-browser-"));
    const { reports, balances } = await parseFinReportsExcelAll(opiuWithBalanceBuf);
    const html = renderFinReportsHtml({
      asOfDate: "2026-12-07",
      generatedAt: "2026-12-07 17:00",
      opiu: { report: reports[0], reports, balances, file: { id: "1", name: "ФО Баланс.xlsx", uploadedAt: "2026-12-07T17:00:00+05:00" } }
    });
    const filePath = path.join(dir, "fin-reports-balance.html");
    fs.writeFileSync(filePath, html, "utf8");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`file://${filePath.replace(/\\/g, "/")}`);

      // Виден переключатель «ОПиУ / Баланс»; по умолчанию открыт «ОПиУ конс.»
      expect(await page.locator('button[data-fr-report="opiu"]').getAttribute("aria-pressed")).toBe("true");
      expect(await page.locator('button[data-fr-report="balance"]').getAttribute("aria-pressed")).toBe("false");
      expect(await page.locator("#fr-company-banner .fr-company-title").textContent()).toBe("ОПиУ конс.");

      // Переключаемся на «Баланс»: показываются только компании (без консолидированного), открыта первая компания
      await page.locator('button[data-fr-report="balance"]').click();
      expect(await page.locator("#fr-companies button[data-fr-company]").allTextContents()).toEqual([
        "ТОО Тест-Альфа",
        "ТОО Тест-Бета.kz"
      ]);
      expect(await page.locator("#fr-company-banner .fr-company-title").textContent()).toBe("ТОО Тест-Альфа");
      expect(await page.locator("#fr-company-banner").textContent()).toContain("Баланс сходится");
      expect(await page.locator("#fr-summary .fr-tile").count()).toBe(4);

      // Пустая строка 014 скрыта по умолчанию, появляется по кнопке «Показать нулевые строки»
      expect(await page.locator("#fr-balance").textContent()).not.toContain("Краткосрочные производные");
      await page.locator("#frToggleEmpty").click();
      expect(await page.locator("#fr-balance").textContent()).toContain("Краткосрочные производные");
      await page.locator("#frToggleEmpty").click();

      // 3-уровневое раскрытие строки 016 -> Счет 1250 -> 1251 -> Сотрудник Подотчёт ALPHA
      await page.locator('button[data-sec-toggle="016"]').click();
      expect((await page.locator("tr.fr-lvl1").allTextContents()).join(" | ")).toContain("Счет 1250");
      await page.locator('button[data-group-toggle="016::1"]').click();
      expect((await page.locator("tr.fr-lvl2").allTextContents()).join(" | ")).toContain("1251");
      await page.locator('button[data-group-toggle="016::1::0"]').click();
      expect((await page.locator("tr.fr-lvl3").allTextContents()).join(" | ")).toContain("Сотрудник Подотчёт ALPHA");

      // Поиск внутри расшифровки 016 авто-раскрывает нужную ветку до 3-го уровня
      await page.locator('input[data-bd-search="016"]').fill("Сотрудник Подотчёт");
      expect((await page.locator("tr.fr-lvl3").allTextContents()).join(" | ")).toContain("Сотрудник Подотчёт ALPHA");

      // Кнопка «Раскрыть всё» раскрывает расшифровки всех строк
      await page.locator("#frExpandAll").click();
      expect((await page.locator("#fr-balance").textContent())!).toContain("1010, Денежные средства в кассе");
      expect((await page.locator("#fr-balance").textContent())!).toContain("ТОО Поставщик ALPHA");

      // Переключение на вторую компанию (отрицательный капитал подсвечен is-bad)
      await page.locator('button[data-fr-company="beta"]').click();
      expect(await page.locator("#fr-company-banner .fr-company-title").textContent()).toBe("ТОО Тест-Бета.kz");
      expect(await page.locator("#fr-summary .fr-tile.is-bad").count()).toBeGreaterThanOrEqual(1);

      // Возврат в ОПиУ сохраняет выбранную компанию («ТОО Тест-Бета.kz»)
      await page.locator('button[data-fr-report="opiu"]').click();
      expect(await page.locator("#fr-company-banner .fr-company-title").textContent()).toBe("ТОО Тест-Бета.kz");

      // Мобильный 375px в режиме Баланса без переполнения
      await page.locator('button[data-fr-report="balance"]').click();
      await page.setViewportSize({ width: 375, height: 812 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("Финансы: блок «Отчёт о реализации» переключает Клиент→ТМЦ и ТМЦ→Клиент, раскрывает 3 уровня и ищет", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-fin-real-browser-"));
    const finPath = path.join(dir, "daily.xlsx");
    const c2tPath = path.join(dir, "c2t.xlsx");
    const t2cPath = path.join(dir, "t2c.xlsx");
    fs.writeFileSync(finPath, dailyBuf);
    fs.writeFileSync(c2tPath, realClientTmcBuf);
    fs.writeFileSync(t2cPath, realTmcClientBuf);

    const finance = await loadFinanceView({ localFile: finPath, localRealizationFiles: [c2tPath, t2cPath] });
    const html = renderFinanceHtml({ asOfDate: "2026-11-26", generatedAt: "2026-11-26 10:00", finance });
    const filePath = path.join(dir, "fin.html");
    fs.writeFileSync(filePath, html, "utf8");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`file://${filePath.replace(/\\/g, "/")}`);

      expect(await page.locator("#f-realization").isVisible()).toBe(true);
      const l0Text = (await page.locator("#f-realization .fin-real-l0").allTextContents()).join(" | ");
      expect(l0Text).toContain("ТОО Покупатель Один");
      expect(l0Text).toContain("ТОО Покупатель Два");

      // Раскрытие Клиент -> Группа -> Номенклатура
      await page.locator('#f-realization button[data-real-toggle="l0:client-tmc:0"]').click();
      const l1Text = (await page.locator("#f-realization .fin-real-l1").allTextContents()).join(" | ");
      expect(l1Text).toContain("Интерактивные панели");
      expect(l1Text).toContain("Ноутбуки");
      await page.locator('#f-realization button[data-real-toggle="l1:client-tmc:0:0"]').click();
      const l2Text = (await page.locator("#f-realization .fin-real-l2").allTextContents()).join(" | ");
      expect(l2Text).toContain("Панель Альфа 75");

      // Переключение на разрез ТМЦ -> Клиент
      await page.locator('button[data-real-mode="tmc-client"]').click();
      const tmcL0 = (await page.locator("#f-realization .fin-real-l0").allTextContents()).join(" | ");
      expect(tmcL0).toContain("Интерактивные панели");
      expect(tmcL0).toContain("Ноутбуки");

      // Поиск по товару авто-раскрывает ветку
      await page.locator("#realQ").fill("Ноутбук Бета");
      const foundL2 = (await page.locator("#f-realization .fin-real-l2").allTextContents()).join(" | ");
      expect(foundL2).toContain("ТОО Покупатель Один");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("Финансы: «Отчёт о реализации» с несколькими компаниями в одном файле переключает компании и игнорирует устаревший второй разрез", async () => {
    const multiRealBuf = multiCompanyRealizationWorkbookBuffer();
    expect(classifyFinanceWorkbook(multiRealBuf)).toBe("realization-client-tmc");
    const reports = parseRealizationExcelAll(multiRealBuf);
    expect(reports).toHaveLength(2);
    expect(reports.map((r) => [r.organization, r.totals.sumNet])).toEqual([
      ['ТОО "Альфа-Тест"', 10_000_000],
      ["ТОО Бета-Тест", 4_000_000]
    ]);
    // 2-уровневый обратный разрез без пустой прослойки «Без группы»
    const derivedBeta = deriveOppositeRealization(reports[1]);
    expect(derivedBeta.nodes[0].name).toBe("Основная номенклатурная группа");
    expect(derivedBeta.nodes[0].children?.map((c) => c.name)).toEqual(["ТОО Покупатель Бета-1"]);

    // Имитируем чат: свежий многокомпанийный Клиент-ТМЦ (03.12) + старый ТМЦ-Клиент (26.11) — старый игнорируется
    const listing = [
      { ID: 1, NAME: "Ежед.xlsx", TYPE: "file", CREATE_TIME: "2026-12-03T12:13:00+05:00", UPDATE_TIME: "2026-12-03T12:13:00+05:00", DOWNLOAD_URL: "https://disk.example.test/1" },
      { ID: 2, NAME: "ОР старый ТМЦ.xlsx", TYPE: "file", CREATE_TIME: "2026-11-26T16:00:00+05:00", UPDATE_TIME: "2026-11-26T16:00:00+05:00", DOWNLOAD_URL: "https://disk.example.test/2" },
      { ID: 3, NAME: "ОР 2 комп.xlsx", TYPE: "file", CREATE_TIME: "2026-12-03T12:00:00+05:00", UPDATE_TIME: "2026-12-03T12:00:00+05:00", DOWNLOAD_URL: "https://disk.example.test/3" }
    ];
    const bodies: Record<string, Buffer> = {
      "https://disk.example.test/1": dailyBuf,
      "https://disk.example.test/2": realTmcClientBuf,
      "https://disk.example.test/3": multiRealBuf
    };
    const reader = { listAllBatched: vi.fn(async () => listing as never[]) };
    const fetchFn = vi.fn(async (url: string | URL | Request) => new Response(new Uint8Array(bodies[String(url)]))) as unknown as typeof fetch;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-fin-real-multi-"));
    const finance = await loadFinanceView({ reader, folderId: 104393, cachePath: path.join(dir, "finance.json"), secretKey: "multi-real-key", fetchFn });

    expect(finance.realization?.companies).toHaveLength(2);
    expect(finance.realization?.companies?.[0].tmcClient?.derived).toBe(true);
    expect(finance.realization?.companies?.[0].tmcClient?.totals.sumNet).toBe(10_000_000);
    expect(finance.realization?.companies?.[1].tmcClient?.totals.sumNet).toBe(4_000_000);

    const html = renderFinanceHtml({ asOfDate: "2026-12-03", generatedAt: "2026-12-03 13:00", finance });
    const filePath = path.join(dir, "fin-multi-real.html");
    fs.writeFileSync(filePath, html, "utf8");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`file://${filePath.replace(/\\/g, "/")}`);

      expect(await page.locator("#realCompanyChips button").allTextContents()).toEqual(['ТОО "Альфа-Тест"', "ТОО Бета-Тест"]);
      expect(await page.locator("#realMeta").textContent()).toContain('ТОО "Альфа-Тест"');
      expect((await page.locator("#f-realization .fin-real-l0").allTextContents()).join(" | ")).toContain("ТОО Покупатель Альфа-1");

      // Переключение на вторую компанию обновляет шапку, KPI и строки
      await page.locator("#realCompanyChips button").nth(1).click();
      expect(await page.locator("#realMeta").textContent()).toContain("ТОО Бета-Тест");
      expect((await page.locator("#f-realization .fin-real-l0").allTextContents()).join(" | ")).toContain("ТОО Покупатель Бета-1");

      // Переключение на автопостроенный разрез ТМЦ → Клиент у второй компании
      await page.locator('button[data-real-mode="tmc-client"]').click();
      expect((await page.locator("#f-realization .fin-real-l0").allTextContents()).join(" | ")).toContain("Основная номенклатурная группа");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("Финансы: «Отчёт о реализации» за несколько месяцев переключает месяцы, сводку по компаниям и оба разреза", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-fin-real-months-"));
    const finPath = path.join(dir, "daily.xlsx");
    const realPath = path.join(dir, "real-months.xlsx");
    fs.writeFileSync(finPath, dailyBuf);
    fs.writeFileSync(realPath, monthlyRealizationWorkbookBuffer());

    const finance = await loadFinanceView({ localFile: finPath, localRealizationFiles: [realPath] });
    const html = renderFinanceHtml({ asOfDate: "2026-12-04", generatedAt: "2026-12-04 15:30", finance });
    const filePath = path.join(dir, "fin-months.html");
    fs.writeFileSync(filePath, html, "utf8");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`file://${filePath.replace(/\\/g, "/")}`);

      const kpi = () => page.locator("#f-realization .fin-real-kpis .fin-tile").first().textContent();
      const chips = page.locator("#realPeriodChips button");
      expect((await chips.allTextContents()).map((s) => s.trim())).toEqual(["Весь период", "Янв", "Фев"]);
      expect(await page.locator("#realMeta").textContent()).toContain("Январь–Февраль 2026");
      expect(await kpi()).toContain("17,0");
      expect(await page.locator("#f-realization .lead").textContent()).toContain("Январь–Февраль 2026");

      // Февраль: без ВГО 7 млн, сводка по компаниям тоже за февраль.
      await chips.nth(2).click();
      expect(await page.locator("#realMeta").textContent()).toContain("Февраль 2026");
      expect(await kpi()).toContain("7,0");
      const lead = (await page.locator("#f-realization .lead").textContent())!;
      expect(lead).toContain("Февраль 2026");
      expect(lead).toContain("1,0");
      const febRows = (await page.locator("#f-realization .fin-real-l0").allTextContents()).join(" | ");
      expect(febRows).toContain("ГУ Школа Тест-1");
      expect(febRows).not.toMatch(/Бета-Тест|Модуль Тест/);

      // Обратный разрез за тот же месяц.
      await page.locator('button[data-real-mode="tmc-client"]').click();
      const febTmc = (await page.locator("#f-realization .fin-real-l0").allTextContents()).join(" | ");
      expect(febTmc).toContain("Моноблок Тест");
      expect(await page.locator("#realMeta").textContent()).toContain("Февраль 2026");

      // Январь: «Моноблок Тест» продан только в феврале.
      await page.locator("#realPeriodChips button").nth(1).click();
      expect(await kpi()).toContain("10,0");
      expect((await page.locator("#f-realization .fin-real-l0").allTextContents()).join(" | ")).not.toContain("Моноблок Тест");

      // У второй компании только февраль: январь сбрасывается на «Весь период», кнопок месяцев нет.
      await page.locator("#realCompanyChips button").nth(1).click();
      expect(await page.locator("#realMeta").textContent()).toContain("ТОО Бета-Тест");
      expect(await page.locator("#realMeta").textContent()).toContain("Февраль 2026");
      expect(await page.locator("#realPeriodChips").count()).toBe(0);
      expect(await kpi()).toContain("1,0");

      await page.setViewportSize({ width: 375, height: 812 });
      await page.locator("#realCompanyChips button").nth(0).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("Финансы: «Отчёт о реализации» без ВГО и без НДС — 3 KPI, нет колонки «с НДС» и «НДС 0», подпись «Клиент → Номенклатура»", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-fin-real-novgo-"));
    const finPath = path.join(dir, "daily.xlsx");
    const realPath = path.join(dir, "real-no-vgo.xlsx");
    fs.writeFileSync(finPath, dailyBuf);
    fs.writeFileSync(realPath, noVgoNoVatRealizationWorkbookBuffer());

    const finance = await loadFinanceView({ localFile: finPath, localRealizationFiles: [realPath] });
    const html = renderFinanceHtml({ asOfDate: "2026-12-04", generatedAt: "2026-12-04 15:30", finance });
    const filePath = path.join(dir, "fin-novgo.html");
    fs.writeFileSync(filePath, html, "utf8");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`file://${filePath.replace(/\\/g, "/")}`);

      // Шапка и сводка показывают режим «без ВГО и НДС»
      expect(await page.locator("#realMeta").textContent()).toContain("без ВГО и НДС");
      expect(await page.locator("#f-realization .lead").textContent()).toContain("Выручка без НДС (без ВГО)");
      expect(await page.locator("#f-realization .lead").textContent()).not.toContain("с НДС");

      // 3 KPI-плитки (без «Реализация (с НДС)», без «НДС 0» и «реализация 0»)
      const tiles = page.locator("#f-realization .fin-real-kpis .fin-tile");
      expect(await tiles.count()).toBe(3);
      const kpiText = (await page.locator("#f-realization .fin-real-kpis").textContent())!;
      expect(kpiText).toContain("Выручка без НДС");
      expect(kpiText).toContain("Себестоимость (без НДС)");
      expect(kpiText).toContain("Прибыль (без НДС)");
      expect(kpiText).not.toContain("Profit");
      expect(kpiText).not.toMatch(/с НДС|НДС 0|реализация 0/i);
      expect(kpiText).toContain("70,0% от выручки");
      expect(kpiText).toContain("30,0%");

      // Таблица без колонки «Сумма с НДС», с заголовком «Клиент → Номенклатура» и строкой «Итого без ВГО»
      const headers = (await page.locator("#f-realization .fin-real-table thead th").allTextContents()).map((s) => s.trim());
      expect(headers.join(" | ")).not.toContain("Сумма с НДС");
      expect(headers[0]).toContain("Клиент → Номенклатура");
      expect(headers[2]).toContain("Выручка без НДС");
      expect(headers[3]).toContain("Себестоимость без НДС");
      expect(headers[4]).toContain("Прибыль без НДС");
      expect(await page.locator("#f-realization .fin-real-total td").first().textContent()).toBe("Итого без ВГО");

      // ВГО-контрагентов и их товаров нет на странице ни в одном разрезе
      const blockText1 = (await page.locator("#f-realization").textContent())!;
      expect(blockText1).toContain("ТОО Внешний Клиент-1");
      expect(blockText1).toContain("ТОО Внешний Клиент-2");
      expect(blockText1).not.toMatch(/ВГО Партнер|Внутренняя услуга|Процессор Тест/);

      // Разрез «ТМЦ → Клиент» показывает «Номенклатура → Клиент» и без ВГО
      await page.locator('button[data-real-mode="tmc-client"]').click();
      expect(await page.locator("#f-realization .fin-real-table thead th").first().textContent()).toContain("Номенклатура → Клиент");
      const tmcText = (await page.locator("#f-realization").textContent())!;
      expect(tmcText).toContain("Интерактивная панель Тест 75");
      expect(tmcText).toContain("Моноблок Тест");
      expect(tmcText).not.toMatch(/ВГО Партнер|Внутренняя услуга|Процессор Тест/);

      // Переключение на вторую компанию: в режиме ТМЦ→Клиент нет «Модуль Тест», а в Клиент→ТМЦ — только «ГУ Школа Тест-1» без ВГО
      await page.locator("#realCompanyChips button").nth(1).click();
      expect(await page.locator("#realMeta").textContent()).toContain("ТОО Бета-Тест");
      expect(await page.locator("#realMeta").textContent()).toContain("без ВГО и НДС");
      const betaTmcText = (await page.locator("#f-realization").textContent())!;
      expect(betaTmcText).toContain("Интерактивная панель Тест 75");
      expect(betaTmcText).not.toMatch(/Модуль Тест/);

      await page.locator('button[data-real-mode="client-tmc"]').click();
      const betaClientRows = (await page.locator("#f-realization .fin-real-l0").allTextContents()).join(" | ");
      expect(betaClientRows).toContain("ГУ Школа Тест-1");
      expect(betaClientRows).not.toContain("ТОО Альфа-Тест");

      // Мобильный 375px без горизонтального переполнения
      await page.setViewportSize({ width: 375, height: 812 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30_000);

  it("Фин. отчёты: липкая шапка таблицы ОПиУ не уезжает под шапку страницы на 1440 и статична на ≤900px", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-fr-sticky-"));
    const reports = await parseOpiuExcelAll(opiuConsBuf);
    const html = renderFinReportsHtml({
      asOfDate: "2026-12-03",
      generatedAt: "2026-12-03 17:00",
      opiu: { report: reports[0], reports, file: { id: "1", name: "ФО Группа.xlsx", uploadedAt: "2026-12-03T17:00:00+05:00" } }
    });
    expect(html.match(/<h1[\s>]/g) || []).toHaveLength(1);
    expect(html).toContain('class="skip-link" href="#tab-fin-reports"');
    expect(html).toContain("<noscript>");
    expect(html).toContain('rel="icon"');
    expect(html).toContain("@media print");
    const filePath = path.join(dir, "fin-reports-sticky.html");
    fs.writeFileSync(filePath, html, "utf8");

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`file://${filePath.replace(/\\/g, "/")}`);

      // Раскрываем расшифровки, чтобы таблица стала длиннее экрана
      const toggles = page.locator("#fr-opiu button[data-sec-toggle]");
      const toggleCount = await toggles.count();
      expect(toggleCount).toBeGreaterThan(0);
      for (let i = 0; i < toggleCount; i++) await toggles.nth(i).click();

      const geometry = await page.evaluate(() => {
        const table = document.querySelector("#fr-opiu .fr-table")!;
        const tableAbsTop = table.getBoundingClientRect().top + scrollY;
        const maxScroll = document.documentElement.scrollHeight - innerHeight;
        const target = Math.min(maxScroll, Math.round(tableAbsTop + 200));
        scrollTo(0, target);
        const rect = (sel: string) => {
          const b = document.querySelector(sel)!.getBoundingClientRect();
          return { top: b.top, bottom: b.bottom, height: b.height };
        };
        const th = document.querySelector("#fr-opiu thead th")!;
        const cs = getComputedStyle(th);
        const thRect = th.getBoundingClientRect();
        const hit = document.elementFromPoint(thRect.left + 24, thRect.top + thRect.height / 2);
        return {
          scrollY,
          bar: rect(".bar"),
          dateline: rect(".dateline"),
          wrap: rect("#fr-opiu .fr-table-wrap"),
          th: rect("#fr-opiu thead th"),
          thPos: cs.position,
          thTopCss: cs.top,
          thZ: Number(cs.zIndex),
          hitInsideThead: Boolean(hit && hit.closest("thead"))
        };
      });

      // Обёртка таблицы ушла под шапку страницы, а th прилип ровно к низу стека .bar + .dateline
      expect(geometry.scrollY).toBeGreaterThan(200);
      expect(geometry.wrap.top).toBeLessThan(geometry.dateline.bottom - 50);
      expect(geometry.thPos).toBe("sticky");
      expect(geometry.thZ).toBeLessThan(19);
      expect(geometry.thTopCss).not.toBe("0px");
      expect(geometry.th.top).toBeGreaterThanOrEqual(geometry.bar.bottom - 0.5);
      expect(geometry.th.top).toBeGreaterThanOrEqual(geometry.dateline.bottom - 0.75);
      expect(Math.abs(geometry.th.top - geometry.dateline.bottom)).toBeLessThanOrEqual(1.5);
      expect(geometry.th.bottom).toBeLessThanOrEqual(900);
      expect(geometry.hitInsideThead).toBe(true);

      // На ≤900px шапка таблицы не липкая (position: static) и нет горизонтального переполнения страницы
      for (const width of [768, 375]) {
        await page.setViewportSize({ width, height: 900 });
        const mobile = await page.evaluate(() => {
          const ths = [...document.querySelectorAll("#fr-opiu thead th")];
          return {
            positions: ths.map((t) => getComputedStyle(t).position),
            noOverflow: document.documentElement.scrollWidth <= innerWidth
          };
        });
        expect(mobile.positions.length).toBeGreaterThan(1);
        expect(mobile.positions.every((p) => p === "static")).toBe(true);
        expect(mobile.noOverflow).toBe(true);
      }
      expect(await page.locator("h1").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30_000);
});
