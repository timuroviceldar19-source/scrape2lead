// Доменная модель синхронизации остатков 1С (из Excel пульта) в Складской учёт Bitrix24.
// Все структуры неизменяемые; реальные названия компаний, товаров и сумм в код и публичные логи не пишутся.

export interface StockSyncConfig {
  readonly catalogId: number;
  readonly currency: string;
  readonly defaultSectionName: string;
  readonly allowedWarehouses: readonly string[];
  readonly excludedAccounts: readonly string[];
  /** По умолчанию false: себестоимость из 1С не пишется в карточку товара. */
  readonly syncPurchasingPrice: boolean;
  /** Предохранитель от порчи склада: если доля исчезнувших позиций выше порога — стоп без списания. */
  readonly maxDropRatio: number;
  readonly responsibleUserId: number;
  readonly documentChunkSize: number;
}

export interface ExtractedStockRow {
  readonly company: string;
  readonly warehouse: string;
  readonly name: string;
  readonly code1c: string;
  readonly account: string;
  readonly unit: string;
  readonly unitCost: number;
  readonly endQty: number;
  readonly endSum: number;
}

export interface ExtractedStockSnapshot {
  readonly sourceFileId: string;
  readonly dataDate: string;
  readonly companiesCount: number;
  readonly rawRowCount: number;
  readonly filteredRows: readonly ExtractedStockRow[];
  readonly skippedByWarehouse: number;
  readonly skippedByAccount: number;
  readonly sheetWarnings: readonly string[];
}

export interface CatalogStore {
  readonly id: number;
  readonly title: string;
  readonly active: boolean;
  readonly xmlId: string | null;
}

export interface CatalogMeasure {
  readonly id: number;
  readonly symbol: string;
  readonly title: string;
  readonly isDefault: boolean;
}

export interface CatalogProduct {
  readonly id: number;
  readonly iblockId: number;
  readonly name: string;
  readonly active: boolean;
  readonly xmlId: string | null;
  readonly measure: number | null;
  readonly price: number | null;
  readonly purchasingPrice: number | null;
  readonly sectionId: number | null;
  /** Тип товара в Bitrix24: 1 = простой, 3 = товар с торговыми предложениями (SKU parent), 4 = вариация. */
  readonly productType?: number;
  /** ID элемента, по которому Bitrix24 ведёт складской учёт (для type=3 это ID вариации type=4 из инфоблока предложений). */
  readonly stockElementId?: number;
}

export interface CatalogStoreProduct {
  readonly id: number;
  readonly productId: number;
  readonly storeId: number;
  readonly amount: number;
  readonly quantityReserved: number;
}

export interface CatalogDocumentSummary {
  readonly id: number;
  readonly docType: "S" | "D" | string;
  readonly status: "N" | "Y" | "C" | string;
  readonly title: string;
  readonly commentary: string;
}

export interface CatalogSnapshotState {
  readonly inventoryModeEnabled: boolean;
  readonly stores: readonly CatalogStore[];
  readonly measures: readonly CatalogMeasure[];
  readonly products: readonly CatalogProduct[];
  readonly storeProducts: readonly CatalogStoreProduct[];
  readonly recentDocuments: readonly CatalogDocumentSummary[];
}

export type StockSyncWarningCode =
  | "empty_source"
  | "large_drop_guard"
  | "ambiguous_catalog_match"
  | "reserved_exceeds_target"
  | "missing_measure_fallback"
  | "duplicate_document_key"
  | "sheet_warning";

export interface StockSyncWarning {
  readonly code: StockSyncWarningCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number>>;
}

export interface PlannedStoreCreate {
  readonly storeKey: string;
  readonly title: string;
  readonly xmlId: string;
}

export interface PlannedProductCreate {
  readonly skuKey: string;
  readonly name: string;
  readonly xmlId: string;
  readonly measureId: number;
  readonly purchasingPrice?: number;
}

export interface PlannedProductRename {
  readonly skuKey: string;
  readonly productId: number;
  readonly newName: string;
}

