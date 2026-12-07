// Типы бухгалтерского баланса (форма № 1-Б) с многоуровневой расшифровкой счетов («Расш. Баланса_*»).
// Названия организаций, контрагентов и счетов берутся только из файла; в коде и тестах их нет.

export interface BalanceDateColumn {
  /** ISO-дата среза ("2023-12-31", "2024-12-31", "2025-12-31", "2026-11-30"). */
  date: string;
  /** Подпись столбца в шапке ("31.12.2023", "30.11.2026"). */
  label: string;
}

/** Элемент расшифровки баланса (счёт -> субсчёт -> контрагент/сотрудник, до 3 уровней). */
export interface BalanceBreakdownItem {
  label: string;
  /** Суммы на каждую дату из `BalanceReport.dates` (округлены до тенге). */
  values: number[];
  /** Вложенные строки (субсчета, контрагенты, сотрудники). */
  children?: BalanceBreakdownItem[];
}

export interface BalanceBreakdownSection {
  /** Ключ раздела (совпадает с `BalanceRow.breakdownKey`). */
  key: string;
  /** Заголовок расшифровки. */
  title: string;
  /** Итоги расшифровки на каждую дату. */
  values: number[];
  /** Есть ли вложенные уровни внутри расшифровки. */
  hasGroups: boolean;
  items: BalanceBreakdownItem[];
}

export type BalanceRowKind = "section" | "subsection" | "item" | "subtotal" | "total";

export interface BalanceRow {
  /** Код строки формы № 1-Б ("010", "016", "100", "200", "300", "400", "500") или служебный ключ. */
  code: string;
  label: string;
  kind: BalanceRowKind;
  /** Суммы на каждую дату из `BalanceReport.dates` (у заголовков разделов — null). */
  values: Array<number | null>;
  /** Доля от валюты баланса на последнюю дату (0..1), если применимо. */
  share?: number | null;
  /** true, если статья пустая на все даты (скрывается по умолчанию в таблице). */
  isEmpty?: boolean;
  /** Ключ в `BalanceReport.breakdowns`, если у строки есть расшифровка. */
  breakdownKey?: string;
}

export interface BalanceReport {
  /** Стабильный ключ компании в книге (совпадает с `OpiuReport.id`, например "alpha", "beta"). */
  id: string;
  /** Имя листа баланса в книге. */
  sheetName: string;
  /** Наименование организации из шапки листа баланса. */
  organization?: string;
  /** Единица измерения ("тенге"). */
  unitLabel?: string;
  /** Подпись последней даты баланса (например "30.11.2026"). */
  asOfLabel: string;
  /** Столбцы дат баланса по возрастанию. */
  dates: BalanceDateColumn[];
  /** Строки баланса (Активы, Обязательства и капитал) в порядке формы № 1-Б. */
  rows: BalanceRow[];
  /** Расшифровки строк баланса, индексированные по `breakdownKey`. */
  breakdowns: Record<string, BalanceBreakdownSection>;
  /** true, если на все даты Активы = Обязательства + Капитал. */
  isBalanced: boolean;
  /** Предупреждения сверки (без названий компаний/контрагентов и сумм). */
  warnings: string[];
}
