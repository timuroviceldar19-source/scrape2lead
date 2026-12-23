import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkGzQuantityRules,
  classifyGzItem,
  gzQuantityRulesSchema,
  loadGzQuantityRules,
  parseGzAmount,
  parseGzQuantity
} from "../../src/bitrix/gzQuantityRules.js";

const rules = loadGzQuantityRules("config/gz-quantity-rules.json");
// Сумма по умолчанию ниже порога keepFromAmount (2 млн ₸), чтобы проверять именно количество.
const check = (name: string, quantity: string, truCode = "", amount: string | number = "900 000") =>
  checkGzQuantityRules({ name, quantity, truCode, amount }, rules);
const ruleOf = (name: string, truCode = "") => classifyGzItem({ name, truCode }, rules)?.name ?? null;

describe("parseGzQuantity", () => {
  it("reads the portal formats", () => {
    expect(parseGzQuantity("4")).toBe(4);
    expect(parseGzQuantity("1 200")).toBe(1200);
    expect(parseGzQuantity("1 200")).toBe(1200);
    expect(parseGzQuantity("2,000")).toBe(2);
    expect(parseGzQuantity("2.5")).toBe(2.5);
    expect(parseGzQuantity("20 шт")).toBe(20);
    expect(parseGzQuantity(15)).toBe(15);
  });

  it("returns null when there is no number", () => {
    expect(parseGzQuantity("")).toBeNull();
    expect(parseGzQuantity(null)).toBeNull();
    expect(parseGzQuantity(undefined)).toBeNull();
    expect(parseGzQuantity("не указано")).toBeNull();
  });
});

describe("parseGzAmount", () => {
  it("reads plan and lot sums", () => {
    expect(parseGzAmount("4 482 758.60")).toBe(4482758.6);
    expect(parseGzAmount("4\u00a0482\u00a0758,60")).toBe(4482758.6);
    expect(parseGzAmount("2000000")).toBe(2000000);
    expect(parseGzAmount(1500000)).toBe(1500000);
  });

  it("returns null for an empty or broken sum", () => {
    expect(parseGzAmount("")).toBeNull();
    expect(parseGzAmount(null)).toBeNull();
    expect(parseGzAmount("около миллиона")).toBeNull();
  });
});

