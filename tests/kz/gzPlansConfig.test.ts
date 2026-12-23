import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadGzPlansConfig,
  mergeGzPlansExportOptions,
  resolvePlanStatusIds,
  resolvePlanStatusNames
} from "../../src/kz/gzPlansConfig.js";
import { buildPlanSearchUrl, matchesPlanStatus } from "../../src/kz/goszakupPlanHtmlParser.js";

const tempFiles: string[] = [];

afterEach(() => {
  for (const file of tempFiles) {
    fs.rmSync(file, { force: true });
  }
  tempFiles.length = 0;
});

function writeTempConfig(content: Record<string, unknown>): string {
  const file = path.join(os.tmpdir(), `gz-plans-config-${Date.now()}-${Math.random()}.json`);
  fs.writeFileSync(file, JSON.stringify(content), "utf8");
  tempFiles.push(file);
  return file;
}

describe("loadGzPlansConfig", () => {
  it("loads the strict filters from the real PK config", () => {
    const config = loadGzPlansConfig("config/gz-plans.pk.json");

    expect(config.minAmount).toBe(500000);
    expect(config.statuses).toEqual(["Утвержден", "На проверке камерального контроля"]);
    expect(config.keywords).toEqual([
      "Компьютер персональный",
      // Позиции «Компьютер» (системный блок, ЕНС ТРУ 262013.*) поиск по фразе
      // «Компьютер персональный» не находит: в сентябре 2026 так прошли мимо
      // планы на 3,75 и 3,43 млн, по которым потом подписаны договоры.
      "Компьютер",
      "Моноблок",
      "Ноутбук"
    ]);
    // Мониторы отдел продаж не берёт (13.11.2026), МФУ и принтеры — тоже (17.11.2026, сняли партнёрскую карточку):
    // ни слов, ни кодов 262017.100 / 262018.900 / 262016.300.
    for (const keyword of ["Монитор", "Устройство многофункциональное", "Принтер", "МФУ"]) {
      expect(config.keywords).not.toContain(keyword);
    }
    expect(config.includeTruCodePrefixes).toEqual(["262011.", "262013."]);
    expect(config.excludeKeywords).toEqual([
      "Уголок",
      "Стойка",
      "Калькулятор",
      "Игра",
      "Плинтус",
      "Источник бесперебойного питания",
      "Услуги",
      "Работы",
      "Ремонт",
      "Модернизация",
      "Техническое обслуживание",
      "Пусконаладка",
      "Пусконаладочные",
      "Коммутационная панель"
    ]);
  });

  it("loads both collection statuses without a TRU allow-list from the panels config", () => {
    const config = loadGzPlansConfig("config/gz-plans.json");

    expect(config.statuses).toEqual(["Утвержден", "На проверке камерального контроля"]);
    expect(config.includeTruCodePrefixes).toEqual([]);
  });

  it("searches the daily plans for multimedia systems, but leaves them out of the PK plans", () => {
    // zakup `q` ищет и в названии, и в описании пункта. Без этого слова «Система мультимедийная образовательная»
    // (ЕНС ТРУ 262030.100.000011/13) попадала в сделки лишь случайно: 01.12.2026 два пункта Алакольского района пришли
    // по слову «Панель интерактивная» из описания.
    const daily = loadGzPlansConfig("config/gz-plans.json");
    expect(daily.keywords).toContain("Система мультимедийная");
    expect(daily.minAmount).toBeLessThanOrEqual(1_700_000);
    expect(daily.excludeKeywords.some((stop) => "система мультимедийная образовательная".includes(stop.toLowerCase()))).toBe(false);
    expect(loadGzPlansConfig("config/gz-plans.pk.json").keywords).not.toContain("Система мультимедийная");
  });

  it("searches the daily plans for educational equipment kits, but leaves them out of the PK plans", () => {
    const daily = loadGzPlansConfig("config/gz-plans.json");
    expect(daily.keywords).toContain("Комплект учебного оборудования");
    expect(daily.excludeKeywords.some((stop) => "комплект учебного оборудования".includes(stop.toLowerCase()))).toBe(false);
    expect(loadGzPlansConfig("config/gz-plans.pk.json").keywords).not.toContain("Комплект учебного оборудования");
  });

  it("reads both daily plan searches from zakup.gov.kz", () => {
    // С 13.11.2026 реестр планов procurement.gov.kz не пополняется, новые пункты есть только на zakup.gov.kz.
    expect(loadGzPlansConfig("config/gz-plans.json").source).toBe("zakup");
    expect(loadGzPlansConfig("config/gz-plans.pk.json").source).toBe("zakup");
    // Пункты до 88654473 были в реестре портала; номер исходного пункта для них знал только портал.
    expect(loadGzPlansConfig("config/gz-plans.json").zakupMinPlanPointId).toBe(88654474);
    expect(loadGzPlansConfig("config/gz-plans.pk.json").zakupMinPlanPointId).toBe(88654474);
  });

  it("keeps the portal search as the default source for other configs", () => {
    expect(loadGzPlansConfig(writeTempConfig({ keywords: ["Панель интерактивная"] })).source).toBe("portal");
    expect(() => loadGzPlansConfig(writeTempConfig({ keywords: ["Панель"], source: "ows" }))).toThrow();
  });

  it("loads and validates config from JSON file", () => {
    const configPath = writeTempConfig({
      keywords: ["Панель интерактивная"],
      year: 2026,
      months: [6],
      statuses: ["Утвержден"],
      maxPages: 3
    });

    const config = loadGzPlansConfig(configPath);
    expect(config.keywords).toEqual(["Панель интерактивная"]);
    expect(config.months).toEqual([6]);
    expect(config.statuses).toEqual(["Утвержден"]);
    expect(config.maxPages).toBe(3);
  });

  it("rejects empty keywords array", () => {
    const configPath = writeTempConfig({ keywords: [] });
    expect(() => loadGzPlansConfig(configPath)).toThrow();
  });

  it("reads minAmount and excludeKeywords from the config file", () => {
    const configPath = writeTempConfig({
      keywords: ["Панель интерактивная"],
      minAmount: 500000,
      excludeKeywords: ["Уголок", "Стойка"]
    });

    const config = loadGzPlansConfig(configPath);
    expect(config.minAmount).toBe(500000);
    expect(config.excludeKeywords).toEqual(["Уголок", "Стойка"]);
  });

  it("defaults minAmount to 0 and excludeKeywords to the shared stop-list", () => {
    const configPath = writeTempConfig({ keywords: ["Панель интерактивная"] });
    const config = loadGzPlansConfig(configPath);
    expect(config.minAmount).toBe(0);
    expect(config.excludeKeywords).toContain("Уголок");
  });
});

