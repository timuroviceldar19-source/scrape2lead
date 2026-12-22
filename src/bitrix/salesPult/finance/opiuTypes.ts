// Типы отчёта ОПиУ (Отчёт о прибылях и убытках) с 1- и 2-уровневой расшифровкой.
// Названия организаций, контрагентов и статей берутся только из файла; в коде и тестах их нет.

import type { BalanceReport } from "./balanceTypes.js";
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

/** Исключение ВГО по одной статье ОПиУ из нижней служебной таблицы «ОПиУ конс.». */
export interface OpiuEliminationByCode {
  /** Код строки ОПиУ ("010", "011", "013", "014", "024", "025"). */
  code: string;
  /** Годовые суммы исключённых ВГО в порядке `OpiuReport.years` (положительное число = исключено из статьи). */
  years: number[];
  /** Помесячные суммы исключённых ВГО (`"YYYY-MM"` -> сумма). */
  months: Record<string, number>;
  /** Исключения по компаниям внутри этой статьи (только ненулевые). */
  byCompany?: Array<{ label: string; years: number[]; months: Record<string, number> }>;
}

/** Исключённые внутригрупповые обороты из нижней таблицы листа «ОПиУ конс.» (только для сверки). */
export interface OpiuEliminations {
  /** Заголовок таблицы ВГО из файла (если есть). */
  title?: string;
  /** Исключения по кодам статей (010, 011, 013, 014, 024, 025). */
  byCode: Record<string, OpiuEliminationByCode>;
  /** Итоговое влияние ВГО на прибыль до налогообложения (строка 100, со знаком `конс − Σ компаний`). */
  profitImpact?: { years: number[]; months: Record<string, number> };
}

export interface OpiuReport {
  /** Стабильный ключ компании в книге ("cons" для «ОПиУ конс.», "main" для «ОПиУ» или суффикс в нижнем регистре). */
  id?: string;
  /** Имя листа ОПиУ в книге. */
  sheetName?: string;
  /** Признак консолидированного листа («ОПиУ конс.»). */
  isConsolidated?: boolean;
  /** Наименование организации из шапки листа ОПиУ (если заполнено). */
  organization?: string;
  /** Единица измерения из шапки («тенге без НДС»). */
  unitLabel?: string;
  /** Примечание из нижней части листа ОПиУ (если есть). */
  note?: string;
  /** Период последнего столбца, например «9 мес. 2026» или «2026 г.». */
  periodLabel: string;
  /** Годовые столбцы по возрастанию. */
  years: OpiuYearColumn[];
  /** Все месяцы, по которым есть данные (по возрастанию, `"YYYY-MM"`). */
  months: string[];
  /** Строки отчёта ОПиУ в порядке следования в файле. */
  rows: OpiuRow[];
  /** Расшифровки строк, индексированные по `breakdownKey`. */
  breakdowns: Record<string, OpiuBreakdownSection>;
  /** Исключённые ВГО из служебной таблицы внизу «ОПиУ конс.» (для сверки; не попадают в строки ОПиУ). */
  eliminations?: OpiuEliminations;
  /** Предупреждения сверки сумм расшифровки со строками ОПиУ. */
  warnings: string[];
}

export interface OpiuView {
  /** Основной (первый) ОПиУ — сохранён для обратной совместимости. */
  report?: OpiuReport;
  /** Все ОПиУ из книги («ОПиУ конс.» первым, далее «ОПиУ» / «ОПиУ_*» в порядке книги). */
  reports?: OpiuReport[];
  /** Бухгалтерские балансы компаний из той же книги ФО («Баланс_*» + «Расш. Баланса_*»). */
  balances?: BalanceReport[];
  file?: FinanceFileInfo;
  error?: string;
  notice?: string;
}
