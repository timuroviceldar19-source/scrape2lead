import type { PultGateConfig } from "../salesPult/gate/config.js";
import { verifyAccessJwt } from "../salesPult/gate/accessJwt.js";
import { AddToDealRequestSchema } from "./types.js";

export interface AddToDealDeps {
  readonly gateConfig: PultGateConfig | null;
  readonly webhookUrl?: string;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
}

const API_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "private, no-store",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff"
};

const PRESERVED_ROW_KEYS = [
  "PRODUCT_ID",
  "PRODUCT_NAME",
  "PRICE",
  "QUANTITY",
  "DISCOUNT_TYPE_ID",
  "DISCOUNT_RATE",
  "DISCOUNT_SUM",
  "TAX_RATE",
  "TAX_INCLUDED",
  "MEASURE_CODE",
  "MEASURE_NAME",
  "CUSTOMIZED",
  "SORT",
  "STORE_ID"
] as const;

function jsonResponse(status: number, body: Record<string, unknown>, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...API_HEADERS, ...extraHeaders }
  });
}

function tokenFromRequest(request: Request): string | null {
  const header = request.headers.get("cf-access-jwt-assertion");
  if (header) return header.trim();
  const cookie = request.headers.get("cookie") ?? "";
  const match = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return match ? match[1].trim() : null;
}

function sanitizeExistingRow(raw: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const key of PRESERVED_ROW_KEYS) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== "") {
      clean[key] = raw[key];
    }
  }
  return clean;
}

async function callBitrixWebhook<T>(
  fetchFn: typeof fetch,
  webhookUrl: string,
  method: string,
  payload: Record<string, unknown>
): Promise<T> {
  const base = webhookUrl.endsWith("/") ? webhookUrl : `${webhookUrl}/`;
  const res = await fetchFn(`${base}${method}.json`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  const text = await res.text();
  let parsed: { result?: T; error_description?: string; error?: string };
  try {
    parsed = JSON.parse(text) as { result?: T; error_description?: string; error?: string };
  } catch {
    throw new Error(`Bitrix24 ответил некорректно (HTTP ${res.status})`);
  }
  if (!res.ok || parsed.error) {
    throw new Error(parsed.error_description || parsed.error || `Ошибка Bitrix24 (HTTP ${res.status})`);
  }
  return parsed.result as T;
}

export async function handleAddProductsToDeal(request: Request, deps: AddToDealDeps): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse(405, { ok: false, error: "Метод не поддерживается" }, { allow: "POST" });
  }

  const fetchFn = deps.fetchFn ?? fetch;

  if (deps.gateConfig) {
    const token = tokenFromRequest(request);
    const who = token
      ? await verifyAccessJwt(token, {
          team: deps.gateConfig.team,
          aud: deps.gateConfig.aud,
          fetchFn,
          now: deps.now?.()
        })
      : null;
    if (!who) {
      return jsonResponse(403, { ok: false, error: "Нет доступа" });
    }
    const role = deps.gateConfig.users[who.email];
    if (!role) {
      return jsonResponse(403, { ok: false, error: "Вашей почты нет в списке доступа" });
    }
    if (role.kind === "tv") {
      return jsonResponse(403, { ok: false, error: "Роль ТВ не может изменять сделки" });
    }
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse(400, { ok: false, error: "Некорректный JSON в запросе" });
  }

  const validated = AddToDealRequestSchema.safeParse(rawBody);
  if (!validated.success) {
    const firstIssue = validated.error.issues[0]?.message ?? "Неверные данные запроса";
    return jsonResponse(400, { ok: false, error: firstIssue });
  }

  const webhookUrl = deps.webhookUrl?.trim();
  if (!webhookUrl) {
    return jsonResponse(503, {
      ok: false,
      error: "Вебхук Bitrix24 не настроен на сервере (BITRIX24_WEBHOOK_URL). Скопируйте список и вставьте вручную."
    });
  }

  const { dealId, rows } = validated.data;

  try {
    const existing = await callBitrixWebhook<Array<Record<string, unknown>>>(
      fetchFn,
      webhookUrl,
      "crm.deal.productrows.get",
      { id: dealId }
    );

    const preservedRows = Array.isArray(existing) ? existing.map(sanitizeExistingRow) : [];
    const appendedRows = rows.map((row) => ({
      PRODUCT_ID: 0,
      PRODUCT_NAME: row.name,
      PRICE: Math.round(row.price * 100) / 100,
      QUANTITY: row.quantity,
      TAX_RATE: 16,
      TAX_INCLUDED: "Y",
      MEASURE_NAME: "шт"
    }));

    const mergedRows = [...preservedRows, ...appendedRows];

    await callBitrixWebhook<boolean>(fetchFn, webhookUrl, "crm.deal.productrows.set", {
      id: dealId,
      rows: mergedRows
    });

    return jsonResponse(200, {
      ok: true,
      dealId,
      addedCount: appendedRows.length,
      totalRows: mergedRows.length
    });
  } catch (err) {
    return jsonResponse(502, {
      ok: false,
      error: (err as Error).message || "Не удалось добавить товары в сделку Bitrix24"
    });
  }
}