describe("resolvePlanStatusIds", () => {
  it("resolves status name to goszakup ID", () => {
    expect(resolvePlanStatusIds(["Утвержден"])).toEqual([2]);
  });

  it("resolves the cadastral control status to goszakup ID 444", () => {
    expect(resolvePlanStatusIds(["  на ПРОВЕРКЕ камерального контроля  "])).toEqual([444]);
  });

  it("accepts numeric IDs", () => {
    expect(resolvePlanStatusIds(["2", "5"])).toEqual([2, 5]);
  });

  it("throws on unknown status name", () => {
    expect(() => resolvePlanStatusIds(["Несуществующий"])).toThrow(/Unknown plan status/);
  });

  it("returns empty array for no statuses", () => {
    expect(resolvePlanStatusIds([])).toEqual([]);
  });
});

describe("resolvePlanStatusNames", () => {
  it("resolves ID to canonical status name", () => {
    expect(resolvePlanStatusNames(["2"])).toEqual(["Утвержден"]);
  });

  it("resolves ID 444 to the canonical cadastral control status", () => {
    expect(resolvePlanStatusNames(["444"])).toEqual(["На проверке камерального контроля"]);
  });
});

describe("mergeGzPlansExportOptions", () => {
  it("CLI overrides take precedence over file config", () => {
    const configPath = writeTempConfig({
      keywords: ["Панель интерактивная"],
      months: [6, 7, 8],
      statuses: ["Утвержден"]
    });
    const fileConfig = loadGzPlansConfig(configPath);
    const merged = mergeGzPlansExportOptions(fileConfig, {
      keywords: ["Доска специальная"],
      months: [9],
      statuses: ["Опубликован"]
    });

    expect(merged.keywords).toEqual(["Доска специальная"]);
    expect(merged.months).toEqual([9]);
    expect(merged.statuses).toEqual(["Опубликован"]);
  });

  it("threads minAmount and excludeKeywords into export options", () => {
    const configPath = writeTempConfig({
      keywords: ["Панель интерактивная"],
      minAmount: 500000,
      excludeKeywords: ["Уголок"]
    });
    const merged = mergeGzPlansExportOptions(loadGzPlansConfig(configPath));

    expect(merged.minAmount).toBe(500000);
    expect(merged.excludeKeywords).toEqual(["Уголок"]);
  });

  it("threads the plan source into export options", () => {
    const configPath = writeTempConfig({ keywords: ["Панель интерактивная"], source: "zakup" });

    expect(mergeGzPlansExportOptions(loadGzPlansConfig(configPath)).source).toBe("zakup");
    expect(mergeGzPlansExportOptions(loadGzPlansConfig(writeTempConfig({ keywords: ["Панель"], zakupMinPlanPointId: 5 }))).minPlanPointId).toBe(5);
  });
});

describe("buildPlanSearchUrl", () => {
  it("omits status filter by default (collector filters client-side)", () => {
    const url = buildPlanSearchUrl({
      keyword: "Панель интерактивная",
      year: 2026,
      months: [6]
    });
    expect(url).not.toContain("filter%5Bstatus%5D");
  });

  it("can include status filter when statusIds passed (not used by collector)", () => {
    const url = buildPlanSearchUrl({
      keyword: "Панель интерактивная",
      year: 2026,
      months: [6],
      statusIds: [2]
    });
    expect(url).toContain("filter%5Bstatus%5D%5B%5D=2");
  });
});

describe("matchesPlanStatus", () => {
  it("matches status case-insensitively", () => {
    expect(matchesPlanStatus("утвержден", ["Утвержден"])).toBe(true);
    expect(matchesPlanStatus("Опубликован", ["Утвержден"])).toBe(false);
  });

  it("accepts the cadastral control status regardless of case and padding", () => {
    expect(matchesPlanStatus(
      "  НА ПРОВЕРКЕ КАМЕРАЛЬНОГО КОНТРОЛЯ ",
      ["Утвержден", "На проверке камерального контроля"]
    )).toBe(true);
  });

  it("allows all when filter list is empty", () => {
    expect(matchesPlanStatus("Утвержден", [])).toBe(true);
  });
});
