// Проверка входа на пульт: кто пришёл (токен Cloudflare Access) → роль → вариант сайта.
// Варианты лежат в статике Pages как _r/<вариант>/index.html, reg.html и fin.html (только all); напрямую по этим
// адресам их не отдаём, иначе роль можно было бы обойти.

import { variantOf, type PultGateConfig, type PultRole } from "./config.js";
import { verifyAccessJwt } from "./accessJwt.js";

export interface GateAssets {
  fetch(input: Request | string | URL): Promise<Response>;
}

export interface GateDeps {
  /** null — проверка выключена (секрет PULT_ROLES не задан), все видят полный пульт. */
  config: PultGateConfig | null;
  assets: GateAssets;
  fetchFn?: typeof fetch;
  now?: () => number;
}

type Page = "index" | "detail" | "reg" | "fin" | "fin-reports" | "suppliers" | "market";

const PAGES: Record<string, Page> = {
  "/": "index",
  "/index.html": "index",
  "/detail": "detail",
  "/detail/": "detail",
  "/detail.html": "detail",
  "/reg": "reg",
  "/reg/": "reg",
  "/reg.html": "reg",
  "/fin": "fin",
  "/fin/": "fin",
  "/fin.html": "fin",
  "/fin-reports": "fin-reports",
  "/fin-reports/": "fin-reports",
  "/fin-reports.html": "fin-reports",
  "/suppliers": "suppliers",
  "/suppliers/": "suppliers",
  "/suppliers.html": "suppliers",
  "/market": "market",
  "/market/": "market",
  "/market.html": "market"
};

