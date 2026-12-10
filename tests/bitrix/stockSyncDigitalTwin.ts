// Digital Twin Universe (DTU) для Bitrix24 Catalog + Inventory Management API.
// Детерминированно имитирует склады, товары, остатки с резервами, проведение документов S/D,
// запрет списания ниже резерва и контролируемые сбои сети/лимитов (429/500/краш посередине).

import { BitrixApiError } from "../../src/bitrix/client.js";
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
} from "../../src/bitrix/stockSync/types.js";

export interface TwinDocumentElement {
  id: number;
  docId: number;
  elementId: number;
  amount: number;
  storeTo?: number;
  storeFrom?: number;
  purchasingPrice?: number;
}

export interface TwinDocument extends CatalogDocumentSummary {
  currency: string;
  responsibleId: number;
  elements: TwinDocumentElement[];
}

export interface DigitalTwinSeed {
  inventoryModeEnabled?: boolean;
  stores?: CatalogStore[];
  measures?: CatalogMeasure[];
  products?: CatalogProduct[];
  storeProducts?: CatalogStoreProduct[];
  documents?: TwinDocument[];
}

export interface FaultRule {
  method: "createDocument" | "addDocumentElement" | "conductDocument" | "createProduct";
  failOnCall: number;
  error: Error;
}

const DEFAULT_MEASURES: CatalogMeasure[] = [
  { id: 9, symbol: "шт", title: "Штука", isDefault: true },
  { id: 11, symbol: "Комплект", title: "Комплект", isDefault: false },
  { id: 23, symbol: "компл", title: "Комплект", isDefault: false },
  { id: 15, symbol: "Метр погонный", title: "Метр погонный", isDefault: false }
];

export class DigitalTwinCatalogGateway implements CatalogGateway {
  inventoryModeEnabled: boolean;
  stores: CatalogStore[];
  measures: CatalogMeasure[];
  products: CatalogProduct[];
  storeProducts: CatalogStoreProduct[];
  documents: TwinDocument[];
  sections: Array<{ id: number; catalogId: number; name: string }> = [];

  private nextStoreId = 100;
  private nextProductId = 20_000;
  private nextStoreProductId = 500;
  private nextDocId = 1000;
  private nextElementId = 5000;
  private nextSectionId = 300;
  private callCounts = new Map<string, number>();
  private faults: FaultRule[] = [];

  constructor(seed: DigitalTwinSeed = {}) {
    this.inventoryModeEnabled = seed.inventoryModeEnabled ?? true;
    this.stores = (seed.stores ?? [{ id: 1, title: "Склад", active: true, xmlId: null }]).map((s) => ({ ...s }));
    this.measures = (seed.measures ?? DEFAULT_MEASURES).map((m) => ({ ...m }));
    this.products = (seed.products ?? []).map((p) => ({ ...p }));
    this.storeProducts = (seed.storeProducts ?? []).map((sp) => ({ ...sp }));
    this.documents = (seed.documents ?? []).map((d) => ({ ...d, elements: d.elements.map((e) => ({ ...e })) }));
  }

  injectFault(rule: FaultRule): void {
    this.faults.push(rule);
  }

  private checkFault(method: FaultRule["method"]): void {
    const count = (this.callCounts.get(method) ?? 0) + 1;
    this.callCounts.set(method, count);
    const hit = this.faults.find((f) => f.method === method && f.failOnCall === count);
    if (hit) throw hit.error;
  }

  getStock(productId: number, storeId: number): number {
    return this.storeProducts.find((sp) => sp.productId === productId && sp.storeId === storeId)?.amount ?? 0;
  }

  getReserved(productId: number, storeId: number): number {
    return this.storeProducts.find((sp) => sp.productId === productId && sp.storeId === storeId)?.quantityReserved ?? 0;
  }

  async readState(catalogId: number): Promise<CatalogSnapshotState> {
    return {
      inventoryModeEnabled: this.inventoryModeEnabled,
      stores: this.stores.map((s) => ({ ...s })),
      measures: this.measures.map((m) => ({ ...m })),
      products: this.products.filter((p) => p.iblockId === catalogId).map((p) => ({ ...p })),
      storeProducts: this.storeProducts.map((sp) => ({ ...sp })),
      recentDocuments: this.documents.map((d) => ({
        id: d.id,
        docType: d.docType,
        status: d.status,
        title: d.title,
        commentary: d.commentary
      }))
    };
  }

  async ensureSection(catalogId: number, sectionName: string): Promise<number> {
    const found = this.sections.find((s) => s.catalogId === catalogId && s.name === sectionName);
    if (found) return found.id;
    const id = ++this.nextSectionId;
    this.sections.push({ id, catalogId, name: sectionName });
    return id;
  }

  async createStore(input: { title: string; xmlId: string }): Promise<number> {
    const id = ++this.nextStoreId;
    this.stores.push({ id, title: input.title, active: true, xmlId: input.xmlId });
    return id;
  }

