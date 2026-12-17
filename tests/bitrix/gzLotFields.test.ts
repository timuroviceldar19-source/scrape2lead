import { describe, expect, it } from "vitest";
import {
  addAnnounceNumberToTitle,
  buildLotTitle,
  extractLotFieldsFromComments
} from "../../src/bitrix/gzLotFields.js";

describe("gzLotFields", () => {
  it("includes both lotNumber and announceNumber in TITLE", () => {
    const title = buildLotTitle({
      lotNumber: "88550140-ОИ2",
      announceNumber: "18091172-1",
      customer: "КГУ Школа №21",
      lotName: "Система мультимедийная образовательная"
    });
    expect(title).toBe("[GZ лот 88550140-ОИ2 | 18091172-1] КГУ Школа №21 — Система мультимедийная образовательная");
  });

  it("omits pipe when announceNumber is empty", () => {
    const title = buildLotTitle({
      lotNumber: "88550140-ОИ2",
      announceNumber: "",
      customer: "КГУ Школа №21",
      lotName: "Панель"
    });
    expect(title).toBe("[GZ лот 88550140-ОИ2] КГУ Школа №21 — Панель");
  });

  it("inserts announceNumber into existing GZ лот TITLE and stays idempotent", () => {
    const original = "[GZ лот 88550140-ОИ2] КГУ Школа №21 — Система мультимедийная";
    const updated = addAnnounceNumberToTitle(original, "18091172-1");
    expect(updated).toBe("[GZ лот 88550140-ОИ2 | 18091172-1] КГУ Школа №21 — Система мультимедийная");
    expect(addAnnounceNumberToTitle(updated, "18091172-1")).toBeNull();
  });

  it("extracts announcement number, url, and standard fields from automated comments", () => {
    const comments = [
      "GZ лот: 88978188-ЗЦП1 (Комплект учебного оборудования)",
      "Приём заявок: 2026-12-04 00:00 — 2026-12-08 00:00 (время Алматы)",
      "Объявление: 18055129-1 — Приобретение Комплекта",
      "Заказчик: КГУ Балдырган",
      "Способ закупки: Запрос ценовых предложений",
      "Статус: Опубликован",
      "Количество: 2",
      "Объявление: [url=https://procurement.gov.kz/ru/announce/index/18055129]https://procurement.gov.kz/ru/announce/index/18055129[/url]"
    ].join("\n");

    expect(extractLotFieldsFromComments(comments)).toEqual({
      announceNumber: "18055129-1",
      announceUrl: "https://procurement.gov.kz/ru/announce/index/18055129",
      method: "Запрос ценовых предложений",
      lotName: "Комплект учебного оборудования",
      quantity: "2",
      customer: "КГУ Балдырган",
      status: "Опубликован"
    });
  });

  it("extracts fields from manual lot comments and synthesizes announce URL when absent", () => {
    const comments = [
      "Объявление: 18091172-1 (MEMLEKETTIK SATYP ALU)",
      "Лот: 88550140-ОИ2",
      "Способ закупки: Из одного источника по несостоявшимся закупкам",
      "КТРУ: 262030.100.000013 — Система мультимедийная образовательная (1 шт.)",
      "Статус на портале: Закупка состоялась"
    ].join("\n");

    expect(extractLotFieldsFromComments(comments)).toEqual({
      announceNumber: "18091172-1",
      announceUrl: "https://procurement.gov.kz/ru/announce/index/18091172",
      method: "Из одного источника по несостоявшимся закупкам",
      lotName: "Система мультимедийная образовательная",
      quantity: "1",
      customer: null,
      status: "Закупка состоялась"
    });
  });
});