export interface PlannedDocLine {
  readonly skuKey: string;
  readonly productId: number | null;
  readonly storeKey: string;
  readonly storeId: number | null;
  readonly amount: number;
  readonly purchasingPrice?: number;
}

export interface StockSyncPlanStats {
  readonly sourceFileId: string;
  readonly dataDate: string;
  readonly companiesCount: number;
  readonly rawRowCount: number;
  readonly eligibleRowCount: number;
  readonly skippedByWarehouse: number;
  readonly skippedByAccount: number;
  readonly managedStoreCount: number;
  readonly storesToCreateCount: number;
  readonly matchedProductsCount: number;
  readonly productsToCreateCount: number;
  readonly productsToRenameCount: number;
  readonly ambiguousMatchesCount: number;
  readonly receiptLinesCount: number;
  readonly receiptQtyTotal: number;
  readonly writeOffLinesCount: number;
  readonly writeOffQtyTotal: number;
  readonly reservedClampedCount: number;
  readonly unchangedPairsCount: number;
}

export interface StockSyncPlan {
  readonly blocked: boolean;
  readonly blockReason?: StockSyncWarningCode;
  readonly idempotencyKey: string;
  readonly managedStoreKeys: readonly string[];
  readonly resolvedStoreIds: Readonly<Record<string, number>>;
  readonly storesToCreate: readonly PlannedStoreCreate[];
  readonly resolvedProductIds: Readonly<Record<string, number>>;
  readonly productsToCreate: readonly PlannedProductCreate[];
  readonly productsToRename: readonly PlannedProductRename[];
  readonly receiptLines: readonly PlannedDocLine[];
  readonly writeOffLines: readonly PlannedDocLine[];
  readonly warnings: readonly StockSyncWarning[];
  readonly stats: StockSyncPlanStats;
}

export interface ReconcileOptions {
  readonly allowLargeDrop?: boolean;
}

export interface CreateDocumentInput {
  readonly docType: "S" | "D";
  readonly title: string;
  readonly commentary: string;
  readonly currency: string;
  readonly responsibleId: number;
}

export interface CreateDocumentElementInput {
  readonly docId: number;
  readonly elementId: number;
  readonly amount: number;
  readonly storeTo?: number;
  readonly storeFrom?: number;
  readonly purchasingPrice?: number;
}

export interface CreateProductInput {
  readonly iblockId: number;
  readonly name: string;
  readonly xmlId: string;
  readonly measure: number;
  readonly sectionId?: number;
  readonly purchasingPrice?: number;
  readonly purchasingCurrency?: string;
}

/**
 * Граница взаимодействия с Bitrix24 Catalog API.
 * Реализуется как боевым BitrixCatalogGateway, так и локальным Digital Twin в тестах.
 */
export interface CatalogGateway {
  readState(catalogId: number): Promise<CatalogSnapshotState>;
  ensureSection(catalogId: number, sectionName: string): Promise<number>;
  createStore(input: { title: string; xmlId: string }): Promise<number>;
  createProduct(input: CreateProductInput): Promise<number>;
  renameProduct(productId: number, name: string): Promise<void>;
  createDocument(input: CreateDocumentInput): Promise<number>;
  listDocumentElements(docId: number): Promise<readonly { id: number; elementId: number; storeTo?: number; storeFrom?: number; amount: number }[]>;
  addDocumentElement(input: CreateDocumentElementInput): Promise<number>;
  conductDocument(docId: number): Promise<void>;
}

export interface ApplyPlanOptions {
  readonly dryRun?: boolean;
  readonly responsibleId?: number;
}

export interface StockSyncApplyResult {
  readonly dryRun: boolean;
  readonly executed: boolean;
  readonly blocked: boolean;
  readonly blockReason?: StockSyncWarningCode;
  readonly createdStoreIds: readonly number[];
  readonly createdProductIds: readonly number[];
  readonly renamedProductIds: readonly number[];
  readonly receiptDocIds: readonly number[];
  readonly writeOffDocIds: readonly number[];
  readonly skippedDuplicateDocs: readonly string[];
  readonly warnings: readonly StockSyncWarning[];
  readonly stats: StockSyncPlanStats;
}
