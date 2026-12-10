import {
  buildCodeXmlId,
  buildStoreKey,
  buildStoreTitle,
  buildStoreXmlId,
  normalizeNameKey
} from "./config.js";
import type {
  CatalogMeasure,
  CatalogProduct,
  CatalogSnapshotState,
  CatalogStore,
  ExtractedStockRow,
  ExtractedStockSnapshot,
  PlannedDocLine,
  PlannedProductCreate,
  PlannedProductRename,
  PlannedStoreCreate,
  ReconcileOptions,
  StockSyncConfig,
  StockSyncPlan,
  StockSyncWarning
} from "./types.js";

function resolveMeasureId(
  unit: string,
  measures: readonly CatalogMeasure[],
  warnings: StockSyncWarning[],
  warnedUnits: Set<string>
): number {
  const key = normalizeNameKey(unit || "шт");
  const exact = measures.find(
    (m) => normalizeNameKey(m.symbol) === key || normalizeNameKey(m.title) === key
  );
  if (exact) return exact.id;

  const fallback = measures.find((m) => m.isDefault) ?? measures[0];
  if (fallback) {
    if (!warnedUnits.has(key)) {
      warnedUnits.add(key);
      warnings.push({
        code: "missing_measure_fallback",
        message: `Единица измерения «${unit}» не найдена в Bitrix24, использована единица по умолчанию (id=${fallback.id}).`
      });
    }
    return fallback.id;
  }
  return 9;
}

function buildBlockedPlan(
  snapshot: ExtractedStockSnapshot,
  idempotencyKey: string,
  reason: "empty_source" | "large_drop_guard",
  warnings: readonly StockSyncWarning[]
): StockSyncPlan {
  return {
    blocked: true,
    blockReason: reason,
    idempotencyKey,
    managedStoreKeys: [],
    resolvedStoreIds: {},
    storesToCreate: [],
    resolvedProductIds: {},
    productsToCreate: [],
    productsToRename: [],
    receiptLines: [],
    writeOffLines: [],
    warnings,
    stats: {
      sourceFileId: snapshot.sourceFileId,
      dataDate: snapshot.dataDate,
      companiesCount: snapshot.companiesCount,
      rawRowCount: snapshot.rawRowCount,
      eligibleRowCount: snapshot.filteredRows.length,
      skippedByWarehouse: snapshot.skippedByWarehouse,
      skippedByAccount: snapshot.skippedByAccount,
      managedStoreCount: 0,
      storesToCreateCount: 0,
      matchedProductsCount: 0,
      productsToCreateCount: 0,
      productsToRenameCount: 0,
      ambiguousMatchesCount: 0,
      receiptLinesCount: 0,
      receiptQtyTotal: 0,
      writeOffLinesCount: 0,
      writeOffQtyTotal: 0,
      reservedClampedCount: 0,
      unchangedPairsCount: 0
    }
  };
}

interface CatalogIndex {
  readonly byXmlId: ReadonlyMap<string, CatalogProduct>;
  readonly byNormName: ReadonlyMap<string, readonly CatalogProduct[]>;
}

function indexCatalogProducts(products: readonly CatalogProduct[]): CatalogIndex {
  const byXmlId = new Map<string, CatalogProduct>();
  const byNormName = new Map<string, CatalogProduct[]>();
  for (const p of products) {
    if (p.xmlId) byXmlId.set(p.xmlId, p);
    const nk = normalizeNameKey(p.name);
    if (!nk) continue;
    const list = byNormName.get(nk);
    if (list) list.push(p);
    else byNormName.set(nk, [p]);
  }
  return { byXmlId, byNormName };
}