describe("shipped GZ quantity rules: classification", () => {
  it("treats computers, monoblocks and laptops as PC", () => {
    expect(ruleOf("Компьютер", "262013.000.000011")).toBe("pc");
    expect(ruleOf("Компьютер персональный настольный (моноблок)")).toBe("pc");
    expect(ruleOf("Моноблок 23.8")).toBe("pc");
    expect(ruleOf("Ноутбук", "262011.100.000001")).toBe("pc");
    expect(ruleOf("Бизнес-ноутбук")).toBe("pc");
    expect(ruleOf("Системный блок")).toBe("pc");
    // Название по ЕНС ТРУ: 35 сделок робота за 13.10–13.11.2026.
    expect(ruleOf("Блок системный")).toBe("pc");
    // Лоты, найденные по слову «процессор», — это системные блоки.
    expect(ruleOf("Процессор")).toBe("pc");
    expect(ruleOf("Станция рабочая")).toBe("pc");
    expect(ruleOf("Компьютер в комплекте с монитором")).toBe("pc");
  });

  it("treats every item with a PC code as a PC, whatever its name", () => {
    // 18.11.2026: «Устройство компьютерное» (внутри ноутбук), 1 шт на 520 000 ₸, код 262013 — шаблон «компьютер(?!н)»
    // слово «компьютерное» не узнаёт, и сделку пришлось удалять вручную.
    expect(ruleOf("Устройство компьютерное", "262013.000.000008")).toBe("pc");
    expect(ruleOf("Планшет", "262011.500.000001")).toBe("pc");
    expect(check("Устройство компьютерное", "1", "262013.000.000008", "520 000")).toMatchObject({ allowed: false, ruleName: "pc" });
    // Без кода решает название, как раньше.
    expect(ruleOf("Устройство компьютерное")).toBeNull();
    // Панели и исключения стоят раньше и узнаются по своему коду или названию.
    expect(ruleOf("Интерактивная панель с компьютером", "262013.000.000011")).toBe("panels");
    expect(ruleOf("Монитор", "262017.100.000002")).toBe("monitors");
  });

  it("does not treat a computer class or computer furniture as a PC", () => {
    expect(ruleOf("Комплект оборудования для компьютерного класса")).toBeNull();
    expect(ruleOf("Стол компьютерный")).toBeNull();
    expect(ruleOf("Радар-процессор RP-4.2")).toBeNull();
    expect(ruleOf("Комплект учебного оборудования")).toBe("panels");
    expect(ruleOf("Комплект учебного оборудования (типовой компьютерный)", "329959.900.000019")).toBe("panels");
    expect(check("Комплект учебного оборудования", "1", "329959.900.000019")).toMatchObject({ allowed: true, ruleName: "panels", reason: null });
  });

  it("treats monitors by ENSTRU code or by a name that starts with «Монитор»", () => {
    expect(ruleOf("Монитор", "262017.100.000002")).toBe("monitors");
    expect(ruleOf("Монитор для компьютера")).toBe("monitors");
  });

  it("treats MFU and printers by ENSTRU code or by name", () => {
    expect(ruleOf("Устройство многофункциональное", "262018.900.000001")).toBe("mfu-printers");
    expect(ruleOf("МФУ лазерное A4")).toBe("mfu-printers");
    expect(ruleOf("Принтер", "262016.300.000003")).toBe("mfu-printers");
    expect(ruleOf("Многофункциональное устройство")).toBe("mfu-printers");
  });

  it("keeps a PC bundled with a printer under the PC rule", () => {
    // МФУ и принтеры теперь не заводятся совсем, поэтому слово «принтер» в середине названия не должно уводить ПК в исключение.
    expect(ruleOf("Компьютер в комплекте с принтером", "262013.000.000011")).toBe("pc");
    expect(ruleOf("Ноутбук и МФУ")).toBe("pc");
  });

  it("keeps multimedia systems in the panels group, by name or by ENS TRU code", () => {
    // Отдел продаж ведёт «Систему мультимедийную образовательную» вместе с интерактивными панелями (группа ИП).
    expect(ruleOf("Система мультимедийная образовательная", "262030.100.000013")).toBe("panels");
    expect(ruleOf("Система мультимедийная образовательная")).toBe("panels");
    expect(ruleOf("Мультимедийная система")).toBe("panels");
    // Название лота бывает любым («Согласно технической спецификации»), тогда решает код.
    expect(ruleOf("Согласно технической спецификации", "262030.100.000011")).toBe("panels");
    expect(ruleOf("Согласно технической спецификации", "262030.100.000013")).toBe("panels");
    // Слово «компьютер» в названии системы не уводит её под порог ПК.
    expect(ruleOf("Система мультимедийная образовательная с компьютером")).toBe("panels");
  });

  it("does not let «мультимедийный» turn a laptop or a keyboard into a panel", () => {
    expect(ruleOf("Ноутбук мультимедийный")).toBe("pc");
    expect(ruleOf("Мультимедийная клавиатура")).toBeNull();
    expect(ruleOf("Компьютер", "262013.000.000011")).toBe("pc");
    expect(ruleOf("Компьютер", "262013.000.000013")).toBe("pc");
  });

  it("keeps interactive panels out of every quantity rule", () => {
    expect(ruleOf("Панель интерактивная", "262030.100.000043")).toBe("panels");
    expect(ruleOf("Интерактивная панель с компьютером")).toBe("panels");
    expect(ruleOf("Доска специальная")).toBe("panels");
    expect(ruleOf("Панель жидкокристаллическая")).toBe("panels");
  });
});

