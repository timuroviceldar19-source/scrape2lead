import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectCompetitors,
  describeErrorChain,
  discoverCompetitorLots,
  FetchNetworkError
} from "../../src/kz/competitors/collector.js";
import { updateCompetitorsWindow } from "../../src/kz/competitors/load.js";
import { CompetitorsStorage } from "../../src/kz/competitors/storage.js";

// Все названия, БИН и суммы в этом файле выдуманные.

function undiciFetchFailed(code: string, message = "connect failed"): TypeError {
  const cause = Object.assign(new Error(message), { code });
  return new TypeError("fetch failed", { cause });
}

const SEARCH_ONE = `
  <div>Показано с 1 по 1 из 1 записей</div>
  <table id="search-result"><tbody>
    <tr>
      <td><strong>90009001-ОК1</strong></td>
      <td><a href="/ru/announce/index/29009001"><strong>29009001-1 Закупка панели</strong></a><br>Заказчик: КГУ "Тест Школа"</td>
      <td><a href="https://procurement.gov.kz/ru/subpriceoffer/index/29009001/70001">Панель интерактивная</a></td>
      <td>1</td><td>1 000 000</td><td>Открытый конкурс</td><td>Опубликован (прием заявок)</td>
    </tr>
  </tbody></table>
`;
const SEARCH_EMPTY = "<div>Ничего не найдено</div>";