function resolveStores(
  rows: readonly ExtractedStockRow[],
  existingStores: readonly CatalogStore[]
): {
  managedStoreKeys: string[];
  resolvedStoreIds: Record<string, number>;
  storesToCreate: PlannedStoreCreate[];
  managedStoreIdToKey: Map<number, string>;
} {
  const byXmlId = new Map<string, CatalogStore>();
  const byNormTitle = new Map<string, CatalogStore>();
  for (const s of existingStores) {
    if (s.xmlId) byXmlId.set(s.xmlId, s);
    byNormTitle.set(normalizeNameKey(s.title), s);
  }

  const managedKeysSet = new Set<string>();
  const resolvedStoreIds: Record<string, number> = {};
  const storesToCreate: PlannedStoreCreate[] = [];
  const managedStoreIdToKey = new Map<number, string>();

  // Все ранее созданные нашим синком склады тоже считаются управляемыми
  for (const s of existingStores) {
    if (s.xmlId && s.xmlId.startsWith("pult-stock:store:")) {
      managedKeysSet.add(s.xmlId);
      resolvedStoreIds[s.xmlId] = s.id;
      managedStoreIdToKey.set(s.id, s.xmlId);
    }
  }

  for (const row of rows) {
    const storeKey = buildStoreKey(row.company, row.warehouse);
    if (managedKeysSet.has(storeKey)) continue;
    managedKeysSet.add(storeKey);

    const title = buildStoreTitle(row.company, row.warehouse);
    const xmlId = buildStoreXmlId(row.company, row.warehouse);
    const existing = byXmlId.get(xmlId) ?? byNormTitle.get(normalizeNameKey(title));
    if (existing) {
      resolvedStoreIds[storeKey] = existing.id;
      managedStoreIdToKey.set(existing.id, storeKey);
    } else {
      storesToCreate.push({ storeKey, title, xmlId });
    }
  }

  return {
    managedStoreKeys: [...managedKeysSet].sort(),
    resolvedStoreIds,
    storesToCreate,
    managedStoreIdToKey
  };
}

interface SkuResolution {
  readonly skuKey: string;
  readonly existingProduct: CatalogProduct | null;
  readonly ambiguous: boolean;
  readonly xmlIdForCreate: string;
  readonly row: ExtractedStockRow;
}

function resolveRowSku(row: ExtractedStockRow, index: CatalogIndex): SkuResolution {
  const codeXmlId = row.code1c ? buildCodeXmlId(row.company, row.code1c) : "";
  if (codeXmlId) {
    const byCode = index.byXmlId.get(codeXmlId);
    if (byCode) {
      return { skuKey: `b24:${byCode.id}`, existingProduct: byCode, ambiguous: false, xmlIdForCreate: codeXmlId, row };
    }
  }

  const normName = normalizeNameKey(row.name);
  const nameHits = index.byNormName.get(normName) ?? [];
  if (nameHits.length === 1) {
    const match = nameHits[0];
    return {
      skuKey: `b24:${match.id}`,
      existingProduct: match,
      ambiguous: false,
      xmlIdForCreate: codeXmlId || `pult-stock:name:${normName.slice(0, 40)}`,
      row
    };
  }
  if (nameHits.length > 1) {
    return {
      skuKey: `ambiguous:${normName}`,
      existingProduct: null,
      ambiguous: true,
      xmlIdForCreate: codeXmlId,
      row
    };
  }

  // Новый товар: если позиция одинаковая в двух компаниях, объединяем в одну карточку по normName,
  // но в xmlId кладём код первой компании для отслеживания переименований.
  const newKey = codeXmlId ? `new:${normName}` : `new:${normName}`;
  const xmlIdForCreate = codeXmlId || `pult-stock:name:${normName.slice(0, 64)}`;
  return { skuKey: newKey, existingProduct: null, ambiguous: false, xmlIdForCreate, row };
}