describe("shipped GZ quantity rules: decisions", () => {
  it("creates PC deals only from 3 pcs", () => {
    expect(check("Компьютер", "2", "262013.000.000011")).toMatchObject({
      allowed: false, ruleName: "pc", quantity: 2, reason: "pc: количество 2, нужно не меньше 3 или сумма от 2 000 000 ₸"
    });
    expect(check("Ноутбук", "1").allowed).toBe(false);
    expect(check("Моноблок", "3").allowed).toBe(true);
    expect(check("Компьютер", "25").allowed).toBe(true);
  });

  it("never creates monitor deals, whatever the quantity", () => {
    expect(check("Монитор", "100", "262017.100.000002")).toMatchObject({
      allowed: false, ruleName: "monitors", reason: "monitors: такие позиции не заводим"
    });
  });

  it("never creates MFU and printer deals, whatever the quantity or sum", () => {
    // 17.11.2026: партнёрскую карточку по принтерам и МФУ сняли, отрабатывать их больше некому.
    expect(check("Устройство многофункциональное", "190", "262018.900.000006")).toMatchObject({
      allowed: false, ruleName: "mfu-printers", reason: "mfu-printers: такие позиции не заводим"
    });
    // Сделка 57625: «Принтер», 50 шт на 8,75 млн — теперь тоже не заводится.
    expect(check("Принтер", "50", "262016.300.000016", "8 750 000")).toMatchObject({ allowed: false, keptByAmount: false });
    expect(check("МФУ лазерное A4", "20").allowed).toBe(false);
  });

  it("never creates works or services deals, even with panel/PC keywords or high sums", () => {
    // Сделки 60819 и 60689 (23.12.2026): «Работы по ремонту/модернизации компьютерной/периферийной оргтехники/оборудования».
    expect(check("Работы по ремонту/модернизации компьютерной/периферийной оргтехники/оборудования", "1", "", "935 000")).toMatchObject({
      allowed: false, ruleName: "works-services"
    });
    expect(check("Работы по ремонту интерактивной панели", "5", "", "5 000 000")).toMatchObject({
      allowed: false, ruleName: "works-services"
    });
    expect(check("Услуги по техническому обслуживанию компьютеров", "10", "", "3 000 000")).toMatchObject({
      allowed: false, ruleName: "works-services"
    });
    expect(check("Пусконаладочные работы оборудования", "1", "", "4 000 000")).toMatchObject({
      allowed: false, ruleName: "works-services"
    });
    // Легитимные товары со словами «рабочая / рабочее» по-прежнему проходят.
    expect(ruleOf("Рабочая станция")).toBe("pc");
    expect(ruleOf("Станция рабочая")).toBe("pc");
  });

  it("creates small but expensive PC deals from 2 mln tenge", () => {
    // Сделка 48719: «Станция рабочая», 2 шт на 14,1 млн.
    expect(check("Станция рабочая", "2", "", "14 100 000")).toMatchObject({ allowed: true, ruleName: "pc", keptByAmount: true, reason: null });
    expect(check("Ноутбук", "1", "", "2 000 000").allowed).toBe(true);
    expect(check("Ноутбук", "1", "", "1 999 999.99").allowed).toBe(false);
  });

  it("does not let monitors in even when the sum is large", () => {
    // Сделка 48955: «Монитор», 60 шт на 5,1 млн.
    expect(check("Монитор", "60", "262017.100.000000", "5 100 000")).toMatchObject({ allowed: false, keptByAmount: false });
  });

  it("falls back to the quantity rule when the sum cannot be read", () => {
    expect(check("Компьютер", "2", "", "")).toMatchObject({ allowed: false, keptByAmount: false });
  });

  it("leaves panels and unclassified items without a quantity limit", () => {
    expect(check("Панель интерактивная", "1")).toMatchObject({ allowed: true, ruleName: "panels", reason: null });
    expect(check("Комплект оборудования для компьютерного класса", "1")).toMatchObject({ allowed: true, ruleName: null });
  });

  it("creates deals for the Turkestan multimedia lots of 02–03.12.2026, small ones included", () => {
    // Лоты ЗЦП «Система мультимедийная образовательная»: от 2 до 20 систем по 1,7 млн ₸, код 262030.100.000013.
    for (const [quantity, amount] of [["20", "34 000 000.00"], ["8", "13 600 000.00"], ["3", "5 100 000.00"], ["2", "3 400 000.00"]]) {
      expect(check("Система мультимедийная образовательная", quantity, "262030.100.000013", amount))
        .toMatchObject({ allowed: true, ruleName: "panels", reason: null, warning: null });
    }
    // Одна система на 900 тыс. ₸ — тоже заводится: у панелей порога нет.
    expect(check("Система мультимедийная образовательная", "1", "262030.100.000013")).toMatchObject({ allowed: true, ruleName: "panels" });
    // Ноутбук «мультимедийный» по-прежнему под порогом ПК.
    expect(check("Ноутбук мультимедийный", "1")).toMatchObject({ allowed: false, ruleName: "pc" });
  });

  it("creates the deal with a warning when the quantity cannot be read", () => {
    expect(check("Компьютер", "")).toMatchObject({
      allowed: true, ruleName: "pc", reason: null,
      warning: "pc: количество не прочитано (пусто), сделка заводится"
    });
  });

  it("treats a zero quantity as unknown, not as zero pieces", () => {
    // Сделка 41533: «Компьютер», 0 шт на 500 млн.
    expect(check("Компьютер", "0")).toMatchObject({
      allowed: true, ruleName: "pc", warning: "pc: количество не прочитано (0), сделка заводится"
    });
  });
});