  async createProduct(input: CreateProductInput): Promise<number> {
    this.checkFault("createProduct");
    const id = ++this.nextProductId;
    this.products.push({
      id,
      iblockId: input.iblockId,
      name: input.name,
      active: true,
      xmlId: input.xmlId,
      measure: input.measure,
      price: null,
      purchasingPrice: input.purchasingPrice ?? null,
      sectionId: input.sectionId ?? null
    });
    return id;
  }

  async renameProduct(productId: number, name: string): Promise<void> {
    const idx = this.products.findIndex((p) => p.id === productId);
    if (idx < 0) throw new BitrixApiError(`product ${productId} not found`, "NOT_FOUND", 404);
    this.products[idx] = { ...this.products[idx], name };
  }

  async createDocument(input: CreateDocumentInput): Promise<number> {
    this.checkFault("createDocument");
    if (!this.inventoryModeEnabled) {
      throw new BitrixApiError("Inventory management is disabled", "INVENTORY_DISABLED", 400);
    }
    const id = ++this.nextDocId;
    this.documents.push({
      id,
      docType: input.docType,
      status: "N",
      title: input.title,
      commentary: input.commentary,
      currency: input.currency,
      responsibleId: input.responsibleId,
      elements: []
    });
    return id;
  }

  async listDocumentElements(docId: number) {
    const doc = this.documents.find((d) => d.id === docId);
    if (!doc) throw new BitrixApiError(`doc ${docId} not found`, "NOT_FOUND", 404);
    return doc.elements.map((e) => ({
      id: e.id,
      elementId: e.elementId,
      storeTo: e.storeTo,
      storeFrom: e.storeFrom,
      amount: e.amount
    }));
  }

  async addDocumentElement(input: CreateDocumentElementInput): Promise<number> {
    this.checkFault("addDocumentElement");
    const doc = this.documents.find((d) => d.id === input.docId);
    if (!doc) throw new BitrixApiError(`doc ${input.docId} not found`, "NOT_FOUND", 404);
    if (doc.status === "Y") throw new BitrixApiError("Cannot edit conducted document", "ALREADY_CONDUCTED", 400);
    if (input.amount <= 0) throw new BitrixApiError("Amount must be positive", "INVALID_AMOUNT", 400);
    const id = ++this.nextElementId;
    doc.elements.push({ id, ...input });
    return id;
  }

  async conductDocument(docId: number): Promise<void> {
    this.checkFault("conductDocument");
    const docIdx = this.documents.findIndex((d) => d.id === docId);
    if (docIdx < 0) throw new BitrixApiError(`doc ${docId} not found`, "NOT_FOUND", 404);
    const doc = this.documents[docIdx];
    if (doc.status === "Y") return;
    if (!doc.elements.length) {
      throw new BitrixApiError("Cannot conduct empty document", "EMPTY_DOCUMENT", 400);
    }

    // Валидация типа товара: Bitrix24 запрещает проводить SKU-родителя (type=3) в документе —
    // в документ должна попадать вариация (type=4 / stockElementId) или простой товар (type=1).
    for (const el of doc.elements) {
      const parentMatch = this.products.find((p) => p.id === el.elementId && p.productType === 3);
      if (parentMatch) {
        throw new BitrixApiError(
          `Неверный тип товара #${el.elementId} (type=3) в документе складского учета`,
          "INVALID_PRODUCT_TYPE",
          400
        );
      }
    }

    // Валидация списания: Bitrix24 запрещает списывать ниже активного резерва или в минус.
    if (doc.docType === "D") {
      for (const el of doc.elements) {
        const storeId = el.storeFrom!;
        const current = this.getStock(el.elementId, storeId);
        const reserved = this.getReserved(el.elementId, storeId);
        const available = current - reserved;
        if (el.amount > available) {
          throw new BitrixApiError(
            `Cannot write off ${el.amount}: available=${available} (amount=${current}, reserved=${reserved})`,
            "INSUFFICIENT_AVAILABLE_STOCK",
            400
          );
        }
      }
    }

    for (const el of doc.elements) {
      const storeId = doc.docType === "S" ? el.storeTo! : el.storeFrom!;
      const delta = doc.docType === "S" ? el.amount : -el.amount;
      const existingIdx = this.storeProducts.findIndex(
        (sp) => sp.productId === el.elementId && sp.storeId === storeId
      );
      if (existingIdx >= 0) {
        const prev = this.storeProducts[existingIdx];
        this.storeProducts[existingIdx] = { ...prev, amount: prev.amount + delta };
      } else {
        this.storeProducts.push({
          id: ++this.nextStoreProductId,
          productId: el.elementId,
          storeId,
          amount: delta,
          quantityReserved: 0
        });
      }
    }
    this.documents[docIdx] = { ...doc, status: "Y" };
  }
}