export function buildStockSyncPlan(
  snapshot: ExtractedStockSnapshot,
  state: CatalogSnapshotState,
  config: StockSyncConfig,
  options: ReconcileOptions = {}
): StockSyncPlan {
  const idempotencyKey = `pult-stock:${snapshot.sourceFileId}:${snapshot.dataDate}`;
  const warnings: StockSyncWarning[] = snapshot.sheetWarnings.map((m) => ({
    code: "sheet_warning",
    message: m
  }));

  const positiveRows = snapshot.filteredRows.filter((r) => r.endQty > 0);
  if (snapshot.filteredRows.length === 0 || positiveRows.length === 0) {
    warnings.push({
      code: "empty_source",
      message: "В выгрузке Excel не найдено ни одной валидной позиции с положительным остатком на разрешённых складах. Синхронизация остановлена (fail-closed)."
    });
    return buildBlockedPlan(snapshot, idempotencyKey, "empty_source", warnings);
  }

  const { managedStoreKeys, resolvedStoreIds, storesToCreate, managedStoreIdToKey } = resolveStores(
    snapshot.filteredRows,
    state.stores
  );

  // Предохранитель large_drop_guard: сравниваем число положительных пар (товар, склад) в управляемых складах
  const managedExistingPositive = state.storeProducts.filter(
    (sp) => managedStoreIdToKey.has(sp.storeId) && sp.amount > 0
  );
  const catalogIndex = indexCatalogProducts(state.products);
  const warnedUnits = new Set<string>();

  const resolvedProductIds: Record<string, number> = {};
  const productsToCreateMap = new Map<string, PlannedProductCreate>();
  const productsToRenameMap = new Map<number, PlannedProductRename>();
  const ambiguousWarned = new Set<string>();
  const targetByPair = new Map<string, { skuKey: string; productId: number | null; storeKey: string; storeId: number | null; qty: number; unitCost: number }>();

  for (const row of snapshot.filteredRows) {
    const res = resolveRowSku(row, catalogIndex);
    if (res.ambiguous) {
      if (!ambiguousWarned.has(res.skuKey)) {
        ambiguousWarned.add(res.skuKey);
        warnings.push({
          code: "ambiguous_catalog_match",
          message: "Найдено несколько карточек с одинаковым названием в каталоге Bitrix24 — позиция пропущена во избежание дублей."
        });
      }
      continue;
    }

    const storeKey = buildStoreKey(row.company, row.warehouse);
    const storeId = resolvedStoreIds[storeKey] ?? null;

    if (res.existingProduct) {
      const stockElementId = res.existingProduct.stockElementId ?? res.existingProduct.id;
      resolvedProductIds[res.skuKey] = stockElementId;
      // Переименование в 1С при том же 1С-коде (S8)
      if (
        res.existingProduct.xmlId?.startsWith("pult-stock:code:") &&
        normalizeNameKey(res.existingProduct.name) !== normalizeNameKey(row.name) &&
        !productsToRenameMap.has(res.existingProduct.id)
      ) {
        productsToRenameMap.set(res.existingProduct.id, {
          skuKey: res.skuKey,
          productId: res.existingProduct.id,
          newName: row.name
        });
      }
    } else if (row.endQty > 0 && !productsToCreateMap.has(res.skuKey)) {
      const measureId = resolveMeasureId(row.unit, state.measures, warnings, warnedUnits);
      productsToCreateMap.set(res.skuKey, {
        skuKey: res.skuKey,
        name: row.name,
        xmlId: res.xmlIdForCreate,
        measureId,
        ...(config.syncPurchasingPrice && row.unitCost > 0 ? { purchasingPrice: row.unitCost } : {})
      });
    }

    // Если товара ещё нет в Bitrix и его остаток 0 — карточку создавать не нужно
    if (!res.existingProduct && row.endQty <= 0) continue;

    const effectiveProductId = res.existingProduct
      ? (res.existingProduct.stockElementId ?? res.existingProduct.id)
      : null;

    const pairKey = `${res.skuKey}@@${storeKey}`;
    const prev = targetByPair.get(pairKey);
    if (prev) {
      targetByPair.set(pairKey, { ...prev, qty: Math.round((prev.qty + row.endQty) * 1000) / 1000 });
    } else {
      targetByPair.set(pairKey, {
        skuKey: res.skuKey,
        productId: effectiveProductId,
        storeKey,
        storeId,
        qty: row.endQty,
        unitCost: row.unitCost
      });
    }
  }

  const newPositivePairsCount = [...targetByPair.values()].filter((x) => x.qty > 0).length;
  if (!options.allowLargeDrop && managedExistingPositive.length > 0) {
    const dropRatio = (managedExistingPositive.length - newPositivePairsCount) / managedExistingPositive.length;
    if (dropRatio > config.maxDropRatio) {
      warnings.push({
        code: "large_drop_guard",
        message: `Число позиций с остатком упало с ${managedExistingPositive.length} до ${newPositivePairsCount} (${Math.round(dropRatio * 100)}% > порога ${Math.round(config.maxDropRatio * 100)}%). Используйте --allow-large-drop для подтверждения.`,
        details: { previous: managedExistingPositive.length, next: newPositivePairsCount }
      });
      return buildBlockedPlan(snapshot, idempotencyKey, "large_drop_guard", warnings);
    }
  }

  // Индекс текущих остатков по паре (productId, storeId)
  const currentByProdStore = new Map<string, { amount: number; reserved: number }>();
  for (const sp of state.storeProducts) {
    if (!managedStoreIdToKey.has(sp.storeId)) continue;
    currentByProdStore.set(`${sp.productId}@@${sp.storeId}`, {
      amount: sp.amount,
      reserved: sp.quantityReserved
    });
  }

  const receiptLines: PlannedDocLine[] = [];
  const writeOffLines: PlannedDocLine[] = [];
  let unchangedPairsCount = 0;
  let reservedClampedCount = 0;
  const seenProdStore = new Set<string>();

  for (const entry of targetByPair.values()) {
    const prodStoreKey = entry.productId !== null && entry.storeId !== null
      ? `${entry.productId}@@${entry.storeId}`
      : null;
    if (prodStoreKey) seenProdStore.add(prodStoreKey);

    const cur = prodStoreKey ? currentByProdStore.get(prodStoreKey) : undefined;
    const currentQty = cur?.amount ?? 0;
    const reservedQty = cur?.reserved ?? 0;
    const delta = Math.round((entry.qty - currentQty) * 1000) / 1000;

    if (delta === 0) {
      unchangedPairsCount++;
      continue;
    }

    if (delta > 0) {
      receiptLines.push({
        skuKey: entry.skuKey,
        productId: entry.productId,
        storeKey: entry.storeKey,
        storeId: entry.storeId,
        amount: delta,
        ...(config.syncPurchasingPrice && entry.unitCost > 0 ? { purchasingPrice: entry.unitCost } : {})
      });
    } else {
      const targetAfterReserve = Math.max(entry.qty, reservedQty);
      if (entry.qty < reservedQty) {
        reservedClampedCount++;
        warnings.push({
          code: "reserved_exceeds_target",
          message: `Остаток по Excel (${entry.qty}) ниже активного резерва (${reservedQty}) — списание ограничено до резерва.`,
          details: { productId: entry.productId ?? 0, storeId: entry.storeId ?? 0, target: entry.qty, reserved: reservedQty }
        });
      }
      const safeWriteOff = Math.round((currentQty - targetAfterReserve) * 1000) / 1000;
      if (safeWriteOff > 0) {
        writeOffLines.push({
          skuKey: entry.skuKey,
          productId: entry.productId,
          storeKey: entry.storeKey,
          storeId: entry.storeId,
          amount: safeWriteOff
        });
      } else {
        unchangedPairsCount++;
      }
    }
  }

  // Позиции, которые были с остатком > 0 в управляемом складе, но исчезли из Excel -> списание D до 0 (или до резерва)
  for (const sp of managedExistingPositive) {
    const prodStoreKey = `${sp.productId}@@${sp.storeId}`;
    if (seenProdStore.has(prodStoreKey)) continue;
    const storeKey = managedStoreIdToKey.get(sp.storeId)!;
    const skuKey = `b24:${sp.productId}`;
    if (sp.quantityReserved > 0) {
      reservedClampedCount++;
      warnings.push({
        code: "reserved_exceeds_target",
        message: `Позиция исчезла из Excel, но в Bitrix24 зарезервировано ${sp.quantityReserved} — списание ограничено до резерва.`,
        details: { productId: sp.productId, storeId: sp.storeId, target: 0, reserved: sp.quantityReserved }
      });
    }
    const safeWriteOff = Math.round((sp.amount - sp.quantityReserved) * 1000) / 1000;
    if (safeWriteOff > 0) {
      writeOffLines.push({
        skuKey,
        productId: sp.productId,
        storeKey,
        storeId: sp.storeId,
        amount: safeWriteOff
      });
    }
  }

  const matchedProductsCount = Object.keys(resolvedProductIds).length;
  const productsToCreate = [...productsToCreateMap.values()];
  const productsToRename = [...productsToRenameMap.values()];

  return {
    blocked: false,
    idempotencyKey,
    managedStoreKeys,
    resolvedStoreIds,
    storesToCreate,
    resolvedProductIds,
    productsToCreate,
    productsToRename,
    receiptLines,
    writeOffLines,
    warnings,
    stats: {
      sourceFileId: snapshot.sourceFileId,
      dataDate: snapshot.dataDate,
      companiesCount: snapshot.companiesCount,
      rawRowCount: snapshot.rawRowCount,
      eligibleRowCount: snapshot.filteredRows.length,
      skippedByWarehouse: snapshot.skippedByWarehouse,
      skippedByAccount: snapshot.skippedByAccount,
      managedStoreCount: managedStoreKeys.length,
      storesToCreateCount: storesToCreate.length,
      matchedProductsCount,
      productsToCreateCount: productsToCreate.length,
      productsToRenameCount: productsToRename.length,
      ambiguousMatchesCount: ambiguousWarned.size,
      receiptLinesCount: receiptLines.length,
      receiptQtyTotal: Math.round(receiptLines.reduce((s, l) => s + l.amount, 0) * 1000) / 1000,
      writeOffLinesCount: writeOffLines.length,
      writeOffQtyTotal: Math.round(writeOffLines.reduce((s, l) => s + l.amount, 0) * 1000) / 1000,
      reservedClampedCount,
      unchangedPairsCount
    }
  };
}
