import fs from "node:fs";
import { z } from "zod";
import { EDUCATION_CODE } from "./educationImport.js";
import { panelPriceFor, pricePeriodFor, type PanelPrices } from "./panelShare.js";
import type { MarketEducationPending, MarketUnit } from "./types.js";

/** Мультимедийные системы (262030.100.000011/13): как и комплекты, в рынок идут только их панели. */
export const MULTIMEDIA_CODES = ["262030.100.000011", "262030.100.000013"] as const;
/** Коды, по которым в рынок идёт не сумма договора, а стоимость панелей внутри. */
export const PANEL_SHARE_CODES: ReadonlySet<string> = new Set([EDUCATION_CODE, ...MULTIMEDIA_CODES]);

const count = z.number().int().positive().max(100_000);
const verdictSchema = z.object({
  id: z.string().regex(/^[1-9]\d*$/).refine(id => Number.isSafeInteger(Number(id))),
  verdict: z.enum(["Да", "Нет"]),
  source: z.enum(["договор", "объявление"]),
  /** Сколько интерактивных панелей во всём договоре. */
  panels: count.optional(),
  /** Диагональ панелей в дюймах; null — в документах не указана. */
  diagonal: z.number().int().min(20).max(150).nullable().optional(),
  /** Сколько интерактивных досок во всём договоре. */
  boards: count.optional()
}).strict().superRefine((row, ctx) => {
  const hasPanels = row.panels !== undefined;
  const hasItems = hasPanels || row.boards !== undefined;
  const ok = row.verdict === "Да"
    ? hasItems && hasPanels === (row.diagonal !== undefined)
    : !hasItems && row.diagonal === undefined;
  if (!ok) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "panels/diagonal/boards" });
});

export type EducationVerdict = z.infer<typeof verdictSchema>;

/** Проверка строгая: ошибки файла не должны незаметно включать договоры целиком. */
export function loadEducationVerdicts(filePath = "config/market-education-verdicts.json"): EducationVerdict[] {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    throw new Error("Рынок: файл вердиктов учебных комплектов недоступен или содержит некорректный JSON");
  }
  const result = z.array(verdictSchema).safeParse(raw);
  if (!result.success) {
    // Не включаем содержимое ошибочной строки: там могут оказаться имена или суммы.
    throw new Error("Рынок: неверный формат вердиктов (id, verdict, source; у «Да» — panels с diagonal и/или boards)");
  }
  const ids = new Set(result.data.map(row => row.id));
  if (ids.size !== result.data.length) {
    throw new Error("Рынок: повтор id в вердиктах учебных комплектов");
  }
  return result.data;
}

/** Стоимость панелей и досок договора по таблице цен, не больше суммы его позиций. */
function panelValue(row: EducationVerdict, month: string, whole: number, prices: PanelPrices): number {
  const panels = row.panels ? row.panels * panelPriceFor(prices, month, row.diagonal ?? null) : 0;
  const boards = row.boards ? row.boards * pricePeriodFor(prices, month).board : 0;
  return Math.min(panels + boards, whole);
}

/**
 * Учебные комплекты и мультимедийные системы: «Да» — в рынок идёт стоимость панелей (делится между позициями
 * договора пропорционально сумме), «Нет» — позиции убираются, без решения — «На проверке» и в суммы не входят.
 * Меняются только позиции этих кодов, а не договор целиком. Кэш не меняется.
 */
export function applyEducationVerdicts(units: MarketUnit[], verdicts: EducationVerdict[], prices: PanelPrices): {
  units: MarketUnit[];
  educationPending: MarketEducationPending;
  excludedContracts: number;
  pendingContracts: number;
  countedContracts: number;
} {
  const byId = new Map(verdicts.map(row => [row.id, row]));
  const excluded = new Set<number>();
  const pending = new Set<number>();
  const pendingMonths = new Map<string, { ids: Set<number>; sum: number }>();
  const yes = new Map<number, MarketUnit[]>();
  for (const unit of units) {
    if (!PANEL_SHARE_CODES.has(unit.code)) continue;
    const row = byId.get(String(unit.id));
    if (row?.verdict === "Да") {
      yes.set(unit.id, [...(yes.get(unit.id) ?? []), unit]);
    } else if (row?.verdict === "Нет") {
      excluded.add(unit.id);
    } else {
      pending.add(unit.id);
      const month = pendingMonths.get(unit.month) ?? { ids: new Set<number>(), sum: 0 };
      month.ids.add(unit.id);
      month.sum += unit.sum;
      pendingMonths.set(unit.month, month);
    }
  }

  const replaced = new Map<MarketUnit, MarketUnit>();
  for (const [id, items] of yes) {
    const row = byId.get(String(id))!;
    const whole = items.reduce((s, u) => s + u.sum, 0);
    const value = panelValue(row, items[0].month, whole, prices);
    if (value <= 0) continue;
    const pieces = (row.panels ?? 0) + (row.boards ?? 0);
    for (const unit of items) {
      const share = whole ? unit.sum / whole : 1 / items.length;
      const sum = value * share;
      const qty = Math.max(1, Math.round(pieces * share));
      replaced.set(unit, { ...unit, sum, qty, price: sum / qty });
    }
  }

  const kept = units.flatMap(unit => {
    if (!PANEL_SHARE_CODES.has(unit.code)) return [unit];
    const next = replaced.get(unit);
    return next ? [next] : [];
  });
  const educationPending = Object.fromEntries([...pendingMonths].sort(([a], [b]) => a.localeCompare(b)).map(([month, data]) => [month, {
    contracts: data.ids.size, sum: data.sum, ids: [...data.ids].sort((a, b) => a - b)
  }]));
  return { units: kept, educationPending, excludedContracts: excluded.size, pendingContracts: pending.size, countedContracts: yes.size };
}
