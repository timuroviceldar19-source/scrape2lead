// Встраиваемая вкладка «Поставщики» внутри карточки сделки Bitrix24 (CRM_DEAL_DETAIL_TAB).
// Вход без email и без Cloudflare Access: проверяем живой OAuth-токен Bitrix24 (AUTH_ID)
// через https://<allowedDomain>/rest/profile.json, выдаём короткоживущий HMAC-SHA256 токен
// и разрешаем встраивание строго в iframe разрешённого портала (frame-ancestors).

import { handleAddProductsToDeal } from "./addToDeal.js";

export interface B24EmbedAssets {
  fetch(input: Request | string | URL): Promise<Response>;
}

export interface B24SuppliersDeps {
  readonly allowedDomain: string;
  readonly sessionSecret: string;
  readonly webhookUrl?: string;
  readonly assets: B24EmbedAssets;
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
}

export const B24_EMBED_MARKER = "<!--__B24_EMBED__-->";
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const COOKIE_NAME = "B24_SUPPLIERS_SESSION";

interface SessionPayload {
  readonly uid: string;
  readonly name: string;
  readonly dealId?: number;
  readonly exp: number;
}

function baseHeaders(allowedDomain: string): Record<string, string> {
  return {
    "cache-control": "private, no-store",
    "x-robots-tag": "noindex, nofollow",
    "x-content-type-options": "nosniff",
    "content-security-policy": `frame-ancestors https://${allowedDomain}`
  };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((input.length + 3) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(`b24-suppliers-v1:${secret}`);
  const digest = await crypto.subtle.digest("SHA-256", raw);
  return crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function signSession(payload: SessionPayload, secret: string): Promise<string> {
  const body = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await hmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return `${body}.${bytesToBase64Url(sig)}`;
}

async function verifySession(token: string, secret: string, nowMs: number): Promise<SessionPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sigB64] = parts;
  const sigBytes = base64UrlToBytes(sigB64);
  if (!sigBytes) return null;

  const key = await hmacKey(secret);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes.buffer.slice(sigBytes.byteOffset, sigBytes.byteOffset + sigBytes.byteLength) as ArrayBuffer,
    new TextEncoder().encode(body)
  );
  if (!valid) return null;

  const bodyBytes = base64UrlToBytes(body);
  if (!bodyBytes) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bodyBytes)) as SessionPayload;
    if (!parsed || typeof parsed.uid !== "string" || typeof parsed.exp !== "number") return null;
    if (parsed.exp <= nowMs) return null;
    return parsed;
  } catch {
    return null;
  }
}

function extractToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (auth && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, "").trim();
  }
  const cookie = request.headers.get("cookie") ?? "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`));
  return match ? match[1].trim() : null;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function forbiddenHtml(allowedDomain: string, reason: string): Response {
  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Доступ только из Bitrix24</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f6f8;color:#0f172a;font:15px/1.5 system-ui,sans-serif}
main{max-width:460px;margin:16px;padding:28px;background:#fff;border:1px solid #e2e8f0;border-radius:14px}
h1{margin:0 0 10px;font-size:20px}p{margin:0 0 8px;color:#475569}</style></head>
<body><main><h1>Вход только через Bitrix24</h1><p>${escapeHtml(reason)}</p><p>Откройте любую сделку на портале <b>${escapeHtml(allowedDomain)}</b> и перейдите на вкладку «Поставщики».</p></main></body></html>`;
  return new Response(html, {
    status: 403,
    headers: { ...baseHeaders(allowedDomain), "content-type": "text/html; charset=utf-8" }
  });
}

function forbiddenJson(allowedDomain: string, error: string): Response {
  return new Response(JSON.stringify({ ok: false, error }), {
    status: 403,
    headers: { ...baseHeaders(allowedDomain), "content-type": "application/json; charset=utf-8" }
  });
}

function parseDealIdFromPlacementOptions(raw: string | null): number | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { ID?: string | number; id?: string | number };
    const id = Number(parsed?.ID ?? parsed?.id);
    return Number.isInteger(id) && id > 0 ? id : undefined;
  } catch {
    return undefined;
  }
}

async function verifyBitrixProfile(
  domain: string,
  authId: string,
  fetchFn: typeof fetch
): Promise<{ uid: string; name: string } | null> {
  try {
    const res = await fetchFn(`https://${domain}/rest/profile.json?auth=${encodeURIComponent(authId)}`, {
      method: "GET"
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      result?: { ID?: string | number; NAME?: string; LAST_NAME?: string };
      error?: string;
    };
    if (data.error || !data.result?.ID) return null;
    const name = [data.result.NAME, data.result.LAST_NAME].filter(Boolean).join(" ").trim() || `ID ${data.result.ID}`;
    return { uid: String(data.result.ID), name };
  } catch {
    return null;
  }
}

async function fetchDataAsset(assets: B24EmbedAssets, origin: string, assetPath: string): Promise<Response> {
  return assets.fetch(new Request(new URL(assetPath, origin).toString(), { method: "GET" }));
}

