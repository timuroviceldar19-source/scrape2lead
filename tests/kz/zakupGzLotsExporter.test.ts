import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateLotDealUpdate } from "../../src/bitrix/gzLotSync.js";
import { exportZakupLotsByNstru } from "../../src/kz/zakupGzLotsExporter.js";

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zakup-lots-test-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("exportZakupLotsByNstru", () => {
  it("filters by status/amount/exclude, deduplicates by lot_number, and writes workbook", async () => {
    const mockFetch = vi.fn().mockImplementation(async (input: string | URL) => {
      const url = new URL(String(input));
      const q = url.searchParams.get("q");
      const results =
        q === "262013.000.000011"
          ? [
              {
                id: 1,
                external_id: 44100001,
                announcement_external_id: 18090001,
                announcement_number: "18090001-1",
                announcement_name_ru: "Покупка ПК",
                lot_number: "89500001-ЗЦП1",
                name_ru: "Компьютер",
                organization_name: "КГУ Школа №1",
                quantity: 10,
                total_price: 5_000_000,
                purchase_method_name: "Запрос ценовых предложений",
                status_name: "Опубликован (прием ценовых предложений)",
                system: { id: 1 },
                customers: [{ id: 100, name_ru: "КГУ Школа №1", bin: "010203040506" }]
              },
              {
                id: 2,
                external_id: 44100002,
                lot_number: "89500002-ЗЦП1",
                name_ru: "Компьютер",
                total_price: 300_000,
                status_name: "Опубликован",
                system: { id: 1 }
              },
              {
                id: 3,
                external_id: 44100003,
                lot_number: "89500003-ЗЦП1",
                name_ru: "Компьютер",
                total_price: 5_000_000,
                status_name: "Закупка состоялась",
                system: { id: 1 }
              },
              {
                id: 4,
                external_id: 44100004,
                lot_number: "89500004-ЗЦП1",
                name_ru: "Услуги по ремонту компьютера",
                total_price: 5_000_000,
                status_name: "Опубликован",
                system: { id: 1 }
              }
            ]
          : [
              // Duplicate lot_number returned by second query
              {
                id: 1,
                external_id: 44100001,
                announcement_external_id: 18090001,
                announcement_number: "18090001-1",
                lot_number: "89500001-ЗЦП1",
                name_ru: "Компьютер",
                total_price: 5_000_000,
                status_name: "Опубликован",
                system: { id: 1 }
              }
            ];
      return new Response(JSON.stringify({ count: results.length, next: null, previous: null, results }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });

    const outPath = path.join(makeTmpDir(), "lots.xlsx");
    const result = await exportZakupLotsByNstru({
      nstruCodes: ["262013.000.000011"],
      keywords: ["компьютер"],
      year: 2026,
      statuses: ["Опубликован"],
      minAmount: 500_000,
      excludeKeywords: ["Услуги"],
      outPath,
      pauseMs: 0,
      zakup: { fetchFn: mockFetch as unknown as typeof fetch, pauseMs: 0 }
    });

    expect(result.rows).toBe(1);
    expect(result.successfulQueries).toBe(2);
    expect(result.skippedQueries).toEqual([]);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(outPath);
    const ws = wb.worksheets[0]!;
    expect(ws.rowCount).toBe(2);
    expect(String(ws.getRow(2).getCell(3).value)).toBe("89500001-ЗЦП1");
    expect(String(ws.getRow(2).getCell(5).value)).toBe("18090001-1");
    // Customer URL must point to valid zakup.gov.kz /registry/pipp/:id (not broken /organizations/:id).
    const customerCell = ws.getRow(2).getCell(14).value as { hyperlink?: string; text?: string } | string;
    const customerUrl = typeof customerCell === "object" && customerCell ? customerCell.hyperlink ?? customerCell.text : String(customerCell);
    expect(customerUrl).toBe("https://zakup.gov.kz/registry/pipp/100");
  });

  it("uses valid zakup.gov.kz announcement and lot search fallbacks when external IDs are missing", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          count: 1,
          next: null,
          previous: null,
          results: [
            {
              id: 62226382,
              announcement_id: 41862539,
              announcement_number: "18106133-1",
              lot_number: "88362802-ЗЖ2",
              name_ru: "Ноутбук",
              total_price: 2_500_000,
              status_name: "Опубликован",
              system: { id: 1 },
              customers: [{ id: 554741, name_ru: "РГУ ДУИС" }]
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const outPath = path.join(makeTmpDir(), "lots-fallback.xlsx");
    await exportZakupLotsByNstru({
      nstruCodes: ["262011.100.000004"],
      year: 2026,
      statuses: ["Опубликован"],
      minAmount: 500_000,
      outPath,
      pauseMs: 0,
      zakup: { fetchFn: mockFetch as unknown as typeof fetch, pauseMs: 0 }
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(outPath);
    const ws = wb.worksheets[0]!;
    const cellHref = (col: number) => {
      const v = ws.getRow(2).getCell(col).value as { hyperlink?: string; text?: string } | string;
      return typeof v === "object" && v ? v.hyperlink ?? v.text : String(v);
    };
    expect(cellHref(12)).toBe("https://zakup.gov.kz/announcement/41862539#lot-62226382");
    expect(cellHref(13)).toBe("https://zakup.gov.kz/announcement/41862539");
    expect(cellHref(14)).toBe("https://zakup.gov.kz/registry/pipp/554741");
  });

  it("uses enstrus[0].name_ru when open-tender lot name_ru is null and trims lot_number", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          count: 1,
          next: null,
          previous: null,
          results: [
            {
              id: 62171355,
              external_id: 44104676,
              announcement_id: 41355463,
              announcement_external_id: 18079831,
              announcement_number: "18079831-1",
              announcement_name_ru: "Повторная государственная закупка интерактивной панели",
              lot_number: "84001262-ОК3 ",
              name_ru: null,
              enstru_key: "262030.100.000021",
              enstrus: [{ code: "262030.100.000021", name_ru: "Панель интерактивная" }],
              organization_name: 'РГП "Казаэронавигация"',
              quantity: 24,
              total_price: 23_700_000,
              purchase_method_name: "Открытый конкурс",
              status_name: "Опубликован (прием заявок)",
              system: { id: 1 },
              customers: [{ id: 5716, name_ru: 'РГП "Казаэронавигация"', bin: "130940015918" }]
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const outPath = path.join(makeTmpDir(), "lots-open-tender.xlsx");
    const result = await exportZakupLotsByNstru({
      nstruCodes: ["262030.100.000021"],
      year: 2026,
      statuses: ["Опубликован (прием заявок)"],
      minAmount: 500_000,
      outPath,
      pauseMs: 0,
      zakup: { fetchFn: mockFetch as unknown as typeof fetch, pauseMs: 0 }
    });
    expect(result.rows).toBe(1);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(outPath);
    const ws = wb.worksheets[0]!;
    expect(String(ws.getRow(2).getCell(3).value)).toBe("84001262-ОК3");
    expect(String(ws.getRow(2).getCell(4).value)).toBe("Панель интерактивная");
    expect(String(ws.getRow(2).getCell(5).value)).toBe("18079831-1");
  });

  it("drops works (purchase_subject_id=[2]) and services ([3]) while keeping goods ([1])", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          count: 3,
          next: null,
          previous: null,
          results: [
            {
              id: 62236573,
              external_id: 44120001,
              announcement_external_id: 18112098,
              announcement_number: "18112098-1",
              lot_number: "89569861-ЗЦП1",
              name_ru: "Работы по ремонту/модернизации компьютерной/периферийной оргтехники/оборудования",
              enstru_key: "951110.000.000001",
              purchase_subject_id: [2],
              total_price: 935_000,
              status_name: "Опубликован (прием ценовых предложений)",
              system: { id: 1 }
            },
            {
              id: 62236574,
              external_id: 44120002,
              announcement_external_id: 18112099,
              announcement_number: "18112099-1",
              lot_number: "89569862-ЗЦП1",
              name_ru: "Услуги по техническому обслуживанию компьютеров",
              purchase_subject_id: [3],
              total_price: 1_200_000,
              status_name: "Опубликован",
              system: { id: 1 }
            },
            {
              id: 62236575,
              external_id: 44120003,
              announcement_external_id: 18112100,
              announcement_number: "18112100-1",
              lot_number: "89569863-ЗЦП1",
              name_ru: "Компьютер",
              purchase_subject_id: [1],
              total_price: 1_500_000,
              status_name: "Опубликован",
              system: { id: 1 }
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const outPath = path.join(makeTmpDir(), "lots-goods-only.xlsx");
    const result = await exportZakupLotsByNstru({
      keywords: ["компьютер"],
      year: 2026,
      statuses: ["Опубликован", "Опубликован (прием ценовых предложений)"],
      minAmount: 500_000,
      outPath,
      pauseMs: 0,
      zakup: { fetchFn: mockFetch as unknown as typeof fetch, pauseMs: 0 }
    });
    expect(result.rows).toBe(1);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(outPath);
    expect(String(wb.worksheets[0]!.getRow(2).getCell(3).value)).toBe("89569863-ЗЦП1");
  });

  it("drops expired lots by offer_end_date and emits valid zakupAnnouncementUrl", async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          count: 2,
          next: null,
          previous: null,
          results: [
            {
              id: 1,
              external_id: 44110001,
              announcement_id: 90001,
              announcement_external_id: 18090001,
              announcement_number: "18090001-1",
              lot_number: "90000001-ЗЦП1",
              name_ru: "Ноутбук",
              total_price: 2_000_000,
              status_name: "Опубликован",
              offer_end_date: "2026-12-20T06:00:00+00:00",
              system: { id: 1 }
            },
            {
              id: 2,
              external_id: 44110002,
              announcement_id: 90002,
              announcement_external_id: 18090002,
              announcement_number: "18090002-1",
              lot_number: "90000002-ЗЦП1",
              name_ru: "Ноутбук",
              total_price: 2_500_000,
              status_name: "Опубликован",
              offer_end_date: "2026-12-28T06:00:00+00:00",
              system: { id: 1 }
            }
          ]
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    const outPath = path.join(makeTmpDir(), "lots-expiry.xlsx");
    const result = await exportZakupLotsByNstru({
      nstruCodes: ["262011.100.000002"],
      year: 2026,
      statuses: ["Опубликован"],
      minAmount: 500_000,
      now: new Date("2026-12-25T09:00:00Z"),
      outPath,
      pauseMs: 0,
      zakup: { fetchFn: mockFetch as unknown as typeof fetch, pauseMs: 0 }
    });
    expect(result.rows).toBe(1);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(outPath);
    const ws = wb.worksheets[0]!;
    expect(String(ws.getRow(2).getCell(3).value)).toBe("90000002-ЗЦП1");
    const cellHref = (col: number) => {
      const v = ws.getRow(2).getCell(col).value as { hyperlink?: string; text?: string } | string;
      return typeof v === "object" && v ? v.hyperlink ?? v.text : String(v);
    };
    expect(cellHref(12)).toBe("https://zakup.gov.kz/announcement/90002#lot-2");
    expect(cellHref(13)).toBe("https://zakup.gov.kz/announcement/90002");
  });
});

describe("evaluateLotDealUpdate status regression guard", () => {
  it("does not overwrite terminal status with Опубликован", () => {
    const res = evaluateLotDealUpdate(
      {
        ID: "59377",
        COMPANY_ID: "123",
        STAGE_SEMANTIC_ID: "P",
        CLOSED: "N",
        UF_CRM_6627AEBD85B4D: "Отменен",
        BEGINDATE: "2026-12-07",
        CLOSEDATE: "2026-12-09",
        COMMENTS: "GZ лот: 44073984-ОЛ-ЗЦП1\nПриём заявок: 2026-12-07 09:00 — 2026-12-09 09:00\nСтатус: Отменен"
      },
      { lotNumber: "44073984-ОЛ-ЗЦП1", status: "Опубликован" },
      null,
      null
    );
    expect(res.action).toBe("existing");
    expect(res.updateFields).toBeNull();
  });

  it("still updates Опубликован to Закупка состоялась", () => {
    const res = evaluateLotDealUpdate(
      {
        ID: "59169",
        COMPANY_ID: "123",
        STAGE_SEMANTIC_ID: "P",
        CLOSED: "N",
        UF_CRM_6627AEBD85B4D: "Опубликован",
        BEGINDATE: "2026-12-04",
        CLOSEDATE: "2026-12-08",
        COMMENTS: "GZ лот: 88978188-ЗЦП1\nПриём заявок: 2026-12-04 00:00 — 2026-12-08 00:00\nСтатус: Опубликован"
      },
      { lotNumber: "88978188-ЗЦП1", status: "Закупка состоялась" },
      null,
      null
    );
    expect(res.action).toBe("update");
    expect(res.updateFields?.UF_CRM_6627AEBD85B4D).toBe("Закупка состоялась");
  });
});