const SECURITY_HEADERS: Record<string, string> = {
  "cache-control": "private, no-store",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff"
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function notice(status: number, title: string, lines: string[], links: string): Response {
  const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Пульт продаж F3</title>
<style>
:root{color-scheme:light dark;--bg:#f6f5f1;--ink:#1d1d1b;--ink2:#5d5b55;--line:#dedbd2}
@media (prefers-color-scheme:dark){:root{--bg:#161614;--ink:#f1efe8;--ink2:#a9a69c;--line:#34332e}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:440px;margin:16px;padding:28px;border:1px solid var(--line);border-radius:14px}
h1{margin:0 0 12px;font-size:22px}p{margin:0 0 10px;color:var(--ink2)}b{color:var(--ink)}
nav{margin-top:18px;display:flex;gap:16px;flex-wrap:wrap}a{color:inherit}
</style></head>
<body><main><h1>${escapeHtml(title)}</h1>${lines.map((l) => `<p>${l}</p>`).join("")}<nav>${links}</nav></main></body></html>`;
  return new Response(html, { status, headers: { ...SECURITY_HEADERS, "content-type": "text/html; charset=utf-8" } });
}

const LOGOUT = '<a href="/cdn-cgi/access/logout">Войти под другой почтой</a>';

/** Маркер в HTML-шаблонах страниц пульта: промежуточный код подставляет сюда почту и кнопку «Выйти». */
export const ACCOUNT_MARKER = "<!--__ACCOUNT__-->";
const TEXT_ENCODER = new TextEncoder();
const ACCOUNT_MARKER_BYTES = TEXT_ENCODER.encode(ACCOUNT_MARKER);

function findBytes(haystack: Uint8Array, needle: Uint8Array): number {
  const nLen = needle.length;
  if (nLen === 0 || haystack.length < nLen) return -1;
  const first = needle[0];
  const last = haystack.length - nLen;
  let pos = 0;
  while (pos <= last) {
    const idx = haystack.indexOf(first, pos);
    if (idx === -1 || idx > last) return -1;
    let match = true;
    for (let j = 1; j < nLen; j++) {
      if (haystack[idx + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return idx;
    pos = idx + 1;
  }
  return -1;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * Потоковая подстановка панели аккаунта в HTML без декодирования всей страницы в строку.
 * После замены маркера (он лежит в первых ~150 КБ) оставшиеся мегабайты PAYLOAD проходят
 * через поток напрямую без копирования, укладываясь в лимит CPU Cloudflare Workers (10 мс).
 */
export function injectAccountBarStream(
  body: ReadableStream<Uint8Array>,
  accountBarHtml: string
): ReadableStream<Uint8Array> {
  const replacement = TEXT_ENCODER.encode(accountBarHtml);
  const keepTail = ACCOUNT_MARKER_BYTES.length - 1;
  let replaced = false;
  let tail: Uint8Array = new Uint8Array(0);

  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (replaced) {
          controller.enqueue(chunk);
          return;
        }
        const combined = concatBytes(tail, chunk);
        const idx = findBytes(combined, ACCOUNT_MARKER_BYTES);
        if (idx !== -1) {
          if (idx > 0) controller.enqueue(combined.subarray(0, idx));
          controller.enqueue(replacement);
          const after = combined.subarray(idx + ACCOUNT_MARKER_BYTES.length);
          if (after.length > 0) controller.enqueue(after);
          tail = new Uint8Array(0);
          replaced = true;
          return;
        }
        if (combined.length > keepTail) {
          const safeEnd = combined.length - keepTail;
          controller.enqueue(combined.subarray(0, safeEnd));
          tail = combined.slice(safeEnd);
        } else {
          tail = combined.slice();
        }
      },
      flush(controller) {
        if (tail.length > 0) {
          controller.enqueue(tail);
          tail = new Uint8Array(0);
        }
      }
    })
  );
}

function roleLabel(role: PultRole): string {
  if (role.kind === "all") return "полный доступ";
  if (role.kind === "rop") return "РОП";
  if (role.kind === "rto") return "РТО";
  if (role.kind === "manager") return "менеджер";
  return "ТВ";
}

export function renderAccountBar(email: string, role: PultRole): string {
  return `<div class="account-bar" aria-label="Учётная запись"><span class="account-who">Вы вошли как <b>${escapeHtml(email)}</b> <span class="account-role">· ${roleLabel(role)}</span></span><a class="btn account-logout" href="/cdn-cgi/access/logout">Выйти</a></div>`;
}

function denied(email: string | null): Response {
  const who = email ? `Вы вошли как <b>${escapeHtml(email)}</b>.` : "Не удалось проверить вход.";
  return notice(403, "Нет доступа", [who, "Этой почты нет в списке доступа к пульту. Напишите руководителю отдела продаж."], LOGOUT);
}

function notReady(): Response {
  return notice(403, "Пульт для вас ещё не готов", ["Ваша роль уже задана, но её вид пульта ещё не собран. Загляните позже."], LOGOUT);
}

function pageClosed(): Response {
  return notice(403, "Эта страница вам недоступна", ["Остальной пульт открыт."], '<a href="./">Открыть пульт</a>');
}

function tokenFrom(request: Request): string | null {
  const header = request.headers.get("cf-access-jwt-assertion");
  if (header) return header.trim();
  const cookie = request.headers.get("cookie") ?? "";
  const match = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return match ? match[1].trim() : null;
}

/** Статика Pages отдаёт index.html по папке, а *.html переадресует на адрес без расширения. */
async function fetchAsset(assets: GateAssets, origin: string, pathname: string): Promise<Response> {
  let url = new URL(pathname, origin);
  for (let hop = 0; hop < 3; hop++) {
    const res = await assets.fetch(new Request(url.toString(), { method: "GET" }));
    const location = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !location) return res;
    const next = new URL(location, url);
    if (next.origin !== url.origin || !next.pathname.startsWith("/_r/")) return new Response("not found", { status: 404 });
    url = next;
  }
  return new Response("not found", { status: 404 });
}

const MARKET_JSON_RE = /^\/market\/(ip|kt)\/(\d{4}-(?:0[1-9]|1[0-2]))\.json$/;

export async function handleGateRequest(request: Request, deps: GateDeps): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("method not allowed", { status: 405, headers: { ...SECURITY_HEADERS, allow: "GET, HEAD" } });
  }
  const url = new URL(request.url);
  const page = PAGES[url.pathname];
  const isSuppliersJson = url.pathname === "/suppliers.json";
  const marketMatch = page || isSuppliersJson ? null : MARKET_JSON_RE.exec(url.pathname);
  if (!page && !marketMatch && !isSuppliersJson) return new Response("not found", { status: 404, headers: SECURITY_HEADERS });

  let variant = "all";
  let role: PultRole | null = null;
  let email: string | null = null;
  if (deps.config) {
    const token = tokenFrom(request);
    const who = token
      ? await verifyAccessJwt(token, { team: deps.config.team, aud: deps.config.aud, fetchFn: deps.fetchFn, now: deps.now?.() })
      : null;
    if (!who) return denied(null);
    email = who.email;
    role = deps.config.users[who.email] ?? null;
    if (!role) return denied(who.email);
    variant = variantOf(role);
  }

  if (isSuppliersJson) {
    if (role?.kind === "tv") {
      return pageClosed();
    }
    const asset = await fetchAsset(deps.assets, url.origin, `/_r/${variant}/suppliers.json`);
    if (asset.status === 404) {
      return new Response("not found", { status: 404, headers: SECURITY_HEADERS });
    }
    if (!asset.ok) {
      return new Response("upstream error", { status: 502, headers: SECURITY_HEADERS });
    }
    return new Response(request.method === "HEAD" ? null : asset.body, {
      status: 200,
      headers: { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" }
    });
  }

  if (marketMatch) {
    if (role?.kind === "tv") {
      return pageClosed();
    }
    const [, group, month] = marketMatch;
    const asset = await fetchAsset(deps.assets, url.origin, `/_r/${variant}/market/${group}/${month}.json`);
    if (asset.status === 404) {
      return new Response("not found", { status: 404, headers: SECURITY_HEADERS });
    }
    if (!asset.ok) {
      return new Response("upstream error", { status: 502, headers: SECURITY_HEADERS });
    }
    return new Response(request.method === "HEAD" ? null : asset.body, {
      status: 200,
      headers: { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" }
    });
  }

  const asset = await fetchAsset(deps.assets, url.origin, page === "index" ? `/_r/${variant}/` : `/_r/${variant}/${page}`);
  if (asset.status === 404) {
    if (page === "index") return notReady();
    const index = await fetchAsset(deps.assets, url.origin, `/_r/${variant}/`);
    return index.ok ? pageClosed() : notReady();
  }
  if (!asset.ok) return new Response("upstream error", { status: 502, headers: SECURITY_HEADERS });

  const headers = { ...SECURITY_HEADERS, "content-type": asset.headers.get("content-type") ?? "text/html; charset=utf-8" };
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  if (email && role && asset.body) {
    return new Response(injectAccountBarStream(asset.body, renderAccountBar(email, role)), { status: 200, headers });
  }
  return new Response(asset.body, { status: 200, headers });
}
