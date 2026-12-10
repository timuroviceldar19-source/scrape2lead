import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { z } from "zod";
import { labelKey } from "../salesPult/finance/parseReport.js";
import type { StockSyncConfig } from "./types.js";

export const DEFAULT_STOCK_SYNC_CONFIG_PATH = "config/bitrix-stock-sync.json";

const StockSyncConfigSchema = z.object({
  catalogId: z.number().int().positive(),
  currency: z.string().min(3).max(5).default("KZT"),
  defaultSectionName: z.string().min(1).default("Склад 1С (автосинк)"),
  allowedWarehouses: z.array(z.string().min(1)).min(1),
  excludedAccounts: z.array(z.string().min(1)).default(["1311"]),
  syncPurchasingPrice: z.boolean().default(false),
  maxDropRatio: z.number().min(0).max(1).default(0.5),
  responsibleUserId: z.number().int().positive().default(1),
  documentChunkSize: z.number().int().min(1).max(1000).default(200)
});

export function parseStockSyncConfig(raw: unknown): StockSyncConfig {
  return StockSyncConfigSchema.parse(raw);
}

export function loadStockSyncConfig(configPath = DEFAULT_STOCK_SYNC_CONFIG_PATH): StockSyncConfig {
  const resolved = path.resolve(configPath);
  const raw = JSON.parse(fs.readFileSync(resolved, "utf8")) as unknown;
  return parseStockSyncConfig(raw);
}

export function normalizeNameKey(text: string): string {
  return String(text ?? "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeWarehouseKey(text: string): string {
  return labelKey(text);
}

export function shortHash(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex").slice(0, 12);
}

export function buildStoreTitle(company: string, warehouse: string): string {
  return `${company.trim()} — ${warehouse.trim()}`;
}

export function buildStoreXmlId(company: string, warehouse: string): string {
  const key = `${normalizeNameKey(company)}::${normalizeWarehouseKey(warehouse)}`;
  return `pult-stock:store:${shortHash(key)}`;
}

export function buildCodeXmlId(company: string, code1c: string): string {
  const cleanCode = code1c.replace(/\s+/g, "").trim();
  const compHash = shortHash(normalizeNameKey(company));
  return `pult-stock:code:${compHash}:${cleanCode}`;
}

export function buildStoreKey(company: string, warehouse: string): string {
  return buildStoreXmlId(company, warehouse);
}

export function buildDocTag(idempotencyKey: string, docType: "S" | "D", chunkIndex: number): string {
  return `${idempotencyKey}:${docType}:${chunkIndex}`;
}

/** Извлекает userId из URL вебхука Bitrix24 вида `.../rest/<userId>/<token>/`. */
export function extractWebhookUserId(webhookUrl: string): number | null {
  const match = /\/rest\/(\d+)\//i.exec(webhookUrl);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isInteger(id) && id > 0 ? id : null;
}