async function renderEmbeddedPage(
  deps: B24SuppliersDeps,
  origin: string,
  session: SessionPayload,
  token: string,
  setCookie: boolean
): Promise<Response> {
  const asset = await fetchDataAsset(deps.assets, origin, "/_data/suppliers.html");
  if (!asset.ok) {
    return new Response("Каталог поставщиков ещё не собран", {
      status: 503,
      headers: { ...baseHeaders(deps.allowedDomain), "content-type": "text/plain; charset=utf-8" }
    });
  }
  const rawHtml = await asset.text();
  const embedScript = `<script>window.__B24_EMBED__ = ${safeJson({
    dealId: session.dealId ?? null,
    userName: session.name,
    token
  })};</script>`;
  const html = rawHtml.includes(B24_EMBED_MARKER)
    ? rawHtml.replace(B24_EMBED_MARKER, () => embedScript)
    : rawHtml.replace("</head>", () => `${embedScript}</head>`);

  const headers: Record<string, string> = {
    ...baseHeaders(deps.allowedDomain),
    "content-type": "text/html; charset=utf-8"
  };
  if (setCookie) {
    headers["set-cookie"] = `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
  }
  return new Response(html, { status: 200, headers });
}

export async function handleB24SuppliersRequest(request: Request, deps: B24SuppliersDeps): Promise<Response> {
  const url = new URL(request.url);
  const fetchFn = deps.fetchFn ?? fetch;
  const nowMs = deps.now ? deps.now() : Date.now();
  const allowedDomain = deps.allowedDomain.trim().toLowerCase();

  if (url.pathname.startsWith("/_data/")) {
    return new Response("not found", { status: 404, headers: baseHeaders(allowedDomain) });
  }

  // 1. Вход из Bitrix24 CRM_DEAL_DETAIL_TAB (POST / или POST /index.html)
  if ((url.pathname === "/" || url.pathname === "/index.html" || url.pathname === "/suppliers.html") && request.method === "POST") {
    let form: URLSearchParams;
    try {
      const contentType = request.headers.get("content-type") ?? "";
      if (contentType.includes("multipart/form-data")) {
        const fd = await request.formData();
        form = new URLSearchParams();
        for (const [k, v] of fd.entries()) {
          if (typeof v === "string") form.set(k, v);
        }
      } else {
        form = new URLSearchParams(await request.text());
      }
    } catch {
      return forbiddenHtml(allowedDomain, "Некорректный запрос от портала.");
    }

    const domain = (form.get("DOMAIN") || url.searchParams.get("DOMAIN") || "").trim().toLowerCase();
    const authId = (form.get("AUTH_ID") || "").trim();
    if (domain !== allowedDomain || !authId) {
      return forbiddenHtml(allowedDomain, "Не удалось подтвердить портал Bitrix24.");
    }

    const profile = await verifyBitrixProfile(allowedDomain, authId, fetchFn);
    if (!profile) {
      return forbiddenHtml(allowedDomain, "Сессия сотрудника Bitrix24 не подтверждена или истекла.");
    }

    const dealId = parseDealIdFromPlacementOptions(form.get("PLACEMENT_OPTIONS"));
    const session: SessionPayload = {
      uid: profile.uid,
      name: profile.name,
      ...(dealId ? { dealId } : {}),
      exp: nowMs + SESSION_TTL_MS
    };
    const token = await signSession(session, deps.sessionSecret);
    return renderEmbeddedPage(deps, url.origin, session, token, true);
  }

  // 2. Все остальные запросы требуют действующего подписанного токена Bitrix24-сессии.
  const token = extractToken(request);
  const session = token ? await verifySession(token, deps.sessionSecret, nowMs) : null;

  if (url.pathname === "/" || url.pathname === "/index.html" || url.pathname === "/suppliers.html") {
    if (!session || !token) {
      return forbiddenHtml(allowedDomain, "Прямой доступ из браузера закрыт для защиты прайсов.");
    }
    return renderEmbeddedPage(deps, url.origin, session, token, false);
  }

  if (url.pathname === "/suppliers.json") {
    if (!session) return forbiddenJson(allowedDomain, "Сессия Bitrix24 истекла — обновите вкладку сделки.");
    const asset = await fetchDataAsset(deps.assets, url.origin, "/_data/suppliers.json");
    if (!asset.ok) {
      return new Response("not found", { status: 404, headers: baseHeaders(allowedDomain) });
    }
    return new Response(request.method === "HEAD" ? null : asset.body, {
      status: 200,
      headers: { ...baseHeaders(allowedDomain), "content-type": "application/json; charset=utf-8" }
    });
  }

  if (url.pathname === "/api/deal-add-products") {
    if (!session) return forbiddenJson(allowedDomain, "Сессия Bitrix24 истекла — обновите вкладку сделки.");
    const apiRes = await handleAddProductsToDeal(request, {
      gateConfig: null,
      webhookUrl: deps.webhookUrl,
      fetchFn,
      now: deps.now
    });
    const headers = new Headers(apiRes.headers);
    headers.set("content-security-policy", `frame-ancestors https://${allowedDomain}`);
    return new Response(apiRes.body, { status: apiRes.status, headers });
  }

  return new Response("not found", { status: 404, headers: baseHeaders(allowedDomain) });
}