const baseHttp = { pauseMs: 0, retryDelayMs: 0, maxRetries: 1 } as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("competitors: причина сетевого сбоя не теряется", () => {
  it("describeErrorChain разворачивает cause до кода", () => {
    expect(describeErrorChain(undiciFetchFailed("UND_ERR_CONNECT_TIMEOUT", "Connect Timeout Error"))).toBe(
      "fetch failed <- UND_ERR_CONNECT_TIMEOUT (Connect Timeout Error)"
    );
    expect(describeErrorChain(new Error("plain"))).toBe("plain");
  });

  it("сообщение содержит код, хост и путь без query; cause сохранён", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      throw undiciFetchFailed("UNABLE_TO_VERIFY_LEAF_SIGNATURE", "unable to verify the first certificate");
    }) as unknown as typeof fetch;

    const err = await discoverCompetitorLots({
      fromDate: "2026-11-01",
      toDate: "2026-11-05",
      enstruCodes: ["262030.100.000021"],
      fetchFn,
      ...baseHttp
    }).catch((e) => e);

    expect(err).toBeInstanceOf(FetchNetworkError);
    expect(err.code).toBe("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
    expect(err.message).toContain("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
    expect(err.message).toContain("procurement.gov.kz/ru/search/lots");
    expect(err.message).not.toContain("filter[");
    expect(err.message).not.toContain("start_date");
    expect((err.cause as Error).message).toBe("fetch failed");
    // maxRetries=1: две попытки getBuffer, внешний цикл поиска сетевую ошибку не повторяет
    expect(calls).toBe(2);
  });

  it("updateCompetitorsWindow пишет в лог настоящую причину, а не голое fetch failed", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "comp-fetch-"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const fetchFn = (async () => {
        throw undiciFetchFailed("UND_ERR_CONNECT_TIMEOUT", "Connect Timeout Error");
      }) as unknown as typeof fetch;
      const res = await updateCompetitorsWindow({
        todayAlmaty: "2026-12-02",
        dbPath: path.join(dir, "c.db"),
        enstruCodes: ["262030.100.000021", "262030.100.000022", "262030.100.000023", "262030.100.000024"],
        fetchFn,
        ...baseHttp
      });
      expect(res).toBeUndefined();
      const text = warn.mock.calls.map((c) => String(c[0])).join("\n");
      expect(text).toContain("UND_ERR_CONNECT_TIMEOUT");
      expect(text).toContain("procurement.gov.kz");
      expect(text).not.toMatch(/: fetch failed$/m);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("competitors: поиск лотов переживает сбой отдельных кодов", () => {
  const codes = ["262030.100.000021", "262030.100.000022", "262030.100.000023", "262030.100.000024"];

  it("сбой одного кода: собранное по остальным возвращается, ошибка записана", async () => {
    const fetchFn = (async (url: string) => {
      if (String(url).includes("000022")) throw undiciFetchFailed("ECONNRESET");
      return new Response(String(url).includes("000021") ? SEARCH_ONE : SEARCH_EMPTY, { status: 200 });
    }) as unknown as typeof fetch;
    const discoveryErrors: string[] = [];

    const items = await discoverCompetitorLots({
      fromDate: "2026-11-01",
      toDate: "2026-11-05",
      enstruCodes: codes,
      fetchFn,
      discoveryErrors,
      ...baseHttp
    });

    expect(items.map((i) => i.lotNumber)).toEqual(["90009001-ОК1"]);
    expect(discoveryErrors).toHaveLength(1);
    expect(discoveryErrors[0]).toMatch(/discover 262030\.100\.000022: fetch failed: .*ECONNRESET/);
  });

  it("три сбоя подряд после успешного кода: остальные коды пропущены, собранное сохранено", async () => {
    const seen: string[] = [];
    const fetchFn = (async (url: string) => {
      seen.push(String(url));
      if (String(url).includes("000021")) return new Response(SEARCH_ONE, { status: 200 });
      throw undiciFetchFailed("UND_ERR_CONNECT_TIMEOUT");
    }) as unknown as typeof fetch;
    const discoveryErrors: string[] = [];
    const more = [...codes, "262030.100.000025", "262030.100.000026"];

    const items = await discoverCompetitorLots({
      fromDate: "2026-11-01",
      toDate: "2026-11-05",
      enstruCodes: more,
      fetchFn,
      discoveryErrors,
      maxConsecutiveCodeFailures: 3,
      ...baseHttp
    });

    expect(items).toHaveLength(1);
    expect(seen.some((u) => u.includes("000025"))).toBe(false);
    expect(seen.some((u) => u.includes("000026"))).toBe(false);
    expect(discoveryErrors.at(-1)).toMatch(/прервано после 3 сбоев подряд/);
  });

  it("портал не ответил ни на один код: ошибка бросается (полный сбой не маскируется)", async () => {
    const fetchFn = (async () => {
      throw undiciFetchFailed("UND_ERR_CONNECT_TIMEOUT");
    }) as unknown as typeof fetch;
    const discoveryErrors: string[] = [];

    await expect(
      discoverCompetitorLots({
        fromDate: "2026-11-01",
        toDate: "2026-11-05",
        enstruCodes: codes,
        fetchFn,
        discoveryErrors,
        maxConsecutiveCodeFailures: 3,
        ...baseHttp
      })
    ).rejects.toThrow(/UND_ERR_CONNECT_TIMEOUT/);
    expect(discoveryErrors).toHaveLength(3);
  });

  it("collectCompetitors сохраняет найденное и помечает сбор неполным", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "comp-partial-"));
    try {
      const dbPath = path.join(dir, "c.db");
      const fetchFn = (async (url: string) => {
        const u = String(url);
        if (u.includes("/ru/search/lots")) {
          if (u.includes("000021")) return new Response(SEARCH_ONE, { status: 200 });
          if (u.includes("000022")) throw undiciFetchFailed("ECONNRESET");
          return new Response(SEARCH_EMPTY, { status: 200 });
        }
        // карточки лота не отвечают — нас интересует только этап поиска
        throw undiciFetchFailed("ECONNRESET");
      }) as unknown as typeof fetch;

      const res = await collectCompetitors({
        fromDate: "2026-11-01",
        toDate: "2026-12-02",
        dbPath,
        incremental: true,
        enstruCodes: codes,
        fetchFn,
        ...baseHttp
      });

      expect(res.incomplete).toBe(true);
      expect(res.discoveredCount).toBe(1);
      expect(res.stopReason).toMatch(/поиск лотов неполный/);
      expect(res.errors.some((e) => e.startsWith("discover 262030.100.000022"))).toBe(true);

      const st = new CompetitorsStorage(dbPath);
      try {
        expect(st.loadAllRawLots().map((r) => r.lotNumber)).toContain("90009001-ОК1");
        // «обновлено до» не двигается, пока сбор неполный
        expect(st.getMeta("updated_at")).toBeNull();
      } finally {
        st.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
