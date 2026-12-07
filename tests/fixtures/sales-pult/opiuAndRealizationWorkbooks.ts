// Выдуманные книги ОПиУ («ОПиУ» + «Расш. ОПиУ») и 1С «Отчет о реализации» (Клиент-ТМЦ и ТМЦ-Клиент)
// для тестов. Все названия организаций, контрагентов, статей и товаров придуманы.
import ExcelJS from "exceljs";
import * as XLSX from "@e965/xlsx";
import type { RealizationKind } from "../../../src/bitrix/salesPult/finance/realizationTypes.js";

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const f = (formula: string, result?: number) => (result === undefined ? { formula } : { formula, result });

export interface OpiuFixtureOptions {
  /** Добавить расхождение в расшифровке 013 для проверки сверки. */
  mismatchSelling?: boolean;
  /** Убрать формулы ссылок — проверить запасную привязку по названию раздела. */
  valuesOnly?: boolean;
  /** Добавить вторую компанию («ОПиУ_BETA» + «Расш. ОПиУ_BETA») в формате «Наименование организации: ... . Период: ...». */
  multiCompany?: boolean;
}

/** Создаёт выдуманную книгу ОПиУ (2025 + 9 мес. 2026) с 1- и 2-уровневыми расшифровками. */
export async function opiuWorkbookBuffer(options: OpiuFixtureOptions = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const opiu = wb.addWorksheet("ОПиУ");
  const rash = wb.addWorksheet("Расш. ОПиУ");

  // ---------- лист «Расш. ОПиУ» ----------
  rash.getCell("B1").value = "тенге без НДС";
  // Колонки: B=название, C..N = 2025-01..2025-12, P(16)=2025, R..AC(18..29) = 2026-01..2026-12, AE(31)=2026
  const rashMonths25 = Array.from({ length: 12 }, (_, i) => ({ c: 3 + i, d: d(`2025-${String(i + 1).padStart(2, "0")}-01`) }));
  const rashMonths26 = Array.from({ length: 12 }, (_, i) => ({ c: 18 + i, d: d(`2026-${String(i + 1).padStart(2, "0")}-01`) }));
  const setRashHeader = (r: number) => {
    rash.getCell(r, 2).value = "Наименование статьи";
    rash.getCell(r, 2).font = { bold: true };
    for (const m of rashMonths25) {
      rash.getCell(r, m.c).value = m.d;
      rash.getColumn(m.c).hidden = true;
    }
    rash.getCell(r, 16).value = "2025";
    for (const m of rashMonths26) {
      rash.getCell(r, m.c).value = m.d;
      rash.getColumn(m.c).hidden = true;
    }
    rash.getCell(r, 31).value = "2026";
  };

  const setRashRow = (
    r: number,
    label: string,
    opts: { bold?: boolean; m25?: Record<number, number>; m26?: Record<number, number> }
  ) => {
    rash.getCell(r, 2).value = label;
    if (opts.bold) rash.getCell(r, 2).font = { bold: true };
    let s25 = 0;
    for (const [m, val] of Object.entries(opts.m25 ?? {})) {
      rash.getCell(r, 2 + Number(m)).value = val;
      s25 += val;
    }
    rash.getCell(r, 16).value = s25 ? f(`SUM(C${r}:N${r})`, s25) : f(`SUM(C${r}:N${r})`);
    let s26 = 0;
    for (const [m, val] of Object.entries(opts.m26 ?? {})) {
      rash.getCell(r, 17 + Number(m)).value = val;
      s26 += val;
    }
    rash.getCell(r, 31).value = s26 ? f(`SUM(R${r}:AC${r})`, s26) : f(`SUM(R${r}:AC${r})`);
  };

  // Раздел 010: Выручка (1-уровневый) — строка итога 4
  setRashHeader(3);
  setRashRow(4, "Расшифровка Доходов (строка 010 ОПиУ)", {
    bold: true,
    m25: { 1: 50_000_000, 2: 70_000_000 },
    m26: { 1: 40_000_000, 2: 60_000_000 }
  });
  setRashRow(5, "ТОО Заказчик Альфа Договор №1", { m25: { 1: 50_000_000 }, m26: { 1: 40_000_000 } });
  setRashRow(6, "ТОО Заказчик Бета Договор №2", { m25: { 2: 70_000_000 }, m26: { 2: 60_000_000 } });

  // Раздел 011: Себестоимость (1-уровневый) — строка итога 9
  setRashHeader(8);
  setRashRow(9, "Расшифровка Себестоимости (строка 011 ОПиУ)", { bold: true, m25: { 1: 30_000_000, 2: 40_000_000 }, m26: { 1: 25_000_000, 2: 35_000_000 } });
  setRashRow(10, "Панель тестовая 75", { m25: { 1: 30_000_000, 2: 40_000_000 }, m26: { 1: 25_000_000, 2: 35_000_000 } });

  // Раздел 013: Расходы по реализации (2-уровневый: жирные категории -> контрагенты/сотрудники) — строка итога 13
  setRashHeader(12);
  const sell26Extra = options.mismatchSelling ? 500_000 : 0;
  setRashRow(13, "Расшифровка Расходов по реализации (строка ОПиУ)", {
    bold: true,
    m25: { 1: 8_000_000, 2: 12_000_000 },
    m26: { 1: 6_000_000 + sell26Extra, 2: 9_000_000 }
  });
  // Жирная категория 1: Агентские услуги
  setRashRow(14, "Агентские услуги Реализация", { bold: true, m25: { 1: 5_000_000, 2: 7_000_000 }, m26: { 1: 3_500_000, 2: 5_500_000 } });
  setRashRow(15, "ТОО Партнёр Восток Договор №10", { m25: { 1: 5_000_000 }, m26: { 1: 3_500_000 } });
  setRashRow(16, "ИП Агент Запад Без договора", { m25: { 2: 7_000_000 }, m26: { 2: 5_500_000 } });
  // Жирная категория 2: Зарплата
  setRashRow(17, "Заработная плата Реализация", { bold: true, m25: { 1: 3_000_000, 2: 5_000_000 }, m26: { 1: 2_500_000, 2: 3_500_000 } });
  setRashRow(18, "Сотрудник Первый", { m25: { 1: 3_000_000 }, m26: { 1: 2_500_000 } });
  setRashRow(19, "Сотрудник Второй", { m25: { 2: 5_000_000 }, m26: { 2: 3_500_000 } });

  // Раздел 014: Административные расходы (2-уровневый) — строка итога 22
  setRashHeader(21);
  setRashRow(22, "Расшифровка Административных расходов (строка 014 ОПиУ)*", {
    bold: true,
    m25: { 1: 4_000_000, 2: 6_000_000 },
    m26: { 1: 5_000_000, 2: 5_000_000 }
  });
  setRashRow(23, "Аренда офиса АУП", { bold: true, m25: { 1: 4_000_000, 2: 6_000_000 }, m26: { 1: 5_000_000, 2: 5_000_000 } });
  setRashRow(24, "Бизнес-центр Тест Договор аренды", { m25: { 1: 4_000_000, 2: 6_000_000 }, m26: { 1: 5_000_000, 2: 5_000_000 } });

  // ---------- лист «ОПиУ» ----------
  opiu.getCell("D2").value = "Отчет о прибылях и убытках";
  opiu.getCell("D4").value = "Наименование организации";
  opiu.getCell("F4").value = "ТОО «Тест-ОПиУ»";

  // Шапка в строке 6: B=Наименование показателей, D=Код строки, E..P(5..16)=2025 мес., Q(17)=2025, R..AC(18..29)=2026 мес., AD(30)=9 мес. 2026
  opiu.getCell(6, 2).value = "Наименование показателей";
  opiu.getCell(6, 2).font = { bold: true };
  opiu.getCell(6, 4).value = "Код строки";
  opiu.getColumn(4).hidden = true;
  for (let i = 0; i < 12; i++) {
    opiu.getCell(6, 5 + i).value = d(`2025-${String(i + 1).padStart(2, "0")}-01`);
    opiu.getColumn(5 + i).hidden = true;
  }
  opiu.getCell(6, 17).value = "2025";
  for (let i = 0; i < 12; i++) {
    opiu.getCell(6, 18 + i).value = d(`2026-${String(i + 1).padStart(2, "0")}-01`);
    opiu.getColumn(18 + i).hidden = true;
  }
  opiu.getCell(6, 30).value = "9 мес. 2026";

  const addOpiuRow = (
    r: number,
    code: string,
    label: string,
    opts: {
      bold?: boolean;
      pct?: boolean;
      rashRow?: number;
      m25?: Record<number, number>;
      m26?: Record<number, number>;
      y25?: number;
      y26?: number;
    }
  ) => {
    opiu.getCell(r, 2).value = label;
    if (opts.bold) opiu.getCell(r, 2).font = { bold: true };
    opiu.getCell(r, 4).value = code;
    if (opts.pct) {
      opiu.getCell(r, 17).numFmt = "0%";
      opiu.getCell(r, 30).numFmt = "0%";
    }
    let s25 = 0;
    for (const [m, val] of Object.entries(opts.m25 ?? {})) {
      const col = 4 + Number(m);
      opiu.getCell(r, col).value =
        opts.rashRow && !options.valuesOnly && Number(m) === 1
          ? f(`'Расш. ОПиУ'!C${opts.rashRow}`, val)
          : val;
      s25 += val;
    }
    opiu.getCell(r, 17).value = opts.y25 ?? s25;

    let s26 = 0;
    for (const [m, val] of Object.entries(opts.m26 ?? {})) {
      opiu.getCell(r, 17 + Number(m)).value = val;
      s26 += val;
    }
    opiu.getCell(r, 30).value = opts.y26 ?? s26;
  };

  addOpiuRow(7, "010", "Выручка", { rashRow: 4, m25: { 1: 50_000_000, 2: 70_000_000 }, m26: { 1: 40_000_000, 2: 60_000_000 } });
  addOpiuRow(8, "011", "Себестоимость реализованных товаров и услуг", { rashRow: 9, m25: { 1: 30_000_000, 2: 40_000_000 }, m26: { 1: 25_000_000, 2: 35_000_000 } });
  addOpiuRow(9, "012", "Валовая прибыль", { bold: true, m25: { 1: 20_000_000, 2: 30_000_000 }, m26: { 1: 15_000_000, 2: 25_000_000 } });
  // Маржа: помесячно пустая (как в реальном файле), должна досчитаться парсером из 012/010
  addOpiuRow(10, "Маржа", "Маржа", { bold: true, pct: true, y25: 50 / 120, y26: 40 / 100 });
  addOpiuRow(11, "013", "Расходы по реализации", { rashRow: 13, m25: { 1: 8_000_000, 2: 12_000_000 }, m26: { 1: 6_000_000, 2: 9_000_000 } });
  addOpiuRow(12, "014", "Административные расходы", { rashRow: 22, m25: { 1: 4_000_000, 2: 6_000_000 }, m26: { 1: 5_000_000, 2: 5_000_000 } });
  addOpiuRow(13, "020", "Итого операционная прибыль (убыток)", { bold: true, m25: { 1: 8_000_000, 2: 12_000_000 }, m26: { 1: 4_000_000, 2: 11_000_000 } });
  addOpiuRow(14, "300", "Прибыль за год", { bold: true, m25: { 1: 6_400_000, 2: 9_600_000 }, m26: { 1: 3_200_000, 2: 8_800_000 } });

  if (options.multiCompany) {
    // Дополнительная компания в книге: идёт раньше основного листа в порядке вкладок,
    // но парсер должен ставить основной «ОПиУ» первым.
    const opiuBeta = wb.addWorksheet("ОПиУ_BETA");
    const rashBeta = wb.addWorksheet("Расш. ОПиУ_BETA");

    rashBeta.getCell("B1").value = "тенге без НДС";
    rashBeta.getCell(3, 2).value = "Наименование статьи";
    rashBeta.getCell(3, 3).value = d("2025-01-01");
    rashBeta.getCell(3, 4).value = "2025";
    rashBeta.getCell(3, 5).value = d("2026-01-01");
    rashBeta.getCell(3, 6).value = "2026";
    rashBeta.getCell(3, 7).value = "Всего";

    const setBetaRash = (r: number, label: string, v25: number, v26: number, bold = false) => {
      rashBeta.getCell(r, 2).value = label;
      if (bold) rashBeta.getCell(r, 2).font = { bold: true };
      rashBeta.getCell(r, 3).value = v25;
      rashBeta.getCell(r, 4).value = v25;
      rashBeta.getCell(r, 5).value = v26;
      rashBeta.getCell(r, 6).value = v26;
      rashBeta.getCell(r, 7).value = v25 + v26;
    };
    setBetaRash(4, "Расшифровка Доходов (строка 010 ОПиУ)", 20_000_000, 30_000_000, true);
    setBetaRash(5, "ТОО Покупатель Бета-Сервис", 20_000_000, 30_000_000);
    setBetaRash(7, "Расшифровка Административных расходов (строка 014 ОПиУ)", 5_000_000, 7_000_000, true);
    setBetaRash(8, "Подписки и ПО", 5_000_000, 7_000_000, true);
    setBetaRash(9, "Облачный сервис Тест", 5_000_000, 7_000_000);

    opiuBeta.getCell("B1").value = "Отчет о прибылях и убытках";
    opiuBeta.getCell("B2").value = "Наименование организации: ТОО Тест-Бета.kz. Период: январь 2025 – сентябрь 2026";
    opiuBeta.getCell(6, 2).value = "Наименование показателей";
    opiuBeta.getCell(6, 3).value = "Код строки";
    opiuBeta.getCell(6, 4).value = d("2025-01-01");
    opiuBeta.getCell(6, 5).value = "2025";
    opiuBeta.getCell(6, 6).value = d("2026-01-01");
    opiuBeta.getCell(6, 7).value = "2026";
    opiuBeta.getCell(6, 8).value = "Всего";

    const addBetaOpiu = (r: number, code: string, label: string, v25: number, v26: number, opts: { bold?: boolean; rashRow?: number } = {}) => {
      opiuBeta.getCell(r, 2).value = label;
      if (opts.bold) opiuBeta.getCell(r, 2).font = { bold: true };
      opiuBeta.getCell(r, 3).value = code;
      opiuBeta.getCell(r, 4).value = opts.rashRow ? f(`'Расш. ОПиУ_BETA'!C${opts.rashRow}`, v25) : v25;
      opiuBeta.getCell(r, 5).value = v25;
      opiuBeta.getCell(r, 6).value = opts.rashRow ? f(`'Расш. ОПиУ_BETA'!E${opts.rashRow}`, v26) : v26;
      opiuBeta.getCell(r, 7).value = v26;
      opiuBeta.getCell(r, 8).value = v25 + v26;
    };
    addBetaOpiu(7, "010", "Выручка", 20_000_000, 30_000_000, { rashRow: 4 });
    addBetaOpiu(8, "011", "Себестоимость реализованных товаров и услуг", 0, 0);
    addBetaOpiu(9, "012", "Валовая прибыль", 20_000_000, 30_000_000, { bold: true });
    addBetaOpiu(10, "014", "Административные расходы", 5_000_000, 7_000_000, { rashRow: 7 });
    addBetaOpiu(11, "020", "Итого операционная прибыль (убыток)", 15_000_000, 23_000_000, { bold: true });
    addBetaOpiu(12, "200", "Прибыль (убыток) после налогообложения", 12_000_000, 18_400_000, { bold: true });
    opiuBeta.getCell(14, 2).value = "Примечание: строка 011 не заполнена, так как компания оказывает услуги.";
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/**
 * Создаёт выдуманную книгу ФО нового формата:
 * - видимый «ОПиУ конс.» с годовыми шапками «2025 г.» / «2026 г.», строками компаний под каждой статьёй,
 *   строкой «Расходы 2025 года» со скрытой расшифровкой (где в годовой ячейке — дата), повторной строкой 200
 *   и служебной таблицей внутригрупповых оборотов внизу (её парсер должен полностью отбросить);
 * - скрытые листы «ОПиУ_ALPHA» и «ОПиУ_BETA» с видимыми «Расш. ОПиУ_*» и лишним служебным листом «Реестр ALPHA».
 */
export async function opiuConsolidatedWorkbookBuffer(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();

  // Служебный не-ОПиУ лист, который должен пропускаться при облегчении zip перед загрузкой.
  const regSheet = wb.addWorksheet("Реестр ALPHA");
  regSheet.state = "hidden";
  regSheet.getCell("A1").value = "Служебный журнал";

  // 1. Видимый «ОПиУ конс.»
  const kons = wb.addWorksheet("ОПиУ конс.");
  kons.getCell(4, 1).value = "Наименование показателей";
  kons.getCell(4, 1).font = { bold: true };
  kons.getCell(4, 2).value = "Код\nстроки";
  kons.getCell(4, 5).value = d("2025-01-01");
  kons.getCell(4, 6).value = d("2025-02-01");
  kons.getCell(4, 7).value = "2025 г.";
  kons.getCell(4, 8).value = d("2026-01-01");
  kons.getCell(4, 9).value = d("2026-02-01");
  kons.getCell(4, 10).value = "2026 г.";

  const addKons = (
    r: number,
    label: string,
    opts: {
      code?: string;
      bold?: boolean;
      pct?: boolean;
      hidden?: boolean;
      outlineLevel?: number;
      m25?: [number, number];
      y25?: number | null;
      m26?: [number, number];
      y26?: number | Date | null;
    } = {}
  ) => {
    const row = kons.getRow(r);
    if (opts.hidden) row.hidden = true;
    if (opts.outlineLevel) row.outlineLevel = opts.outlineLevel;
    row.getCell(1).value = label;
    if (opts.bold) row.getCell(1).font = { bold: true };
    if (opts.code) row.getCell(2).value = opts.code;
    if (opts.m25) {
      row.getCell(5).value = opts.m25[0];
      row.getCell(6).value = opts.m25[1];
    }
    if (opts.y25 !== undefined && opts.y25 !== null) {
      row.getCell(7).value = opts.y25;
    } else if (opts.m25) {
      row.getCell(7).value = opts.m25[0] + opts.m25[1];
    }
    if (opts.m26) {
      row.getCell(8).value = opts.m26[0];
      row.getCell(9).value = opts.m26[1];
    }
    if (opts.y26 !== undefined && opts.y26 !== null) {
      row.getCell(10).value = opts.y26;
      if (opts.y26 instanceof Date) row.getCell(10).numFmt = "mm-dd-yy";
    } else if (opts.m26) {
      row.getCell(10).value = opts.m26[0] + opts.m26[1];
    }
    if (opts.pct) {
      row.getCell(7).numFmt = "0%";
      row.getCell(10).numFmt = "0%";
    }
  };

  addKons(6, "Выручка", { code: "010", bold: true, m25: [40_000_000, 60_000_000], m26: [30_000_000, 50_000_000] });
  addKons(7, "Альфа", { m25: [25_000_000, 35_000_000], m26: [20_000_000, 30_000_000] });
  addKons(8, "Бета", { m25: [15_000_000, 25_000_000], m26: [10_000_000, 20_000_000] });

  addKons(9, "Себестоимость реализованных товаров и услуг", { code: "011", bold: true, m25: [20_000_000, 30_000_000], m26: [15_000_000, 25_000_000] });
  addKons(10, "Альфа", { m25: [15_000_000, 20_000_000], m26: [10_000_000, 18_000_000] });
  addKons(11, "Бета", { m25: [5_000_000, 10_000_000], m26: [5_000_000, 7_000_000] });

  addKons(12, "Валовая прибыль (строка 010 – строка 011)", { code: "012", bold: true, m25: [20_000_000, 30_000_000], m26: [15_000_000, 25_000_000] });
  addKons(13, "Наценка", { bold: true, pct: true, y25: 1, y26: 1 });
  addKons(14, "Маржа", { bold: true, pct: true, y25: 0.5, y26: 0.5 });
  addKons(15, "Альфа", { m25: [10_000_000, 15_000_000], m26: [10_000_000, 12_000_000] });
  addKons(16, "Бета", { m25: [10_000_000, 15_000_000], m26: [5_000_000, 13_000_000] });

  addKons(17, "Расходы по реализации", { code: "013", bold: true, m25: [4_000_000, 6_000_000], m26: [3_000_000, 5_000_000] });
  addKons(18, "  в т.ч. к себестоимости, % (расходы по реализации / себестоимость)", { bold: true, pct: true, y25: 0.2, y26: 0.2 });
  addKons(19, "Альфа", { m25: [2_500_000, 3_500_000], m26: [2_000_000, 3_000_000] });
  addKons(20, "Бета", { m25: [1_500_000, 2_500_000], m26: [1_000_000, 2_000_000] });

  addKons(21, "Итого операционная прибыль (убыток) (+/- строки с 012 по 014)", { code: "020", bold: true, m25: [16_000_000, 24_000_000], m26: [12_000_000, 20_000_000] });
  addKons(22, "Альфа", { m25: [7_500_000, 11_500_000], m26: [8_000_000, 9_000_000] });
  addKons(23, "Бета", { m25: [8_500_000, 12_500_000], m26: [4_000_000, 11_000_000] });

  addKons(24, "Прибыль (убыток) после налогообложения", { code: "200", bold: true, m25: [14_000_000, 21_000_000], m26: [10_000_000, 18_000_000] });
  addKons(25, "Альфа", { m25: [7_000_000, 10_000_000], m26: [6_000_000, 10_000_000] });
  addKons(26, "Бета", { m25: [7_000_000, 11_000_000], m26: [4_000_000, 8_000_000] });
  addKons(27, "Общий совокупный доход", { code: "500", bold: true, m25: [14_000_000, 21_000_000], m26: [10_000_000, 18_000_000] });

  // Строка «Расходы 2025 года» со скрытыми детализирующими строками (в годовой колонке — дата, как в реальном файле).
  addKons(28, "Расходы 2025 года", { bold: true, m26: [3_000_000, 2_000_000], y26: 5_000_000 });
  addKons(29, "Контрагент Прошлый Один", { hidden: true, outlineLevel: 1, m26: [3_000_000, 0], y26: d("2025-09-24") });
  addKons(30, "Контрагент Прошлый Два", { hidden: true, outlineLevel: 1, m26: [0, 2_000_000], y26: d("2025-10-15") });

  // Повторная строка 200 после вычета расходов прошлого года (только в 2026)
  addKons(31, "Прибыль (убыток) после налогообложения", { code: "200", bold: true, m26: [7_000_000, 16_000_000], y25: 0, y26: 23_000_000 });
  addKons(32, "Альфа", { m26: [3_000_000, 10_000_000], y25: 0, y26: 13_000_000 });
  addKons(33, "Бета", { m26: [4_000_000, 6_000_000], y25: 0, y26: 10_000_000 });
  addKons(34, "Общий совокупный доход", { code: "500", bold: true, m26: [7_000_000, 16_000_000], y25: 0, y26: 23_000_000 });
  addKons(36, "ROS", { bold: true, pct: true, y25: 0.35, y26: 0.35 });

  // Нижняя служебная таблица ВГО после пустого разрыва — НЕ должна попадать в ОПиУ на сайте.
  kons.getCell(56, 1).value = "Внутригрупповые обороты за 2026 г. (январь–февраль), исключённые из строк компаний, тенге";
  kons.getCell(58, 1).value = "Наименование показателей";
  kons.getCell(58, 2).value = "Код\nстроки";
  kons.getCell(59, 1).value = "1. Исключено из выручки (010) — продажи компаниям группы";
  kons.getCell(60, 1).value = "Альфа";
  kons.getCell(60, 10).value = 99_000_000;
  kons.getCell(61, 1).value = "Итого исключено";
  kons.getCell(61, 2).value = "010";
  kons.getCell(61, 10).value = 99_000_000;

  // 2. Скрытые листы компаний с видимыми «Расш. ОПиУ_*»
  const addCompany = (suffix: string, org: string, rev25: number, rev26: number, client: string, multiLineNote: boolean) => {
    const rash = wb.addWorksheet(`Расш. ОПиУ_${suffix}`);
    rash.getCell("B1").value = "тенге без НДС";
    rash.getCell(3, 2).value = "Наименование статьи";
    rash.getCell(3, 3).value = d("2025-01-01");
    rash.getCell(3, 4).value = "2025";
    rash.getCell(3, 5).value = d("2026-01-01");
    rash.getCell(3, 6).value = "2026";
    rash.getCell(4, 2).value = "Расшифровка Доходов (строка 010 ОПиУ)";
    rash.getCell(4, 2).font = { bold: true };
    rash.getCell(4, 3).value = rev25;
    rash.getCell(4, 4).value = rev25;
    rash.getCell(4, 5).value = rev26;
    rash.getCell(4, 6).value = rev26;
    rash.getCell(5, 2).value = client;
    rash.getCell(5, 3).value = rev25;
    rash.getCell(5, 4).value = rev25;
    rash.getCell(5, 5).value = rev26;
    rash.getCell(5, 6).value = rev26;

    const opiu = wb.addWorksheet(`ОПиУ_${suffix}`);
    opiu.state = "hidden";
    opiu.getCell("A1").value = "Отчет о прибылях и убытках";
    opiu.getCell("A2").value = `Наименование организации: ${org}. Период: январь 2025 – февраль 2026. Тенге без НДС.`;
    opiu.getCell(6, 1).value = "Наименование показателей";
    opiu.getCell(6, 2).value = "Код строки";
    opiu.getCell(6, 3).value = d("2025-01-01");
    opiu.getCell(6, 4).value = "2025";
    opiu.getCell(6, 5).value = d("2026-01-01");
    opiu.getCell(6, 6).value = "2026";

    const addRow = (r: number, code: string, label: string, v25: number, v26: number, bold = false, rashRow?: number) => {
      opiu.getCell(r, 1).value = label;
      if (bold) opiu.getCell(r, 1).font = { bold: true };
      opiu.getCell(r, 2).value = code;
      opiu.getCell(r, 3).value = rashRow ? f(`'Расш. ОПиУ_${suffix}'!C${rashRow}`, v25) : v25;
      opiu.getCell(r, 4).value = v25;
      opiu.getCell(r, 5).value = rashRow ? f(`'Расш. ОПиУ_${suffix}'!E${rashRow}`, v26) : v26;
      opiu.getCell(r, 6).value = v26;
    };
    addRow(7, "010", "Выручка", rev25, rev26, false, 4);
    addRow(8, "011", "Себестоимость реализованных товаров и услуг", Math.round(rev25 * 0.5), Math.round(rev26 * 0.5));
    addRow(9, "012", "Валовая прибыль", Math.round(rev25 * 0.5), Math.round(rev26 * 0.5), true);
    addRow(10, "020", "Итого операционная прибыль (убыток)", Math.round(rev25 * 0.3), Math.round(rev26 * 0.3), true);
    addRow(11, "200", "Прибыль (убыток) после налогообложения", Math.round(rev25 * 0.25), Math.round(rev26 * 0.25), true);
    if (multiLineNote) {
      opiu.getCell(13, 1).value = "Примечание: данные взяты из реестра операций.";
      opiu.getCell(14, 1).value = "Выручка = кредитовый оборот без возвратов открытого месяца.";
    }
  };

  addCompany("ALPHA", "ТОО Тест-Альфа", 60_000_000, 50_000_000, "ТОО Заказчик Один", true);
  addCompany("BETA", "ТОО Тест-Бета.kz", 40_000_000, 30_000_000, "ТОО Заказчик Два", false);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Создаёт выдуманный 1С-файл «Отчет о реализации товаров (услуг)» в разрезе Клиент-ТМЦ или ТМЦ-Клиент. */
export function realizationWorkbookBuffer(kind: RealizationKind): Buffer {
  const wb = XLSX.utils.book_new();

  // Данные: 2 клиента, 2 группы, 1 возврат
  // Клиент 1 («ТОО Покупатель Один»): Панели -> Панель Альфа (5 шт, 5 000 000, НДС 689 655.17, без НДС 4 310 344.83, себест 3 000 000, profit 1 310 344.83)
  // Клиент 1 («ТОО Покупатель Один»): Ноутбуки -> Ноутбук Бета (2 шт, 1 000 000, НДС 137 931.03, без НДС 862 068.97, себест 700 000, profit 162 068.97)
  // Клиент 2 («ТОО Покупатель Два»): Панели -> Панель Альфа (-1 шт возврат, -1 000 000, НДС -137 931.03, без НДС -862 068.97, себест -600 000, profit -262 068.97)
  const aoa: unknown[][] = [];
  const rowLevels: Array<{ level?: number }> = [];
  const push = (row: unknown[], level = 0) => {
    aoa.push(row);
    rowLevels.push(level > 0 ? { level } : {});
  };

  push(['ТОО "Тест-Компания"']);
  push(["Отчет о реализации товаров (услуг) за Ноябрь 2026 г."]);
  push([]);
  push(["Сортировка:", "Организация По возрастанию"]);
  push([]);

  if (kind === "client-tmc") {
    push([
      "Контрагент", "", "Количество реализации", "Количество возвратов", "Количество реализации (с возвратами)",
      "", "Сумма реализации", "Сумма возвратов", "Сумма реализации (с возвратами)", "Сумма акциза",
      "Сумма НДС", "Сумма без налогов", "Стоимость (без НДС)", "Profit (сумма)"
    ]);
    push(["Номенклатура.Номенклатурная группа"]);
    push(["Номенклатура"]);

    push(["ТОО Покупатель Один", "", 7, "", 7, "", 6_000_000, "", 6_000_000, "", 827_586.2, 5_172_413.8, 3_700_000, 1_472_413.8], 0);
    push(["Интерактивные панели", "", 5, "", 5, "", 5_000_000, "", 5_000_000, "", 689_655.17, 4_310_344.83, 3_000_000, 1_310_344.83], 1);
    push(["Панель Альфа 75", "", 5, "", 5, "", 5_000_000, "", 5_000_000, "", 689_655.17, 4_310_344.83, 3_000_000, 1_310_344.83], 2);
    push(["Ноутбуки", "", 2, "", 2, "", 1_000_000, "", 1_000_000, "", 137_931.03, 862_068.97, 700_000, 162_068.97], 1);
    push(["Ноутбук Бета 15", "", 2, "", 2, "", 1_000_000, "", 1_000_000, "", 137_931.03, 862_068.97, 700_000, 162_068.97], 2);

    push(["ТОО Покупатель Два", "", "", -1, -1, "", "", -1_000_000, -1_000_000, "", -137_931.03, -862_068.97, -600_000, -262_068.97], 0);
    push(["Интерактивные панели", "", "", -1, -1, "", "", -1_000_000, -1_000_000, "", -137_931.03, -862_068.97, -600_000, -262_068.97], 1);
    push(["Панель Альфа 75", "", "", -1, -1, "", "", -1_000_000, -1_000_000, "", -137_931.03, -862_068.97, -600_000, -262_068.97], 2);

    push(["Итого", "", 7, -1, 6, "", 6_000_000, -1_000_000, 5_000_000, "", 689_655.17, 4_310_344.83, 3_100_000, 1_210_344.83], 0);
  } else {
    push([
      "Номенклатура.Номенклатурная группа", "", "Количество реализации", "Количество возвратов", "Количество реализации (с возвратами)",
      "Сумма реализации", "", "Сумма возвратов", "Сумма реализации (с возвратами)", "Сумма акциза",
      "Сумма НДС", "Сумма без налогов", "Стоимость (без НДС)", "Profit (сумма)"
    ]);
    push(["Номенклатура"]);
    push(["Контрагент"]);

    push(["Интерактивные панели", "", 5, -1, 4, 5_000_000, "", -1_000_000, 4_000_000, "", 551_724.14, 3_448_275.86, 2_400_000, 1_048_275.86], 0);
    push(["Панель Альфа 75", "", 5, -1, 4, 5_000_000, "", -1_000_000, 4_000_000, "", 551_724.14, 3_448_275.86, 2_400_000, 1_048_275.86], 1);
    push(["ТОО Покупатель Один", "", 5, "", 5, 5_000_000, "", "", 5_000_000, "", 689_655.17, 4_310_344.83, 3_000_000, 1_310_344.83], 2);
    push(["ТОО Покупатель Два", "", "", -1, -1, "", "", -1_000_000, -1_000_000, "", -137_931.03, -862_068.97, -600_000, -262_068.97], 2);

    push(["Ноутбуки", "", 2, "", 2, 1_000_000, "", "", 1_000_000, "", 137_931.03, 862_068.97, 700_000, 162_068.97], 0);
    push(["Ноутбук Бета 15", "", 2, "", 2, 1_000_000, "", "", 1_000_000, "", 137_931.03, 862_068.97, 700_000, 162_068.97], 1);
    push(["ТОО Покупатель Один", "", 2, "", 2, 1_000_000, "", "", 1_000_000, "", 137_931.03, 862_068.97, 700_000, 162_068.97], 2);

    push(["Итого", "", 7, -1, 6, 6_000_000, "", -1_000_000, 5_000_000, "", 689_655.17, 4_310_344.83, 3_100_000, 1_210_344.83], 0);
  }

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!rows"] = rowLevels;
  XLSX.utils.book_append_sheet(wb, ws, "Лист_1");
  return Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
}

/** Создаёт выдуманную книгу «Отчет о реализации» с двумя листами компаний (2 уровня, включая «Контрагент.Наименование»). */
export function multiCompanyRealizationWorkbookBuffer(): Buffer {
  const wb = XLSX.utils.book_new();
  const buildSheet = (org: string, clientHeader: string, rowsData: Array<[unknown[], number]>) => {
    const aoa: unknown[][] = [
      [org],
      ["Отчет о реализации товаров (услуг) за Ноябрь 2026 г."],
      [],
      ["Сортировка:", "Организация По возрастанию"],
      [],
      [
        clientHeader, "", "Количество реализации", "Количество возвратов", "Количество реализации (с возвратами)",
        "", "Сумма реализации", "Сумма возвратов", "Сумма реализации (с возвратами)", "Сумма акциза",
        "Сумма НДС", "Сумма без налогов", "Стоимость (без НДС)", "Profit (сумма)"
      ],
      ["Номенклатура.Номенклатурная группа"]
    ];
    const rowLevels: Array<{ level?: number }> = Array.from({ length: aoa.length }, () => ({}));
    for (const [r, lvl] of rowsData) {
      aoa.push(r);
      rowLevels.push(lvl > 0 ? { level: lvl } : {});
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!rows"] = rowLevels;
    return ws;
  };

  const alpha = buildSheet('ТОО "Альфа-Тест"', "Контрагент", [
    [["ТОО Покупатель Альфа-1", "", 10, "", 10, "", 10_000_000, "", 10_000_000, "", 1_379_310.34, 8_620_689.66, 6_000_000, 2_620_689.66], 0],
    [["Интерактивные панели", "", 10, "", 10, "", 10_000_000, "", 10_000_000, "", 1_379_310.34, 8_620_689.66, 6_000_000, 2_620_689.66], 1],
    [["Итого", "", 10, "", 10, "", 10_000_000, "", 10_000_000, "", 1_379_310.34, 8_620_689.66, 6_000_000, 2_620_689.66], 0]
  ]);
  const beta = buildSheet("ТОО Бета-Тест", "Контрагент.Наименование", [
    [["ТОО Покупатель Бета-1", "", 4, "", 4, "", 4_000_000, "", 4_000_000, "", 551_724.14, 3_448_275.86, 2_400_000, 1_048_275.86], 0],
    [["Основная номенклатурная группа", "", 4, "", 4, "", 4_000_000, "", 4_000_000, "", 551_724.14, 3_448_275.86, 2_400_000, 1_048_275.86], 1],
    [["Итого", "", 4, "", 4, "", 4_000_000, "", 4_000_000, "", 551_724.14, 3_448_275.86, 2_400_000, 1_048_275.86], 0]
  ]);

  XLSX.utils.book_append_sheet(wb, alpha, "Альфа");
  XLSX.utils.book_append_sheet(wb, beta, "Бета");
  return Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
}

/**
 * Создаёт выдуманную книгу «Отчет о реализации» нового формата:
 * 2 компании, 2 уровня (Контрагент -> Номенклатура), без колонок «Сумма НДС» и «Количество реализации»,
 * со строкой «Итого без ВГО», вычитающей ВГО-контрагентов формулой.
 */
export function noVgoNoVatRealizationWorkbookBuffer(opts: { formulaStyle?: "minus" | "sum" } = {}): Buffer {
  const wb = XLSX.utils.book_new();
  const cols = ["B", "C", "D", "E", "F"];
  const buildSheet = (
    org: string,
    clientHeader: string,
    rowsData: Array<[unknown[], number]>,
    noVgoRowValues: unknown[],
    totalRow1: number,
    subtractRows1: number[]
  ) => {
    const aoa: unknown[][] = [
      [org],
      ["Отчет о реализации товаров (услуг) за Ноябрь 2026 г."],
      [
        clientHeader,
        "Количество реализации (с возвратами)",
        "Сумма реализации (с возвратами)",
        "Сумма без налогов",
        "Стоимость (без НДС)",
        "Profit (сумма)"
      ],
      ["Номенклатура"]
    ];
    const rowLevels: Array<{ level?: number }> = Array.from({ length: aoa.length }, () => ({}));
    for (const [r, lvl] of rowsData) {
      aoa.push(r);
      rowLevels.push(lvl > 0 ? { level: lvl } : {});
    }
    const noVgoRowIdx0 = aoa.length;
    aoa.push(noVgoRowValues);
    rowLevels.push({});

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!rows"] = rowLevels;

    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      const addr = `${col}${noVgoRowIdx0 + 1}`;
      const val = Number(noVgoRowValues[i + 1] ?? 0);
      const expr =
        opts.formulaStyle === "sum" && subtractRows1.length > 1
          ? `${col}${totalRow1}-SUM(${subtractRows1.map((r) => `${col}${r}`).join(",")})`
          : `${col}${totalRow1}${subtractRows1.map((r) => `-${col}${r}`).join("")}`;
      ws[addr] = { t: "n", v: val, f: expr };
    }
    return ws;
  };

  // Лист 1: 2 внешних клиента + 2 ВГО-строки (положительная R7 и отрицательный возврат R9).
  // Итого R13, Итого без ВГО R14 (=R13-R9-R7).
  const alpha = buildSheet(
    'ТОО "Альфа-Тест"',
    "Контрагент",
    [
      [["ТОО Внешний Клиент-1", 10, 11_600_000, 10_000_000, 7_000_000, 3_000_000], 0],
      [["Интерактивная панель Тест 75", 10, 11_600_000, 10_000_000, 7_000_000, 3_000_000], 1],
      [["ТОО ВГО Партнер-1", 2, 2_320_000, 2_000_000, "", 2_000_000], 0],
      [["Внутренняя услуга Тест", 2, 2_320_000, 2_000_000, "", 2_000_000], 1],
      [["ТОО Бета-Тест", -5, -5_600_000, -5_000_000, -4_000_000, -1_000_000], 0],
      [["Процессор Тест", -5, -5_600_000, -5_000_000, -4_000_000, -1_000_000], 1],
      [["ТОО Внешний Клиент-2", 5, 5_800_000, 5_000_000, 3_500_000, 1_500_000], 0],
      [["Моноблок Тест", 5, 5_800_000, 5_000_000, 3_500_000, 1_500_000], 1],
      [["Итого", 12, 14_120_000, 12_000_000, 6_500_000, 5_500_000], 0]
    ],
    ["Итого без ВГО", 15, 17_400_000, 15_000_000, 10_500_000, 4_500_000],
    13,
    [9, 7]
  );

  // Лист 2: 1 ВГО-строка R5 + 1 внешний клиент R7. Итого R9, Итого без ВГО R10 (=R9-R5).
  const beta = buildSheet(
    "ТОО Бета-Тест",
    "Контрагент.Наименование",
    [
      [["ТОО Альфа-Тест", 1, 1_160_000, 1_000_000, 800_000, 200_000], 0],
      [["Модуль Тест", 1, 1_160_000, 1_000_000, 800_000, 200_000], 1],
      [["ГУ Школа Тест-1", 4, 4_640_000, 4_000_000, 2_400_000, 1_600_000], 0],
      [["Интерактивная панель Тест 75", 4, 4_640_000, 4_000_000, 2_400_000, 1_600_000], 1],
      [["Итого", 5, 5_800_000, 5_000_000, 3_200_000, 1_800_000], 0]
    ],
    ["Итого без ВГО", 4, 4_640_000, 4_000_000, 2_400_000, 1_600_000],
    9,
    [5]
  );

  XLSX.utils.book_append_sheet(wb, alpha, "Альфа ноя");
  XLSX.utils.book_append_sheet(wb, beta, "Бета ноя");
  return Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
}

/**
 * Создаёт выдуманную книгу «Отчет о реализации» за несколько месяцев:
 * 3 уровня (Период месяц -> Контрагент -> Номенклатура), без НДС, «Итого без ВГО» вычитает ВГО-контрагента формулой SUM.
 * Лист «Альфа»: январь и февраль, ВГО-строка в феврале. Лист «Бета»: только февраль, «Итого без ВГО» = «Итого».
 */
export function monthlyRealizationWorkbookBuffer(): Buffer {
  const wb = XLSX.utils.book_new();
  const cols = ["B", "C", "D", "E"];
  const buildSheet = (org: string, rowsData: Array<[unknown[], number]>, noVgoValues: number[], subtractRows1: number[]) => {
    const aoa: unknown[][] = [
      [org],
      ["Отчет о реализации товаров (услуг)  за Январь 2026 г. - Февраль 2026 г."],
      ["Период месяц", "Количество реализации (с возвратами)", "Сумма без налогов", "Стоимость (без НДС)", "Profit (сумма)"],
      ["Контрагент"],
      ["Номенклатура"]
    ];
    const rowLevels: Array<{ level?: number }> = Array.from({ length: aoa.length }, () => ({}));
    for (const [r, lvl] of rowsData) {
      aoa.push(r);
      rowLevels.push(lvl > 0 ? { level: lvl } : {});
    }
    const totalRow1 = aoa.length;
    aoa.push(["Итого без ВГО", ...noVgoValues]);
    rowLevels.push({});
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!rows"] = rowLevels;
    cols.forEach((col, i) => {
      const expr = subtractRows1.length
        ? `${col}${totalRow1}-SUM(${subtractRows1.map((r) => `${col}${r}`).join(",")})`
        : `${col}${totalRow1}`;
      ws[`${col}${totalRow1 + 1}`] = { t: "n", v: noVgoValues[i], f: expr };
    });
    return ws;
  };

  // R6 янв., R9 февр., R14 = ВГО-контрагент «ТОО Бета-Тест» в феврале, R16 Итого, R17 Итого без ВГО (=R16-SUM(R14)).
  const alpha = buildSheet(
    'ТОО "Альфа-Тест"',
    [
      [["янв. 2026", 10, 10_000_000, 7_000_000, 3_000_000], 0],
      [["ТОО Внешний Клиент-1", 10, 10_000_000, 7_000_000, 3_000_000], 1],
      [["Панель Тест 75", 10, 10_000_000, 7_000_000, 3_000_000], 2],
      [["февр. 2026", 9, 9_000_000, 6_000_000, 3_000_000], 0],
      [["ТОО Внешний Клиент-1", 4, 4_000_000, 2_800_000, 1_200_000], 1],
      [["Панель Тест 75", 4, 4_000_000, 2_800_000, 1_200_000], 2],
      [["ГУ Школа Тест-1", 3, 3_000_000, 1_600_000, 1_400_000], 1],
      [["Моноблок Тест", 3, 3_000_000, 1_600_000, 1_400_000], 2],
      [["ТОО Бета-Тест", 2, 2_000_000, 1_600_000, 400_000], 1],
      [["Модуль Тест", 2, 2_000_000, 1_600_000, 400_000], 2],
      [["Итого", 19, 19_000_000, 13_000_000, 6_000_000], 0]
    ],
    [17, 17_000_000, 11_400_000, 5_600_000],
    [14]
  );
  const beta = buildSheet(
    "ТОО Бета-Тест",
    [
      [["февр. 2026", 2, 1_000_000, 500_000, 500_000], 0],
      [["ГУ Школа Тест-2", 2, 1_000_000, 500_000, 500_000], 1],
      [["Ноутбук Тест", 2, 1_000_000, 500_000, 500_000], 2],
      [["Итого", 2, 1_000_000, 500_000, 500_000], 0]
    ],
    [2, 1_000_000, 500_000, 500_000],
    []
  );
  XLSX.utils.book_append_sheet(wb, alpha, "Альфа");
  XLSX.utils.book_append_sheet(wb, beta, "Бета");
  return Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
}

/**
 * Создаёт выдуманную книгу ФО с «ОПиУ конс.», 2 компаниями ОПиУ («ОПиУ_ALPHA», «ОПиУ_BETA»)
 * и 2 парами листов бухгалтерского баланса («Баланс_*» + «Расш. Баланса_*») с 1-, 2- и 3-уровневыми расшифровками.
 */
export async function opiuWithBalanceWorkbookBuffer(): Promise<Buffer> {
  const baseBuf = await opiuConsolidatedWorkbookBuffer();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(baseBuf as any);

  const d = (iso: string) => new Date(`${iso}T00:00:00Z`);
  const f = (formula: string, result: number) => ({ formula, result });

  // Служебный лист «Данные_Баланс_ALPHA» (должен пропускаться при облегчении zip).
  const rawBal = wb.addWorksheet("Данные_Баланс_ALPHA");
  rawBal.getCell("A1").value = "Служебные обороты баланса";

  const addBalancePair = (opts: {
    suffix: string;
    org: string;
    cash: [number, number];
    finInv: [number, number];
    ar1210: [number, number];
    ar1250: [number, number];
    fixed: [number, number];
    ap3310: [number, number];
    shareCap: [number, number];
    ret5600: [number, number];
    pnl5700: [number, number];
    unclosed67: [number, number];
    rev6010: [number, number];
    cost7010: [number, number];
  }) => {
    const rbName = `Расш. Баланса_${opts.suffix}`;
    const bName = `Баланс_${opts.suffix}`;
    const rb = wb.addWorksheet(rbName);
    const b = wb.addWorksheet(bName);

    const setRb = (r: number, label: string, v25: number | Date | null, v26: number | Date | null, bold = false, f25?: string, f26?: string) => {
      const row = rb.getRow(r);
      row.getCell(2).value = label;
      if (bold) row.getCell(2).font = { bold: true };
      if (v25 !== null) row.getCell(3).value = f25 && typeof v25 === "number" ? f(f25, v25) : v25;
      if (v26 !== null) row.getCell(4).value = f26 && typeof v26 === "number" ? f(f26, v26) : v26;
    };

    rb.getCell("B1").value = `${opts.org}. Источник: реестр операций.`;
    setRb(3, "Расшифровка статей Баланса", null, null, true);
    setRb(4, "Дата баланса", d("2025-12-31"), d("2026-11-30"), true);
    rb.getRow(5).getCell(3).value = "2025";
    rb.getRow(5).getCell(4).value = "11 мес. 2026";

    // Блок 1: Счет 1000 (1 уровень)
    setRb(7, "Счет 1000 Денежные средства", d("2025-12-31"), d("2026-11-30"), true);
    setRb(8, "Итого", opts.cash[0], opts.cash[1], true);
    setRb(9, "1010, Денежные средства в кассе", Math.round(opts.cash[0] * 0.2), Math.round(opts.cash[1] * 0.2));
    setRb(10, "1030, Денежные средства на текущих банковских счетах", opts.cash[0] - Math.round(opts.cash[0] * 0.2), opts.cash[1] - Math.round(opts.cash[1] * 0.2));

    // Блок 2: 1100 (2 уровня: жирный субсчёт -> контрагент)
    setRb(12, "1100, Краткосрочные финансовые активы", d("2025-12-31"), d("2026-11-30"), true);
    setRb(13, "Итого", opts.finInv[0], opts.finInv[1], true);
    setRb(14, "1111, Краткосрочные финансовые активы", opts.finInv[0], opts.finInv[1], true);
    setRb(15, `ТОО Партнёр Займ ${opts.suffix}`, opts.finInv[0], opts.finInv[1]);

    // Блок 3: Счет 1210 (1 уровень, часть составной строки 016)
    setRb(17, "Счет 1210 Краткосрочная дебиторская покупателей и заказчиков", d("2025-12-31"), d("2026-11-30"), true);
    setRb(18, "Итого", opts.ar1210[0], opts.ar1210[1], true);
    setRb(19, `ТОО Покупатель ${opts.suffix}`, opts.ar1210[0], opts.ar1210[1]);
    setRb(20, "ТОО Нулевой Клиент", 0, 0);

    // Блок 4: Счет 1250 (2 уровня: 1251 -> сотрудник, вторая часть строки 016 => 3 уровня от Баланса!)
    setRb(22, "Счет 1250 Краткосрочная дебиторская задолженность работников", d("2025-12-31"), d("2026-11-30"), true);
    setRb(23, "Итого", opts.ar1250[0], opts.ar1250[1], true);
    setRb(24, "1251, Краткосрочная задолженность подотчетных лиц", opts.ar1250[0], opts.ar1250[1], true);
    setRb(25, `Сотрудник Подотчёт ${opts.suffix}`, opts.ar1250[0], opts.ar1250[1]);

    // Одиночная строка ОС (без дочерних)
    setRb(29, "2400, Основные средства", opts.fixed[0], opts.fixed[1], true);

    // Блок 5: Счет 3310 (обязательства)
    setRb(32, "Счет 3310 Краткосрочная задолженность поставщикам", d("2025-12-31"), d("2026-11-30"), true);
    setRb(33, "Итого", opts.ap3310[0], opts.ap3310[1], true);
    setRb(34, `ТОО Поставщик ${opts.suffix}`, opts.ap3310[0], opts.ap3310[1]);

    // Капитал: 5000, 5600, 5700 (+ незакрытые счета классов 6 и 7)
    setRb(37, "5000, Уставный капитал", opts.shareCap[0], opts.shareCap[1], true);
    setRb(38, "5600, Нераспределенная прибыль непокрытый убыток", opts.ret5600[0], opts.ret5600[1], true);
    setRb(39, "5700, Итоговая прибыль итоговый убыток", opts.pnl5700[0], opts.pnl5700[1], true, `ROUND(0,2)+C40`, `ROUND(0,2)+D40`);
    setRb(40, "Незакрытые счета доходов и расходов (классы 6 и 7), не закрытые на 5710", opts.unclosed67[0], opts.unclosed67[1], true, "SUM(C41:C42)", "SUM(D41:D42)");
    setRb(41, "6010, Доходы от реализации", opts.rev6010[0], opts.rev6010[1]);
    setRb(42, "7010, Себестоимость реализованной продукции и услуг", opts.cost7010[0], opts.cost7010[1]);

    // Лист Баланс_<SUFFIX> (форма № 1-Б)
    b.getCell("C4").value = "Бухгалтерский баланс";
    b.getCell("B19").value = "Наименование организации";
    b.getCell("F19").value = opts.org;

    const ref = (rows1: number[], col: "C" | "D") => rows1.map((rr) => `'${rbName}'!${col}${rr}`).join("+");
    const setB = (r: number, label: string, code: string, v25: number | Date | null, v26: number | Date | null, o: { bold?: boolean; hidden?: boolean; f25?: string; f26?: string } = {}) => {
      const row = b.getRow(r);
      if (o.hidden) row.hidden = true;
      row.getCell(2).value = label;
      if (o.bold) row.getCell(2).font = { bold: true };
      if (code) row.getCell(8).value = code;
      if (v25 !== null) row.getCell(9).value = o.f25 && typeof v25 === "number" ? f(o.f25, v25) : v25;
      if (v26 !== null) row.getCell(10).value = o.f26 && typeof v26 === "number" ? f(o.f26, v26) : v26;
    };

    const curAssets: [number, number] = [
      opts.cash[0] + opts.finInv[0] + opts.ar1210[0] + opts.ar1250[0],
      opts.cash[1] + opts.finInv[1] + opts.ar1210[1] + opts.ar1250[1]
    ];
    const totalAssets: [number, number] = [curAssets[0] + opts.fixed[0], curAssets[1] + opts.fixed[1]];
    const retTotal: [number, number] = [opts.ret5600[0] + opts.pnl5700[0], opts.ret5600[1] + opts.pnl5700[1]];
    const totalEq: [number, number] = [opts.shareCap[0] + retTotal[0], opts.shareCap[1] + retTotal[1]];
    const totalPassiv: [number, number] = [opts.ap3310[0] + totalEq[0], opts.ap3310[1] + totalEq[1]];

    setB(23, "Активы", "Код строки", d("2025-12-31"), d("2026-11-30"), { bold: true });
    setB(25, "I. Краткосрочные активы", "", null, null, { bold: true });
    setB(26, "Денежные средства и их эквиваленты", "010", opts.cash[0], opts.cash[1], { f25: ref([8], "C"), f26: ref([8], "D") });
    setB(27, "Краткосрочные финансовые активы", "011", opts.finInv[0], opts.finInv[1], { f25: ref([13], "C"), f26: ref([13], "D") });
    setB(28, "Краткосрочные производные финансовые инструменты", "014", 0, 0, { hidden: true });
    setB(32, "Краткосрочная торговая и прочая дебиторская задолженность", "016", opts.ar1210[0] + opts.ar1250[0], opts.ar1210[1] + opts.ar1250[1], { f25: ref([18, 23], "C"), f26: ref([18, 23], "D") });
    setB(39, "Итого краткосрочных активов (сумма строк с 010 по 022)", "100", curAssets[0], curAssets[1], { bold: true });
    setB(41, "II. Долгосрочные активы", "", null, null, { bold: true });
    setB(53, "Основные средства", "121", opts.fixed[0], opts.fixed[1], { f25: ref([29], "C"), f26: ref([29], "D") });
    setB(60, "Итого долгосрочных активов (сумма строк с 110 по 127)", "200", opts.fixed[0], opts.fixed[1], { bold: true });
    setB(61, "БАЛАНС (строка 100 + строка 101 + строка 200)", "", totalAssets[0], totalAssets[1], { bold: true });
    b.getRow(62).getCell(9).value = 0;

    setB(64, "Обязательство и капитал", "Код строки", d("2025-12-31"), d("2026-11-30"), { bold: true });
    setB(66, "III. Краткосрочные обязательства", "", null, null, { bold: true });
    setB(71, "Краткосрочная торговая и прочая кредиторская задолженность", "214", opts.ap3310[0], opts.ap3310[1], { f25: ref([33], "C"), f26: ref([33], "D") });
    setB(80, "Итого краткосрочных обязательств (сумма строк с 210 по 222)", "300", opts.ap3310[0], opts.ap3310[1], { bold: true });
    setB(82, "IV. Долгосрочные обязательства", "", null, null, { bold: true });
    setB(95, "Итого долгосрочных обязательств (сумма строк с 310 по 321)", "400", 0, 0, { bold: true });
    setB(96, "V. Капитал", "", null, null, { bold: true });
    setB(97, "Уставный (акционерный) капитал", "410", opts.shareCap[0], opts.shareCap[1], { f25: ref([37], "C"), f26: ref([37], "D") });
    setB(101, "Нераспределенная прибыль (непокрытый убыток)", "414", retTotal[0], retTotal[1], { f25: ref([38, 39], "C"), f26: ref([38, 39], "D") });
    setB(103, "Итого капитал, относимый на собственников", "420", totalEq[0], totalEq[1], { bold: true });
    setB(105, "Всего капитал (строка 420 + строка 421)", "500", totalEq[0], totalEq[1], { bold: true });
    setB(107, "БАЛАНС (строка 300 + строка 301 + строка 400 + строка 500)", "", totalPassiv[0], totalPassiv[1], { bold: true });
    b.getRow(110).getCell(2).value = "Статус проверки";
    b.getRow(110).getCell(9).value = "БАЛАНС СХОДИТСЯ";
  };

  // Альфа: Активы 2025 = 50 млн, 2026 = 80 млн; Капитал положительный (50 млн в 2026)
  addBalancePair({
    suffix: "ALPHA",
    org: "ТОО Тест-Альфа",
    cash: [10_000_000, 15_000_000],
    finInv: [5_000_000, 10_000_000],
    ar1210: [20_000_000, 35_000_000],
    ar1250: [5_000_000, 5_000_000],
    fixed: [10_000_000, 15_000_000],
    ap3310: [15_000_000, 30_000_000],
    shareCap: [200_000, 200_000],
    ret5600: [34_800_000, 44_800_000],
    pnl5700: [0, 5_000_000],
    unclosed67: [0, 8_000_000],
    rev6010: [0, 20_000_000],
    cost7010: [0, -12_000_000]
  });

  // Бета: Активы 2025 = 20 млн, 2026 = 30 млн; Капитал отрицательный (-5 млн в 2026)
  addBalancePair({
    suffix: "BETA",
    org: "ТОО Тест-Бета.kz",
    cash: [4_000_000, 6_000_000],
    finInv: [0, 0],
    ar1210: [12_000_000, 18_000_000],
    ar1250: [1_000_000, 1_000_000],
    fixed: [3_000_000, 5_000_000],
    ap3310: [15_000_000, 35_000_000],
    shareCap: [100_000, 100_000],
    ret5600: [4_900_000, -3_100_000],
    pnl5700: [0, -2_000_000],
    unclosed67: [0, -2_000_000],
    rev6010: [0, 5_000_000],
    cost7010: [0, -7_000_000]
  });

  return Buffer.from(await wb.xlsx.writeBuffer());
}
