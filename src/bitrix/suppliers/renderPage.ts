import fs from "node:fs";
import type { SuppliersCatalogPayload, UsdKztRateSource } from "./types.js";

const suppliersHtml = fs.readFileSync(new URL("./page/suppliers.html", import.meta.url), "utf8");
const suppliersCss = fs.readFileSync(new URL("./page/suppliers.css", import.meta.url), "utf8");
const suppliersClientJs = fs.readFileSync(new URL("./page/suppliers.client.js", import.meta.url), "utf8");

export interface SuppliersPageMeta {
  readonly generatedAt: string;
  readonly asOfDate: string;
  readonly usdKztRate: number;
  readonly usdKztRateSource?: UsdKztRateSource;
  readonly usdKztRateSourceLabel?: string;
  readonly usdKztRateAsOf?: string;
  readonly portal?: string;
  readonly totalOffers: number;
  readonly countsByCategory: SuppliersCatalogPayload["countsByCategory"];
  readonly feeds: SuppliersCatalogPayload["feeds"];
}

function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const PLACEHOLDER_RE = /\/\*__CSS__\*\/|__META__|\/\*__CLIENT_JS__\*\//g;

/** Рендерит легкую HTML-оболочку страницы «Поставщики» (сами офферы загружаются из ./suppliers.json). */
export function renderSuppliersHtml(payload: SuppliersCatalogPayload): string {
  const meta: SuppliersPageMeta = {
    generatedAt: payload.generatedAt,
    asOfDate: payload.asOfDate,
    usdKztRate: payload.usdKztRate,
    ...(payload.usdKztRateSource ? { usdKztRateSource: payload.usdKztRateSource } : {}),
    ...(payload.usdKztRateSourceLabel ? { usdKztRateSourceLabel: payload.usdKztRateSourceLabel } : {}),
    ...(payload.usdKztRateAsOf ? { usdKztRateAsOf: payload.usdKztRateAsOf } : {}),
    ...(payload.portal ? { portal: payload.portal } : {}),
    totalOffers: payload.totalOffers,
    countsByCategory: payload.countsByCategory,
    feeds: payload.feeds
  };

  const replacements: Record<string, string> = {
    "/*__CSS__*/": suppliersCss,
    "__META__": safeJson(meta),
    "/*__CLIENT_JS__*/": suppliersClientJs
  };

  return suppliersHtml.replace(PLACEHOLDER_RE, (match) => replacements[match] ?? match);
}
