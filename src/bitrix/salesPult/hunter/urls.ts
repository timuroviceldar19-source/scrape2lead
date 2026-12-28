/** Безопасное построение ссылок на сделки Битрикс24 и внешние страницы портала. */

export function safeHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function buildDealUrl(portal: string | null | undefined, dealId: string | number | null | undefined): string | null {
  const base = safeHttpsUrl(portal);
  if (!base) return null;
  const id = String(dealId ?? "").trim();
  if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) return null;
  return `${base.replace(/\/+$/, "")}/crm/deal/details/${encodeURIComponent(id)}/`;
}
