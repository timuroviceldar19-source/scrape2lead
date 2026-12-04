// Типы «Отчёта о реализации товаров (услуг)» из 1С (два разреза: Клиент-ТМЦ и ТМЦ-Клиент).
// Названия организаций, контрагентов и товаров берутся из файла; в коде и тестах их нет.

import type { FinanceFileInfo } from "./types.js";

export type RealizationKind = "client-tmc" | "tmc-client";

export interface RealizationMetrics {
  /** Количество реализации. */
  qtySale: number;
  /** Количество возвратов (как в файле, обычно <= 0). */
  qtyReturn: number;
  /** Количество реализации (с возвратами). */
  qtyNet: number;
  /** Сумма реализации (с НДС). */
  sumSale: number;
  /** Сумма возвратов (обычно <= 0). */
  sumReturn: number;
  /** Сумма реализации (с возвратами, с НДС). */
  sumNet: number;
  /** Сумма акциза. */
  excise: number;
  /** Сумма НДС. */
  vat: number;
  /** Сумма без налогов (выручка без НДС). */
  sumNoTax: number;
  /** Стоимость (без НДС) — себестоимость, если колонка есть в файле. */
  cost?: number;
  /** Profit (сумма) — валовая прибыль, если колонка есть в файле. */
  profit?: number;
}

/** Узел 3-уровневого дерева реализации: Клиент -> Группа -> ТМЦ или Группа -> ТМЦ -> Клиент. */
export interface RealizationNode {
  name: string;
  metrics: RealizationMetrics;
  children?: RealizationNode[];
}

export interface RealizationReport {
  kind: RealizationKind;
  /** Имя листа в книге (если в одном файле несколько компаний). */
  sheetName?: string;
  organization?: string;
  /** Подпись периода из шапки («за Ноябрь 2026 г.» -> «Ноябрь 2026»; за несколько месяцев — «Январь–Ноябрь 2026»). */
  periodLabel?: string;
  /** Месяц «2026-02», если это отчёт одного месяца из файла за несколько месяцев. */
  month?: string;
  /** Отчёты по каждому месяцу, если файл за несколько месяцев (тот же разрез, без вложенных `periods`). */
  periods?: RealizationReport[];
  /** Есть ли в файле колонки себестоимости и прибыли. */
  hasProfit: boolean;
  /** Названия уровней иерархии (3 шт.). */
  levels: [string, string, string];
  /** Узлы верхнего уровня (уровень 0). */
  nodes: RealizationNode[];
  /** Итоги по всему отчёту. */
  totals: RealizationMetrics;
  /** true, если этот разрез построен автоматически из другого файла. */
  derived?: boolean;
  /** true, если в файле есть строка «Итого без ВГО» и внутригрупповые строки исключены. */
  excludesVgo?: boolean;
  warnings: string[];
}

export interface RealizationCompanyView {
  /** Стабильный ключ компании в списке. */
  id: string;
  /** Название компании для подписи и переключателя. */
  company: string;
  clientTmc?: RealizationReport;
  tmcClient?: RealizationReport;
}

export interface RealizationView {
  /** Основная (первая) компания — сохранено для обратной совместимости. */
  clientTmc?: RealizationReport;
  tmcClient?: RealizationReport;
  /** Все компании из книги (заполняется, когда в отчёте о реализации больше одной компании). */
  companies?: RealizationCompanyView[];
  files: Partial<Record<RealizationKind, FinanceFileInfo>>;
  notice?: string;
}
