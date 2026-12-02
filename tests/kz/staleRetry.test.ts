import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AttemptTimeoutError,
  decideRefresh,
  maybeRetryRefresh,
  readAttemptMark,
  withTimeout,
  writeAttemptMark
} from "../../src/kz/staleRetry.js";

const MIN = 60_000;
const base = {
  todayAlmaty: "2026-12-02",
  lastAttemptMs: null,
  nowMs: Date.parse("2026-12-02T08:00:00Z"),
  remainingBudgetMs: 22 * MIN
};

describe("decideRefresh", () => {
  it("свежий кэш не трогаем", () => {
    expect(decideRefresh({ ...base, updatedAt: "2026-12-02" })).toEqual({ attempt: false, reason: "fresh" });
    expect(decideRefresh({ ...base, updatedAt: "2026-12-02T01:00:00Z" }).attempt).toBe(false);
  });
  it("вчерашний и старее пробуем", () => {
    expect(decideRefresh({ ...base, updatedAt: "2026-12-01" })).toEqual({ attempt: true, reason: "stale" });
    expect(decideRefresh({ ...base, updatedAt: "2026-11-30" }).attempt).toBe(true);
  });
  it("без кэша не пробуем", () => {
    expect(decideRefresh({ ...base, updatedAt: undefined })).toEqual({ attempt: false, reason: "no-cache" });
  });
  it("ограничение частоты", () => {
    const stale = { ...base, updatedAt: "2026-11-30" };
    expect(decideRefresh({ ...stale, lastAttemptMs: base.nowMs - 30 * MIN })).toEqual({ attempt: false, reason: "throttled" });
    expect(decideRefresh({ ...stale, lastAttemptMs: base.nowMs - 60 * MIN }).attempt).toBe(true);
    expect(decideRefresh({ ...stale, lastAttemptMs: base.nowMs - 15 * MIN, minIntervalMin: 10 }).attempt).toBe(true);
  });
  it("бюджет времени", () => {
    const stale = { ...base, updatedAt: "2026-11-30" };
    expect(decideRefresh({ ...stale, remainingBudgetMs: 4 * MIN })).toEqual({ attempt: false, reason: "no-budget" });
    expect(decideRefresh({ ...stale, remainingBudgetMs: 5 * MIN }).attempt).toBe(true);
  });
});

describe("attempt mark and runner", () => {
  const dirs: string[] = [];
  const tmpMark = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "stale-retry-"));
    dirs.push(d);
    return path.join(d, "sub", "mark.json");
  };
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("отметка пишется и читается", () => {
    const p = tmpMark();
    expect(readAttemptMark(p)).toBeNull();
    writeAttemptMark(p, 1_700_000_000_000);
    expect(readAttemptMark(p)).toBe(1_700_000_000_000);
  });

  it("попытка пишет отметку, второй вызов подряд пропускается, ошибка не бросает", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const markPath = tmpMark();
    const run = vi.fn().mockRejectedValue(new Error("boom"));
    const ctx = { todayAlmaty: "2026-12-02", budget: { remainingMs: 22 * MIN } };
    const target = { label: "Тест", markPath, getUpdatedAt: () => "2026-11-30", run };
    expect((await maybeRetryRefresh(target, ctx)).attempt).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(readAttemptMark(markPath)).not.toBeNull();
    expect((await maybeRetryRefresh(target, ctx)).reason).toBe("throttled");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("свежий кэш не запускает обновление; потраченное время уходит из бюджета", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const run = vi.fn().mockResolvedValue(true);
    const ctx = { todayAlmaty: "2026-12-02", budget: { remainingMs: 22 * MIN } };
    await maybeRetryRefresh({ label: "Т", markPath: tmpMark(), getUpdatedAt: () => "2026-12-02", run }, ctx);
    expect(run).not.toHaveBeenCalled();
    let t = 0;
    const clock = () => (t += 3 * MIN);
    await maybeRetryRefresh({ label: "Т", markPath: tmpMark(), getUpdatedAt: () => "2026-12-01", run }, { ...ctx, nowMs: clock });
    expect(run).toHaveBeenCalledTimes(1);
    expect(ctx.budget.remainingMs).toBeLessThan(22 * MIN);
  });

  it("withTimeout обрывает ожидание", async () => {
    await expect(withTimeout(new Promise(() => {}), 10)).rejects.toBeInstanceOf(AttemptTimeoutError);
    await expect(withTimeout(Promise.resolve(5), 1000)).resolves.toBe(5);
  });
});
