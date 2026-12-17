/**
 * Поля и форматирование сделок воронки «B2G - Тендеры» (cat 43).
 *
 * Номер объявления (`18091172-1`) дублируется в:
 * - `TITLE` (`[GZ лот <lotNumber> | <announceNumber>] ...`), чтобы общий поиск Bitrix24 находил сделку по любому номеру;
 * - `UF_CRM_1780635868018` («1.1 Номер Тендера»);
 * - `UF_CRM_1721625409804` («Номер конкурса»).
 * Ссылка на объявление записывается в `UF_CRM_1780635978250` («1.3 Ссылка на тендер»).
 */

export const LOT_TENDER_NUMBER_FIELD = "UF_CRM_1780635868018";
export const LOT_CONTEST_NUMBER_FIELD = "UF_CRM_1721625409804";
export const LOT_TENDER_URL_FIELD = "UF_CRM_1780635978250";
export const LOT_METHOD_FIELD = "UF_CRM_6627AEBD4503E";
export const LOT_NAME_FIELD = "UF_CRM_6627AEBD54B8D";
export const LOT_QUANTITY_FIELD = "UF_CRM_6627AEBD67FFF";
export const LOT_CUSTOMER_FIELD = "UF_CRM_6627AEBD72587";
export const LOT_STATUS_FIELD = "UF_CRM_6627AEBD85B4D";

const MAX_TITLE_LENGTH = 250;

export function buildLotTitle(row: {
  lotNumber: string;
  announceNumber?: string | null;
  customer: string;
  lotName: string;
}): string {
  const lot = row.lotNumber.trim();
  const anno = (row.announceNumber ?? "").trim();
  const header = anno ? `[GZ лот ${lot} | ${anno}]` : `[GZ лот ${lot}]`;
  return `${header} ${row.customer.trim()} — ${row.lotName.trim()}`.slice(0, MAX_TITLE_LENGTH);
}

/**
 * Вставляет номер объявления в существующий `TITLE` сделки, если его там ещё нет.
 * Возвращает новый `TITLE` или `null`, если менять нечего.
 */
export function addAnnounceNumberToTitle(
  title: string | null | undefined,
  announceNumber: string | null | undefined
): string | null {
  const current = (title ?? "").trim();
  const anno = (announceNumber ?? "").trim();
  if (!current || !anno) return null;
  if (current.includes(anno)) return null;

  const replaced = current.replace(/^(\[GZ лот [^\]]+)\](\s*)/i, `$1 | ${anno}]$2`);
  if (replaced !== current) {
    return replaced.slice(0, MAX_TITLE_LENGTH);
  }
  return `[${anno}] ${current}`.slice(0, MAX_TITLE_LENGTH);
}

export interface ParsedLotCommentFields {
  announceNumber: string | null;
  announceUrl: string | null;
  method: string | null;
  lotName: string | null;
  quantity: string | null;
  customer: string | null;
  status: string | null;
}

function cleanLineValue(value: string | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v || v === "-") return null;
  return v;
}

/**
 * Извлекает поля лота из `COMMENTS` сделки (поддерживает формат автосборщика и ручных заливок).
 */
export function extractLotFieldsFromComments(comments: string | null | undefined): ParsedLotCommentFields {
  const text = String(comments ?? "");
  const out: ParsedLotCommentFields = {
    announceNumber: null,
    announceUrl: null,
    method: null,
    lotName: null,
    quantity: null,
    customer: null,
    status: null
  };
  if (!text.trim()) return out;

  // Номер объявления: "Объявление: 18091172-1 — ..." или "Объявление: 18091172-1 (...)"
  const annoMatch = /Объявление:\s*(\d{5,}-\d+)\b/i.exec(text);
  if (annoMatch?.[1]) out.announceNumber = annoMatch[1].trim();

  // Ссылка на объявление: "Объявление: [url=https://...]...[/url]" или "Объявление: https://..."
  const urlMatch =
    /Объявление:\s*(?:\[url=)?(https?:\/\/[^\s\]"]+)/i.exec(text) ??
    /(https?:\/\/(?:procurement|goszakup|old\.goszakup)\.gov\.kz\/ru\/announce\/index\/\d+)/i.exec(text);
  if (urlMatch?.[1]) {
    out.announceUrl = urlMatch[1].trim();
  } else if (out.announceNumber) {
    const baseId = out.announceNumber.split("-")[0];
    if (baseId && /^\d+$/.test(baseId)) {
      out.announceUrl = `https://procurement.gov.kz/ru/announce/index/${baseId}`;
    }
  }

  const methodMatch = /Способ закупки:\s*([^\r\n]+)/i.exec(text);
  if (methodMatch) out.method = cleanLineValue(methodMatch[1]);

  const customerMatch = /Заказчик:\s*([^\r\n]+)/i.exec(text);
  if (customerMatch) out.customer = cleanLineValue(customerMatch[1]);

  const qtyMatch =
    /Количество:\s*([^\r\n]+)/i.exec(text) ??
    /КТРУ:[^\r\n]+\(([\d.,]+)\s*шт\.?\)/i.exec(text);
  if (qtyMatch) out.quantity = cleanLineValue(qtyMatch[1]);

  const statusMatch =
    /Статус на портале:\s*([^\r\n]+)/i.exec(text) ??
    /Статус:\s*([^\r\n]+)/i.exec(text);
  if (statusMatch) out.status = cleanLineValue(statusMatch[1]);

  const lotNameMatch =
    /GZ лот:\s*[^\s(]+\s*\(([^)\r\n]+)\)/i.exec(text) ??
    /КТРУ:\s*[^\s—-]+\s*[—-]\s*([^(\r\n]+)/i.exec(text);
  if (lotNameMatch) out.lotName = cleanLineValue(lotNameMatch[1]);

  return out;
}
