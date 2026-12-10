// Боевой адаптер CatalogGateway поверх Bitrix24 REST API (права catalog + crm).
// Использует batch для быстрой пагинации каталога и остатков, соблюдая лимит ~2 req/sec.

import { BitrixClient } from "../client.js";
import type {
  CatalogDocumentSummary,
  CatalogGateway,
  CatalogMeasure,
  CatalogProduct,
  CatalogSnapshotState,
  CatalogStore,
  CatalogStoreProduct,
  CreateDocumentElementInput,
  CreateDocumentInput,
  CreateProductInput
} from "./types.js";

const PAGE_SIZE = 50;
const BATCH_LIMIT = 50;

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export class BitrixCatalogGateway implements CatalogGateway {
  private readonly client: BitrixClient;

  constructor(webhookUrl: string, client?: BitrixClient) {
    this.client = client ?? new BitrixClient(webhookUrl);
  }

  private async listCatalogPaged<T>(
    method: string,
    resultKey: string,
    params: Record<string, unknown>
  ): Promise<T[]> {
    const out: T[] = [];
    for (let start = 0; ; start += PAGE_SIZE) {
      const res = (await this.client.call(method, { ...params, start })) as Record<string, unknown>;
      const batch = Array.isArray(res?.[resultKey]) ? (res[resultKey] as T[]) : [];
      out.push(...batch);
      if (batch.length < PAGE_SIZE) return out;
    }
  }

  private async listProductsBatched(catalogId: number): Promise<CatalogProduct[]> {
    // Читаем через crm.product.list пачками по 50 запросов в batch (~2500 товаров за 1 HTTP-вызов)
    // чтобы не тратить 80 отдельных вызовов и заодно видеть текущие PRICE (Cost-Leak Guard).
    const first = await this.client.call("crm.product.list", {
      filter: { CATALOG_ID: catalogId },
      select: ["ID", "NAME", "ACTIVE", "XML_ID", "MEASURE", "PRICE", "SECTION_ID"],
      start: 0
    });
    const firstRows = Array.isArray(first) ? (first as Record<string, unknown>[]) : [];
    const all: Record<string, unknown>[] = [...firstRows];

    if (firstRows.length === PAGE_SIZE) {
      let nextStart = PAGE_SIZE;
      while (true) {
        const cmd: Record<string, string> = {};
        const offsets: number[] = [];
        for (let i = 0; i < BATCH_LIMIT; i++) {
          const off = nextStart + i * PAGE_SIZE;
          offsets.push(off);
          cmd[`p${off}`] =
            `crm.product.list?start=${off}&filter[CATALOG_ID]=${catalogId}` +
            `&select[]=ID&select[]=NAME&select[]=ACTIVE&select[]=XML_ID&select[]=MEASURE&select[]=PRICE&select[]=SECTION_ID`;
        }
        const batchRes = (await this.client.call("batch", { halt: 0, cmd })) as Record<string, unknown>;
        const results = (batchRes?.result ?? {}) as Record<string, unknown>;
        let reachedEnd = false;
        for (const off of offsets) {
          const page = Array.isArray(results[`p${off}`]) ? (results[`p${off}`] as Record<string, unknown>[]) : [];
          all.push(...page);
          if (page.length < PAGE_SIZE) {
            reachedEnd = true;
            break;
          }
        }
        if (reachedEnd) break;
        nextStart += BATCH_LIMIT * PAGE_SIZE;
      }
    }

    return all.map((p) => ({
      id: Number(p.ID),
      iblockId: catalogId,
      name: String(p.NAME ?? ""),
      active: String(p.ACTIVE ?? "Y") === "Y",
      xmlId: p.XML_ID ? String(p.XML_ID) : null,
      measure: toNum(p.MEASURE),
      price: toNum(p.PRICE),
      purchasingPrice: null,
      sectionId: toNum(p.SECTION_ID)
    }));
  }

  async readState(catalogId: number): Promise<CatalogSnapshotState> {
    const mode = await this.client.call("catalog.document.mode.status");
    const inventoryModeEnabled = String(mode) === "Y";

    const rawStores = await this.listCatalogPaged<Record<string, unknown>>("catalog.store.list", "stores", {
      select: ["id", "title", "active", "xmlId"]
    });
    const stores: CatalogStore[] = rawStores.map((s) => ({
      id: Number(s.id),
      title: String(s.title ?? ""),
      active: String(s.active ?? "Y") === "Y",
      xmlId: s.xmlId ? String(s.xmlId) : null
    }));

    const rawMeasures = await this.listCatalogPaged<Record<string, unknown>>("catalog.measure.list", "measures", {});
    const measures: CatalogMeasure[] = rawMeasures.map((m) => ({
      id: Number(m.id),
      symbol: String(m.symbol ?? m.symbolIntl ?? ""),
      title: String(m.measureTitle ?? ""),
      isDefault: String(m.isDefault ?? "N") === "Y"
    }));

    const products = await this.listProductsBatched(catalogId);

    const rawStoreProducts = await this.listCatalogPaged<Record<string, unknown>>(
      "catalog.storeproduct.list",
      "storeProducts",
      { select: ["id", "productId", "storeId", "amount", "quantityReserved"] }
    );
    const storeProducts: CatalogStoreProduct[] = rawStoreProducts.map((sp) => ({
      id: Number(sp.id),
      productId: Number(sp.productId),
      storeId: Number(sp.storeId),
      amount: toNum(sp.amount) ?? 0,
      quantityReserved: toNum(sp.quantityReserved) ?? 0
    }));

    const rawDocsRes = (await this.client.call("catalog.document.list", {
      select: ["id", "docType", "status", "title", "commentary"],
      order: { id: "DESC" },
      start: 0
    })) as Record<string, unknown>;
    const rawDocs = Array.isArray(rawDocsRes?.documents) ? (rawDocsRes.documents as Record<string, unknown>[]) : [];
    const recentDocuments: CatalogDocumentSummary[] = rawDocs.map((d) => ({
      id: Number(d.id),
      docType: String(d.docType ?? ""),
      status: String(d.status ?? ""),
      title: String(d.title ?? ""),
      commentary: String(d.commentary ?? "")
    }));

    return { inventoryModeEnabled, stores, measures, products, storeProducts, recentDocuments };
  }

  async ensureSection(catalogId: number, sectionName: string): Promise<number> {
    const existing = await this.client.call("crm.productsection.list", {
      filter: { CATALOG_ID: catalogId, NAME: sectionName },
      select: ["ID", "NAME"]
    });
    const rows = Array.isArray(existing) ? (existing as Record<string, unknown>[]) : [];
    if (rows.length > 0) return Number(rows[0].ID);

    const created = await this.client.call("crm.productsection.add", {
      fields: { CATALOG_ID: catalogId, NAME: sectionName }
    });
    return Number(created);
  }

  async createStore(input: { title: string; xmlId: string }): Promise<number> {
    const res = (await this.client.call("catalog.store.add", {
      fields: {
        title: input.title,
        address: input.title,
        active: "Y",
        issuingCenter: "Y",
        xmlId: input.xmlId
      }
    })) as Record<string, unknown>;
    const store = (res?.store ?? res) as Record<string, unknown>;
    return Number(store.id ?? store);
  }

  async createProduct(input: CreateProductInput): Promise<number> {
    const fields: Record<string, unknown> = {
      iblockId: input.iblockId,
      name: input.name,
      xmlId: input.xmlId,
      measure: input.measure,
      active: "Y",
      ...(input.sectionId ? { iblockSectionId: input.sectionId } : {}),
      ...(input.purchasingPrice !== undefined
        ? { purchasingPrice: input.purchasingPrice, purchasingCurrency: input.purchasingCurrency ?? "KZT" }
        : {})
    };
    const res = (await this.client.call("catalog.product.add", { fields })) as Record<string, unknown>;
    const elem = (res?.element ?? res) as Record<string, unknown>;
    return Number(elem.id ?? elem);
  }

  async renameProduct(productId: number, name: string): Promise<void> {
    await this.client.call("catalog.product.update", {
      id: productId,
      fields: { name }
    });
  }

  async createDocument(input: CreateDocumentInput): Promise<number> {
    const res = (await this.client.call("catalog.document.add", {
      fields: {
        docType: input.docType,
        title: input.title,
        commentary: input.commentary,
        currency: input.currency,
        responsibleId: input.responsibleId
      }
    })) as Record<string, unknown>;
    const doc = (res?.document ?? res) as Record<string, unknown>;
    return Number(doc.id ?? doc);
  }

  async listDocumentElements(docId: number) {
    const rows = await this.listCatalogPaged<Record<string, unknown>>(
      "catalog.document.element.list",
      "documentElements",
      {
        select: ["id", "elementId", "storeTo", "storeFrom", "amount"],
        filter: { "=docId": docId }
      }
    );
    return rows.map((r) => ({
      id: Number(r.id),
      elementId: Number(r.elementId),
      storeTo: toNum(r.storeTo) ?? undefined,
      storeFrom: toNum(r.storeFrom) ?? undefined,
      amount: toNum(r.amount) ?? 0
    }));
  }

  async addDocumentElement(input: CreateDocumentElementInput): Promise<number> {
    const res = (await this.client.call("catalog.document.element.add", {
      fields: {
        docId: input.docId,
        elementId: input.elementId,
        amount: input.amount,
        ...(input.storeTo !== undefined ? { storeTo: input.storeTo } : {}),
        ...(input.storeFrom !== undefined ? { storeFrom: input.storeFrom } : {}),
        ...(input.purchasingPrice !== undefined ? { purchasingPrice: input.purchasingPrice } : {})
      }
    })) as Record<string, unknown>;
    const elem = (res?.documentElement ?? res) as Record<string, unknown>;
    return Number(elem.id ?? elem);
  }

  async conductDocument(docId: number): Promise<void> {
    await this.client.call("catalog.document.conduct", { id: docId });
  }
}
