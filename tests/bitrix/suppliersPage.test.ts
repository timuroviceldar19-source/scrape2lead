import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { renderSuppliersHtml } from "../../src/bitrix/suppliers/renderPage.js";
import type { SuppliersCatalogPayload } from "../../src/bitrix/suppliers/types.js";

const payload: SuppliersCatalogPayload = {
  generatedAt: "2026-12-20T10:00:00.000Z",
  asOfDate: "2026-12-20",
  usdKztRate: 460,
  totalOffers: 1,
  countsByCategory: { pc: 0, monoblock: 0, laptop: 1, components: 0, panel: 0, printer: 0 },
  feeds: [
    {
      supplier: "Pulser",
      supplierKey: "pulser",
      fileName: "Pulser.xls",
      updatedAt: "2026-12-20T09:00:00.000Z",
      offerCount: 1,
      skippedRows: 0,
      status: "ok"
    }
  ],
  offers: [
    {
      id: "pulser:209901",
      supplier: "Pulser",
      supplierKey: "pulser",
      category: "laptop",
      sku: "209901",
      name: "Model Z15 i5-1235U / 16GB / 512GB",
      priceKzt: 289000,
      stockQty: null,
      stockLabel: "в наличии"
    }
  ]
};

const clientJs = fs.readFileSync(new URL("../../src/bitrix/suppliers/page/suppliers.client.js", import.meta.url), "utf8");
const pageCss = fs.readFileSync(new URL("../../src/bitrix/suppliers/page/suppliers.css", import.meta.url), "utf8");
const html = renderSuppliersHtml(payload);

describe("suppliers page: честные подписи, навигация и гигиена HTML", () => {
  it("подписывает наценку как «Наценка к закупке» и не использует «Оценка маржи»", () => {
    expect(html).toContain("Наценка к закупке");
    expect(html).toContain("(цена − закупка) / закупка");
    expect(html).not.toContain("Оценка маржи");
    expect(clientJs).not.toContain("Оценка маржи");
  });

  it("не обещает автоматический НДС 16%: везде пометка «уточнить», старые формулировки удалены", () => {
    expect(html).toContain("Цена продажи с НДС 16% — уточнить");
    expect(html).toContain("Итого в КП · цена с НДС 16% — уточнить");
    expect(clientJs).toContain("Итого (цена с НДС 16% — уточнить):");
    expect(clientJs).not.toContain("Итого с НДС 16%:");
    expect(clientJs).not.toContain("НДС 16% включён");
    expect(clientJs).not.toContain("с НДС)");
  });

  it("показывает «кол-во не указано» для позиций без числового остатка (stockQty == null)", () => {
    expect(clientJs).toContain("кол-во не указано");
    expect(clientJs).toMatch(/function hasUnknownQty\(offer\) \{\s*return offer\.stockQty == null;/);
    expect(clientJs).toContain("кол-во не указано у ${");
    expect(clientJs).toContain("stock-pill${unknownQty ? \" unknown\" : \"\"}");
  });

  it("calcSellPrice не изменился: cost 100 000 +20% → 120 000, округление вверх до 100 ₸", () => {
    const fnSource = clientJs.match(/function calcSellPrice\(cost, pct\) \{[\s\S]*?\n  \}/);
    expect(fnSource).not.toBeNull();
    const calcSellPrice = new Function(`${fnSource![0]}; return calcSellPrice;`)() as (cost: number, pct: number) => number;
    expect(calcSellPrice(100000, 20)).toBe(120000);
    expect(calcSellPrice(100000, 15)).toBe(115000);
    expect(calcSellPrice(289000, 20)).toBe(346800);
    // 417 * 1.2 = 500.4 → округление вверх до сотен = 600
    expect(calcSellPrice(417, 20)).toBe(600);
  });

  it("навигация содержит все 9 разделов, «Поставщики» отмечен активным", () => {
    const nav = html.match(/<nav class="sections"[\s\S]*?<\/nav>/)?.[0] ?? "";
    const labels = Array.from(nav.matchAll(/<a [^>]*>([^<]+)<\/a>/g)).map((m) => m[1]);
    expect(labels).toEqual(["Сегодня", "Радар", "Выручка", "Финансы", "Фин. отчёты", "Планы", "Рынок", "Конкуренты", "Поставщики"]);
    expect(nav).toContain('href="./fin.html"');
    expect(nav).toContain('href="./fin-reports.html"');
    expect(nav).toContain('href="./#competitors-ip"');
    expect(nav).toMatch(/href="\.\/suppliers\.html"[^>]*aria-current="page"/);
  });

  it("гигиена HTML: один h1, noscript, favicon data-URI, skip-link до шапки и id=\"main\"", () => {
    expect((html.match(/<h1\b/g) || []).length).toBe(1);
    expect(html).toContain('<h1 id="pageTitle">Склады поставщиков</h1>');
    expect(html).toContain("<noscript>");
    expect(html).toContain("нужен JavaScript");
    expect(html).toMatch(/<link rel="icon" href="data:image\/svg\+xml,[^"]+">/);
    expect(html).toContain('<a class="skip-link" href="#main">Перейти к содержимому</a>');
    expect(html.indexOf('class="skip-link"')).toBeLessThan(html.indexOf("<header"));
    expect(html).toMatch(/<main class="page" id="main" tabindex="-1">/);
  });

  it("CSS: адаптивная сетка, прокрутка таблицы внутри .table-wrap, стили skip-link и печати", () => {
    expect(pageCss).toMatch(/\.workspace \{[^}]*grid-template-columns: minmax\(0, 1fr\) 390px;/);
    expect(pageCss).toMatch(/@media \(max-width: 1180px\) \{\s*\.workspace \{ grid-template-columns: minmax\(0, 1fr\); \}/);
    expect(pageCss).toMatch(/\.table-wrap \{[^}]*overflow-x: auto;/);
    expect(pageCss).toMatch(/\.offers-table \{ width: 100%; min-width: 720px;/);
    expect(pageCss).toContain(".skip-link:focus");
    expect(pageCss).toContain("@media print");
    expect(pageCss).toMatch(/@media print \{[\s\S]*\.kp-col[\s\S]*\.table-wrap \{ overflow: visible !important;/);
    expect(pageCss).toContain(".reveal { opacity: 1 !important; transform: none !important; }");
  });
});