describe("gzQuantityRulesSchema", () => {
  it("rejects a rule without a matcher", () => {
    expect(() => gzQuantityRulesSchema.parse({ rules: [{ name: "bad", minQuantity: 3 }] }))
      .toThrow(/truCodePrefixes and\/or namePatterns/);
  });

  it("rejects keepFromAmount without minQuantity", () => {
    expect(() => gzQuantityRulesSchema.parse({ rules: [{ name: "bad", namePatterns: ["x"], exclude: true, keepFromAmount: 1 }] }))
      .toThrow(/keepFromAmount works only together with minQuantity/);
  });

  it("rejects a broken regular expression", () => {
    expect(() => gzQuantityRulesSchema.parse({ rules: [{ name: "bad", namePatterns: ["("] }] }))
      .toThrow(/invalid name pattern/);
  });

  it("fails loudly when the config file is missing", () => {
    const missing = path.join(os.tmpdir(), `gz-quantity-missing-${process.pid}.json`);
    expect(fs.existsSync(missing)).toBe(false);
    expect(() => loadGzQuantityRules(missing)).toThrow(/cannot read/);
  });
});

describe("shipped collectors and quantity rules agree", () => {
  const keywordsOf = (file: string) => (JSON.parse(fs.readFileSync(file, "utf8")) as { keywords: string[] }).keywords;

  it("puts every PK plan keyword under the PC limit, never under an excluded rule", () => {
    for (const keyword of keywordsOf("config/gz-plans.pk.json")) expect(ruleOf(keyword)).toBe("pc");
  });

  it("keeps the panel plan keywords free of any limit", () => {
    for (const keyword of keywordsOf("config/gz-plans.json")) expect(ruleOf(keyword)).toBe("panels");
  });

  it("keeps the panel lot keywords free of any limit", () => {
    const panels = keywordsOf("config/gz-lots-computers.json").filter((keyword) => /панел|доска/i.test(keyword));
    expect(panels.length).toBeGreaterThan(0);
    for (const keyword of panels) expect(ruleOf(keyword)).toBe("panels");
  });

  it("keeps the multimedia keyword and codes of the daily lots free of any limit", () => {
    const lots = JSON.parse(fs.readFileSync("config/gz-lots-computers.json", "utf8")) as { keywords: string[]; nstruCodes: string[] };
    const keywords = lots.keywords.filter((keyword) => /мультимедий/i.test(keyword));
    expect(keywords.length).toBeGreaterThan(0);
    for (const keyword of keywords) expect(ruleOf(keyword)).toBe("panels");
    const codes = lots.nstruCodes.filter((code) => code.startsWith("262030.100.00001"));
    expect(codes).toEqual(["262030.100.000011", "262030.100.000013"]);
    // Лот, найденный по коду, приходит в правила с этим кодом (`lotTruCode` берёт его из запроса), название может быть любым.
    for (const code of codes) expect(ruleOf("Согласно технической спецификации", code)).toBe("panels");
  });

  it("includes interactive panel, board and education-kit ENSTRU codes in daily lots without quantity limits", () => {
    const lots = JSON.parse(fs.readFileSync("config/gz-lots-computers.json", "utf8")) as { nstruCodes: string[] };
    for (const code of ["262030.100.000021", "262030.100.000043", "329959.900.000019"]) {
      expect(lots.nstruCodes).toContain(code);
      expect(ruleOf("Государственные закупки товара", code)).toBe("panels");
      expect(check("Государственные закупки товара", "1", code)).toMatchObject({ allowed: true, ruleName: "panels" });
    }
  });
});

describe("push scripts apply the quantity rules only to new deals", () => {
  it("plans: checks the rules only when the row would create a deal", () => {
    const source = fs.readFileSync("scripts/bitrix-push-gz-deals.mts", "utf8");
    expect(source).toContain("loadGzQuantityRules(args.quantityRulesPath)");
    expect(source).toMatch(/baseAction === "create"\s*\?\s*checkGzQuantityRules/);
    expect(source).toContain("quantity: row.quantity, amount: row.amount }");
    expect(source).toContain("filtered=${count(\"filtered\")}");
  });

  it("lots: checks the rules only for lots without a deal", () => {
    const source = fs.readFileSync("scripts/bitrix-push-gz-lots.mts", "utf8");
    expect(source).toContain("loadGzQuantityRules(args.quantityRulesPath)");
    expect(source).toMatch(/if \(!existingDeals\[rowIndex\]\) \{\s*const quantity = checkGzQuantityRules/);
    expect(source).toContain("quantity: row.quantity, amount: row.amount }");
    expect(source).toContain("filtered=${stats.filtered}");
  });
});
