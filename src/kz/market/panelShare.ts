import fs from "node:fs";
import { z } from "zod";

/**
 * Цены панелей для пересчёта учебных комплектов и мультимедийных систем: из такого договора в рынок идёт
 * только стоимость панелей внутри. Цена — медиана отдельных договоров на панели той же диагонали за полугодие
 * (без НДС), доска — медиана отдельных интерактивных досок. Таблицу готовит разбор документов вне репозитория.
 */
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const price = z.number().finite().positive();
const periodSchema = z.object({
  from: month,
  to: month,
  panel: z.record(z.string().regex(/^[1-9]\d*$/), price).refine(map => Object.keys(map).length > 0),
  board: price
}).strict().refine(p => p.from <= p.to);

const pricesSchema = z.object({
  defaultDiagonal: z.number().int().positive(),
  periods: z.array(periodSchema).min(1)
}).strict().refine(t => t.periods.every((p, i) => i === 0 || t.periods[i - 1].to < p.from));

export type PanelPrices = z.infer<typeof pricesSchema>;
export type PanelPricePeriod = PanelPrices["periods"][number];

export function loadPanelPrices(filePath = "config/market-panel-prices.json"): PanelPrices {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    throw new Error("Рынок: таблица цен панелей недоступна или содержит некорректный JSON");
  }
  const result = pricesSchema.safeParse(raw);
  if (!result.success) throw new Error("Рынок: неверный формат таблицы цен панелей");
  return result.data;
}

/** Период месяца; после последнего — последний, до первого — первый. */
export function pricePeriodFor(prices: PanelPrices, m: string): PanelPricePeriod {
  const { periods } = prices;
  return periods.find(p => p.from <= m && m <= p.to) ?? (m < periods[0].from ? periods[0] : periods[periods.length - 1]);
}

/** Диагональ не указана — основная; цены нужной диагонали нет — ближайшая (при равенстве меньшая). */
export function panelPriceFor(prices: PanelPrices, m: string, diagonal: number | null): number {
  const period = pricePeriodFor(prices, m);
  const wanted = diagonal ?? prices.defaultDiagonal;
  const keys = Object.keys(period.panel).map(Number);
  const nearest = keys.reduce((best, k) => {
    const d = Math.abs(k - wanted), bd = Math.abs(best - wanted);
    return d < bd || (d === bd && k < best) ? k : best;
  });
  return period.panel[String(nearest)];
}
