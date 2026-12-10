import { buildDocTag } from "./config.js";
import type {
  ApplyPlanOptions,
  CatalogDocumentSummary,
  CatalogGateway,
  PlannedDocLine,
  StockSyncApplyResult,
  StockSyncConfig,
  StockSyncPlan,
  StockSyncWarning
} from "./types.js";

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function findDocumentByTag(
  docs: readonly CatalogDocumentSummary[],
  docType: "S" | "D",
  tag: string
): CatalogDocumentSummary | undefined {
  return docs.find((d) => d.docType === docType && (d.commentary.includes(tag) || d.title.includes(tag)));
}

async function processDocumentChunks(
  docType: "S" | "D",
  lines: readonly PlannedDocLine[],
  plan: StockSyncPlan,
  gateway: CatalogGateway,
  config: StockSyncConfig,
  responsibleId: number,
  storeIdMap: ReadonlyMap<string, number>,
  productIdMap: ReadonlyMap<string, number>,
  recentDocs: readonly CatalogDocumentSummary[],
  warnings: StockSyncWarning[]
): Promise<{ docIds: number[]; skippedTags: string[] }> {
  if (lines.length === 0) return { docIds: [], skippedTags: [] };

  const chunks = chunkArray(lines, config.documentChunkSize);
  const docIds: number[] = [];
  const skippedTags: string[] = [];

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const tag = buildDocTag(plan.idempotencyKey, docType, i + 1);
    const existing = findDocumentByTag(recentDocs, docType, tag);

    if (existing && existing.status === "Y") {
      skippedTags.push(tag);
      warnings.push({
        code: "duplicate_document_key",
        message: `Документ ${docType} с ключом ${tag} уже проведён (id=${existing.id}) — повторное создание пропущено.`
      });
      continue;
    }

    let docId: number;
    const existingLineKeys = new Set<string>();

    if (existing && existing.status !== "Y") {
      // Допроводим незавершённый черновик с прошлого сбоя (S10) без дублирования строк.
      docId = existing.id;
      const existingElements = await gateway.listDocumentElements(docId);
      for (const el of existingElements) {
        const sId = docType === "S" ? el.storeTo : el.storeFrom;
        existingLineKeys.add(`${el.elementId}@@${sId ?? 0}`);
      }
    } else {
      const label = docType === "S" ? "Оприходование 1С" : "Списание 1С";
      docId = await gateway.createDocument({
        docType,
        title: `${label} (${plan.stats.dataDate}) #${i + 1}`,
        commentary: `Автосинк остатков пульта [${tag}]`,
        currency: config.currency,
        responsibleId
      });
    }

    for (const line of chunk) {
      const elementId = line.productId ?? productIdMap.get(line.skuKey);
      const storeId = line.storeId ?? storeIdMap.get(line.storeKey);
      if (!elementId || !storeId) {
        throw new Error(`Не удалось сопоставить elementId/storeId для строки ${line.skuKey}`);
      }
      const lineKey = `${elementId}@@${storeId}`;
      if (existingLineKeys.has(lineKey)) continue;

      await gateway.addDocumentElement({
        docId,
        elementId,
        amount: line.amount,
        ...(docType === "S" ? { storeTo: storeId } : { storeFrom: storeId }),
        ...(docType === "S" && line.purchasingPrice !== undefined ? { purchasingPrice: line.purchasingPrice } : {})
      });
    }

    await gateway.conductDocument(docId);
    docIds.push(docId);
  }

  return { docIds, skippedTags };
}

export async function applyStockSyncPlan(
  plan: StockSyncPlan,
  gateway: CatalogGateway,
  config: StockSyncConfig,
  options: ApplyPlanOptions = {}
): Promise<StockSyncApplyResult> {
  const dryRun = options.dryRun ?? true;
  const warnings: StockSyncWarning[] = [...plan.warnings];

  if (plan.blocked || dryRun) {
    return {
      dryRun,
      executed: false,
      blocked: plan.blocked,
      blockReason: plan.blockReason,
      createdStoreIds: [],
      createdProductIds: [],
      renamedProductIds: [],
      receiptDocIds: [],
      writeOffDocIds: [],
      skippedDuplicateDocs: [],
      warnings,
      stats: plan.stats
    };
  }

  const freshState = await gateway.readState(config.catalogId);
  if (!freshState.inventoryModeEnabled) {
    throw new Error("Складской учёт в Bitrix24 выключен (catalog.document.mode.status !== 'Y'). Выполнение остановлено.");
  }

  const storeIdMap = new Map<string, number>(Object.entries(plan.resolvedStoreIds));
  const createdStoreIds: number[] = [];
  for (const s of plan.storesToCreate) {
    const id = await gateway.createStore({ title: s.title, xmlId: s.xmlId });
    storeIdMap.set(s.storeKey, id);
    createdStoreIds.push(id);
  }

  const productIdMap = new Map<string, number>(Object.entries(plan.resolvedProductIds));
  const createdProductIds: number[] = [];
  if (plan.productsToCreate.length > 0) {
    const sectionId = await gateway.ensureSection(config.catalogId, config.defaultSectionName);
    for (const p of plan.productsToCreate) {
      const id = await gateway.createProduct({
        iblockId: config.catalogId,
        name: p.name,
        xmlId: p.xmlId,
        measure: p.measureId,
        sectionId,
        ...(p.purchasingPrice !== undefined
          ? { purchasingPrice: p.purchasingPrice, purchasingCurrency: config.currency }
          : {})
      });
      productIdMap.set(p.skuKey, id);
      createdProductIds.push(id);
    }
  }

  const renamedProductIds: number[] = [];
  for (const r of plan.productsToRename) {
    await gateway.renameProduct(r.productId, r.newName);
    renamedProductIds.push(r.productId);
  }

  const responsibleId = options.responsibleId ?? config.responsibleUserId;
  const receipts = await processDocumentChunks(
    "S",
    plan.receiptLines,
    plan,
    gateway,
    config,
    responsibleId,
    storeIdMap,
    productIdMap,
    freshState.recentDocuments,
    warnings
  );
  const writeOffs = await processDocumentChunks(
    "D",
    plan.writeOffLines,
    plan,
    gateway,
    config,
    responsibleId,
    storeIdMap,
    productIdMap,
    freshState.recentDocuments,
    warnings
  );

  return {
    dryRun: false,
    executed: true,
    blocked: false,
    createdStoreIds,
    createdProductIds,
    renamedProductIds,
    receiptDocIds: receipts.docIds,
    writeOffDocIds: writeOffs.docIds,
    skippedDuplicateDocs: [...receipts.skippedTags, ...writeOffs.skippedTags],
    warnings,
    stats: plan.stats
  };
}
