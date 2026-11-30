// Типы отчёта ОПиУ (Отчёт о прибылях и убытках) с 1- и 2-уровневой расшифровкой.
// Названия организаций, контрагентов и статей берутся только из файла; в коде и тестах их нет.

import type { FinanceFileInfo } from "./types.js";

/** Годовая колонка ОПиУ: например key="2023", label="2023" или key="2026", label="9 мес. 2026". */
export interface OpiuYearColumn {
  /** Четырёхзначный год ("2023", "2024", "2025", "2026"). */
  year: string;
  /** Подпись из шапки файла ("2023", "9 мес. 2026"). */
  label: string;
  /** Месяцы этого года, у которых есть ненулевые данные (ключи "YYYY-MM"). */
  months: string[];
}

/**
 * Элемент расшифровки (строка на листе «Расш. ОПиУ»).
 * Для 2-уровневых разделов (Расходы по реализации, Административные расходы)
 * жирная строка становится группой с заполненным массивом `children`.
 */
export interface OpiuBreakdownItem {
  label: string;
  /** Значения по годам в порядке `OpiuReport.years` (округлены до тенге). */
  years: number[];
  /** Ненулевые значения по месяцам (`"YYYY-MM"` -> сумма в тенге). */
  months: Record<string, number>;
  /** Дочерние строки (контрагенты / сотрудники) под жирной статьёй расхода. */
  children?: OpiuBreakdownItem[];
}

/** Раздел расшифровки для одной строки ОПиУ. */
export interface OpiuBreakdownSection {
  /** Ключ раздела (совпадает с `OpiuRow.breakdownKey`). */
  key: string;
  /** Заголовок раздела на листе «Расш. ОПиУ». */
  title: string;
  /** Итоги раздела по годам в порядке `OpiuReport.years`. */
  years: number[];
  /** Итоги раздела по месяцам (`"YYYY-MM"` -> сумма). */
  months: Record<string, number>;
  /** Есть ли 2-й уровень вложенности (жирные группы -> строки расшифровки). */
  hasGroups: boolean;
  items: OpiuBreakdownItem[];
}

/** Строка таблицы ОПиУ. */
export interface OpiuRow {
  /** Код строки из колонки «Код строки» ("010", "011", "013", "014", "020", …) или нормализованный ключ. */
  code: string;
  label: string;
  /** Жирная итоговая / расчётная строка (Валовая прибыль, Операционная прибыль, Чистая прибыль и т.д.). */
  isBold: boolean;
  /** Строка с процентами (Наценка, Маржа, Рентабельность, ROS): значения в долях (0.42 = 42%). */
  isPercent: boolean;
  /** Годовые значения в порядке `OpiuReport.years`. */
  years: Array<number | null>;
  /** Помесячные значения (`"YYYY-MM"` -> значение). */
  months: Record<string, number>;
  /** Ключ в `OpiuReport.breakdowns`, если у строки есть расшифровка. */
  breakdownKey?: string;
}

export interface OpiuReport {
  /** Стабильный ключ компании в книге ("main" для листа «ОПиУ» или суффикс в нижнем регистре). */
  id?: string;
  /** Имя листа ОПиУ в книге. */
  sheetName?: string;
  /** Наименование организации из шапки листа ОПиУ (если заполнено). */
  organization?: string;
  /** Единица измерения из шапки («тенге без НДС»). */
  unitLabel?: string;
  /** Примечание из нижней части листа ОПиУ (если есть). */
  note?: string;
  /** Период последнего столбца, например «9 мес. 2026» или «2026». */
  periodLabel: string;
  /** Годовые столбцы по возрастанию. */
  years: OpiuYearColumn[];
  /** Все месяцы, по которым есть данные (по возрастанию, `"YYYY-MM"`). */
  months: string[];
  /** Строки отчёта ОПиУ в порядке следования в файле. */
  rows: OpiuRow[];
  /** Расшифровки строк, индексированные по `breakdownKey`. */
  breakdowns: Record<string, OpiuBreakdownSection>;
  /** Предупреждения сверки сумм расшифровки со строками ОПиУ. */
  warnings: string[];
}

export interface OpiuSummaryCompanyRow {
  cid: string;
  name: string;
  period: string;
  rev: number;
  gross: number;
  op: number;
  /** Расходы прошлого года (в 2026 — «Расходы 2025 года» между операц. и чист. прибылью). */
  priorYearExpenses: number;
  net: number;
  margin: number | null;
  ros: number | null;
}

export interface OpiuSummaryTotals {
  rev: number;
  gross: number;
  op: number;
  priorYearExpenses: number;
  net: number;
  margin: number | null;
  opMargin: number | null;
  ros: number | null;
}

export type OpiuEliminationKind = "services" | "other-income" | "goods";

export interface OpiuEliminationItem {
  sellerId: string;
  sellerName: string;
  buyerId: string;
  buyerName: string;
  kind: OpiuEliminationKind;
  /** Читаемое пояснение, какие строки ОПиУ затронуты («Услуги (010 ↔ 014)» и т.п.). */
  detail: string;
  amount: number;
}

export interface OpiuEliminatedBlock {
  /** Общий закрытый период (например «9 мес. 2026» или «2025»). */
  periodLabel: string;
  /** Обрезаны ли компании с более поздними месяцами до общего периода. */
  alignedToCommonPeriod: boolean;
  /** Строки компаний за общий период (до вычета ВГО). */
  rows: OpiuSummaryCompanyRow[];
  /** Поправки ВГО (со знаком влияния на итог: выручка отрицательная, чистая прибыль 0). */
  adjustment: {
    rev: number;
    gross: number;
    op: number;
    net: number;
  };
  /** Консолидированный итог группы после исключения ВГО. */
  totals: OpiuSummaryTotals;
  /** Полная расшифровка исключённых внутригрупповых операций. */
  eliminations: OpiuEliminationItem[];
  /** Есть ли товарные ВГО (вычтены из выручки и себестоимости без поправки на остатки ТМЦ). */
  hasGoodsElimination: boolean;
}

export interface OpiuYearSummary {
  year: string;
  /** Подпись столбца расходов прошлого года (например «Расходы 2025 года»), если есть данные за этот год. */
  priorYearLabel?: string;
  /** Источник данных столбца расходов прошлого года («explicit» — отдельная строка ОПиУ, «025» — невычитаемые прочие расходы). */
  priorYearSource?: "explicit" | "025";
  /** Обычная сводка (сумма ОПиУ без исключения ВГО). */
  raw: {
    rows: OpiuSummaryCompanyRow[];
    totals: OpiuSummaryTotals;
  };
  /** Сводка с исключением внутригрупповых оборотов (по общему закрытому периоду). */
  eliminated: OpiuEliminatedBlock;
}

export interface OpiuGroupSummary {
  years: string[];
  byYear: Record<string, OpiuYearSummary>;
}

export interface OpiuView {
  /** Основной (первый) ОПиУ — сохранён для обратной совместимости. */
  report?: OpiuReport;
  /** Все ОПиУ из книги (основной лист «ОПиУ» первым, далее «ОПиУ_*» в порядке книги). */
  reports?: OpiuReport[];
  /** Предрасчитанная сводка по всем компаниям (включая «Расходы 2025 года» и режим без ВГО). */
  summary?: OpiuGroupSummary;
  file?: FinanceFileInfo;
  error?: string;
  notice?: string;
}
