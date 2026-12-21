import { z } from "zod";

export type SupplierCategoryId =
  | "pc"
  | "monoblock"
  | "laptop"
  | "components"
  | "panel"
  | "printer";

export interface SupplierCategoryMeta {
  readonly id: SupplierCategoryId;
  readonly label: string;
}

export const SUPPLIER_CATEGORIES: readonly SupplierCategoryMeta[] = [
  { id: "pc", label: "ПК" },
  { id: "monoblock", label: "Моноблоки" },
  { id: "laptop", label: "Ноутбуки" },
  { id: "components", label: "Комплектующие" },
  { id: "panel", label: "Панели" },
  { id: "printer", label: "Принтеры" }
] as const;

export interface SupplierOffer {
  readonly id: string;
  readonly supplier: string;
  readonly supplierKey: string;
  readonly category: SupplierCategoryId;
  readonly sku: string;
  readonly name: string;
  readonly priceKzt: number;
  readonly originalPrice?: number;
  readonly originalCurrency?: "KZT" | "USD";
  readonly stockQty: number | null;
  readonly stockLabel: string;
  readonly warranty?: string;
  readonly sourceCategory?: string;
}

export interface SupplierFeedSummary {
  readonly supplier: string;
  readonly supplierKey: string;
  readonly fileName: string;
  readonly updatedAt: string;
  readonly offerCount: number;
  readonly skippedRows: number;
  readonly status: "ok" | "warning" | "error";
  readonly message?: string;
}

/** Откуда взят курс USD/KZT для пересчёта USD-прайсов. */
export type UsdKztRateSource = "supplier-pricelist" | "manual" | "default";

export interface SuppliersCatalogPayload {
  readonly generatedAt: string;
  readonly asOfDate: string;
  readonly usdKztRate: number;
  /** Источник курса: прайс поставщика (лист «Главная»), ручной параметр сборки или значение по умолчанию. */
  readonly usdKztRateSource?: UsdKztRateSource;
  /** Человекочитаемая подпись источника курса, например имя поставщика «VS Trade». */
  readonly usdKztRateSourceLabel?: string;
  /** Дата файла-источника курса (ISO). У курса нет собственной даты — это дата прайса на Диске. */
  readonly usdKztRateAsOf?: string;
  readonly portal?: string;
  readonly totalOffers: number;
  readonly countsByCategory: Record<SupplierCategoryId, number>;
  readonly feeds: readonly SupplierFeedSummary[];
  readonly offers: readonly SupplierOffer[];
}

export const AddToDealRowSchema = z.object({
  name: z.string().trim().min(1, "Укажите наименование товара").max(500),
  price: z.number().finite().positive("Цена продажи должна быть больше 0").max(1_000_000_000),
  quantity: z.number().finite().positive("Количество должно быть больше 0").max(100_000),
  sku: z.string().trim().max(120).optional(),
  supplier: z.string().trim().max(80).optional()
});

export const AddToDealRequestSchema = z.object({
  dealId: z.coerce.number().int().positive("Укажите корректный ID сделки"),
  rows: z.array(AddToDealRowSchema).min(1, "Добавьте хотя бы один товар").max(100)
});

export type AddToDealRequest = z.infer<typeof AddToDealRequestSchema>;
