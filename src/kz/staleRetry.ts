import fs from "node:fs";
import path from "node:path";

/**
 * Повтор обновления кэша (рынок, конкуренты) в site-запусках.
 * Утренний запуск один в день; если портал в 04:00 UTC недоступен, кэш висел бы устаревшим весь день.
 * Здесь только решение «пробовать / не пробовать» и отметка последней попытки; сами обновления вызывает пульт.
 */

/** Не чаще одной попытки на кэш в этот интервал (минуты). */
export const RETRY_MIN_INTERVAL_MIN = 60;
/** Общий бюджет времени на все попытки одного site-запуска (минуты); задача живёт 35, обычный запуск ~3. */
export const RETRY_TOTAL_BUDGET_MIN = 22;
/** Если на попытку осталось меньше, не начинаем её (минуты). */
export const RETRY_MIN_USEFUL_BUDGET_MIN = 5;

export type RetryDecision =
  | { attempt: true; reason: "stale" }
  | { attempt: false; reason: "fresh" | "no-cache" | "throttled" | "no-budget" };

export interface RetryDecisionInput {
  /** Дата последнего успешного обновления кэша (YYYY-MM-DD или ISO); undefined — кэша нет. */
  updatedAt: string | undefined;
  /** Сегодня по Алматы, YYYY-MM-DD. */
  todayAlmaty: string;
  /** Время последней попытки, мс от эпохи (null — не было). */
  lastAttemptMs: number | null;
  nowMs: number;
  remainingBudgetMs: number;
  minIntervalMin?: number;
  minBudgetMin?: number;
}

/**
 * Кэш считается устаревшим, если обновлялся раньше сегодняшнего дня по Алматы: утро пишет сегодняшнюю дату,
 * поэтому условие строже плашки (та загорается при отставании от прошлого рабочего дня) и чинит кэш заранее.
 * Кэш без даты (не создан) не трогаем: первичную заливку делают отдельные режимы.
 */
export function decideRefresh(input: RetryDecisionInput): RetryDecision {
  const { updatedAt, todayAlmaty, lastAttemptMs, nowMs, remainingBudgetMs } = input;
  const minIntervalMs = (input.minIntervalMin ?? RETRY_MIN_INTERVAL_MIN) * 60_000;
  const minBudgetMs = (input.minBudgetMin ?? RETRY_MIN_USEFUL_BUDGET_MIN) * 60_000;
  const day = updatedAt?.trim().slice(0, 10);
  if (!day) return { attempt: false, reason: "no-cache" };
  if (day >= todayAlmaty) return { attempt: false, reason: "fresh" };
  if (lastAttemptMs !== null && nowMs - lastAttemptMs >= 0 && nowMs - lastAttemptMs < minIntervalMs) {
    return { attempt: false, reason: "throttled" };
  }
  if (remainingBudgetMs < minBudgetMs) return { attempt: false, reason: "no-budget" };
  return { attempt: true, reason: "stale" };
}

export function readAttemptMark(filePath: string): number | null {
  try {
    const data = JSON.parse(fs.readFileSync(path.resolve(filePath), "utf8"));
    const ms = typeof data?.lastAttemptAt === "string" ? Date.parse(data.lastAttemptAt) : NaN;
    return Number.isFinite(ms) ? ms : null;
  } catch {
    return null;
  }
}

export function writeAttemptMark(filePath: string, nowMs: number): void {
  try {
    const resolved = path.resolve(filePath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, JSON.stringify({ lastAttemptAt: new Date(nowMs).toISOString() }), "utf8");
  } catch {
    // Отметка нужна только для ограничения частоты; без неё попытка просто повторится раньше.
  }
}

let abandoned = false;

/** true, если какая-то попытка оборвана по времени, но её запросы ещё могут держать процесс. */
export function hasAbandonedWork(): boolean {
  return abandoned;
}

export class AttemptTimeoutError extends Error {}

/** Ждёт `work` не дольше `ms`; по истечении бросает AttemptTimeoutError (работа не прерывается, см. hasAbandonedWork). */
export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AttemptTimeoutError(`лимит времени ${Math.round(ms / 60000)} мин`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } catch (err) {
    if (err instanceof AttemptTimeoutError) abandoned = true;
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface RetryTarget {
  /** Название для лога, например «Рынок». */
  label: string;
  markPath: string;
  getUpdatedAt: () => string | undefined;
  /** Выполняет обновление в пределах deadlineMs; true — успех. Исключения не должны выходить наружу. */
  run: (budgetMs: number) => Promise<boolean>;
}

export interface RetryContext {
  todayAlmaty: string;
  budget: { remainingMs: number };
  nowMs?: () => number;
}

/** Одна попытка по одному кэшу: решение, отметка, запуск с лимитом, одна итоговая строка в лог. Не бросает. */
export async function maybeRetryRefresh(target: RetryTarget, ctx: RetryContext): Promise<RetryDecision> {
  const now = ctx.nowMs ?? Date.now;
  const decision = decideRefresh({
    updatedAt: target.getUpdatedAt(),
    todayAlmaty: ctx.todayAlmaty,
    lastAttemptMs: readAttemptMark(target.markPath),
    nowMs: now(),
    remainingBudgetMs: ctx.budget.remainingMs
  });
  if (!decision.attempt) {
    if (decision.reason !== "fresh" && decision.reason !== "no-cache") {
      const why = decision.reason === "throttled" ? "недавно уже пробовали" : "не хватает времени в запуске";
      console.log(`[${target.label}] Повтор обновления пропущен: ${why}.`);
    }
    return decision;
  }
  const started = now();
  writeAttemptMark(target.markPath, started);
  console.log(`[${target.label}] Кэш с ${target.getUpdatedAt()}, до сегодняшней даты не обновлён; пробуем обновить (лимит ${Math.round(ctx.budget.remainingMs / 60000)} мин).`);
  let ok = false;
  try {
    ok = await target.run(ctx.budget.remainingMs);
  } catch (err) {
    console.warn(`::warning::[${target.label}] Повтор обновления не удался: ${err instanceof Error ? err.message : String(err)}`);
  }
  const spent = now() - started;
  ctx.budget.remainingMs = Math.max(0, ctx.budget.remainingMs - spent);
  console.log(`[${target.label}] Повтор обновления: ${ok ? "успех" : "не удалось, кэш прежний"}, ${Math.round(spent / 1000)} с.`);
  return decision;
}
