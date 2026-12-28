import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chromium, type Browser } from "playwright";
import { fixture } from "../fixtures/sales-pult/contracts.js";
import { radarMissedView } from "../fixtures/sales-pult/radarMissed.js";
import { attachRegisterContracts } from "../../src/bitrix/salesPult/contracts.js";
import { buildRegisterView } from "../../src/bitrix/salesPult/register/buildView.js";
import { renderPultHtml, renderRegisterHtml, type RegisterPagePayload } from "../../src/bitrix/salesPult/site.js";
import { buildManagerVariant, renderManagerVariant } from "../../src/bitrix/salesPult/variants/manager.js";
import { buildMarketGroupView } from "../../src/kz/market/aggregate.js";
import { loadMarketConfig } from "../../src/kz/market/config.js";
import type { MarketUnit } from "../../src/kz/market/types.js";
import type { SalesPultPayload } from "../../src/bitrix/salesPult/types.js";

vi.setConfig({ testTimeout: 30_000 });

function buildSamplePayload(): {
  payload: SalesPultPayload;
  reg: RegisterPagePayload;
  aliases: Record<string, string>;
} {
  const f = fixture();
  f.payload.asOfDate = "2026-10-29";
  f.payload.generatedAt = "2026-10-29 14:30 (UTC+5)";
  attachRegisterContracts(f.payload, f.register, f.deals, f.aliases);

  const cfg = loadMarketConfig();
  const sampleUnits: MarketUnit[] = [
    {
      id: 1,
      month: "2026-09",
      date: "2026-09-15",
      group: "ИП",
      code: "262030.100.000021",
      kind: "Интерактивные панели",
      sum: 50000000,
      qty: 50,
      price: 1000000,
      supplier: "061140003942",
      customer: "111111111111",
      supplierName: 'ТОО "F3.kz"',
      customerName: "Тестовый заказчик 1",
      method: "Открытый конкурс",
      us: true
    },
    {
      id: 2,
      month: "2026-10",
      date: "2026-10-10",
      group: "ИП",
      code: "262030.100.000021",
      kind: "Интерактивные панели",
      sum: 80000000,
      qty: 80,
      price: 1000000,
      supplier: "061140003942",
      customer: "111111111111",
      supplierName: 'ТОО "F3.kz"',
      customerName: "Тестовый заказчик 1",
      method: "Открытый конкурс",
      us: true
    }
  ];

  f.payload.market = {
    educationPending: {},
    asOf: "2026-10-29",
    months: ["2026-09", "2026-10"],
    ip: buildMarketGroupView("ИП", sampleUnits, "2026-10-29", cfg),
    kt: buildMarketGroupView("КТ", sampleUnits, "2026-10-29", cfg),
    updatedAt: "2026-10-29"
  };

  // Алия ("s") имеет срочную ошибку CRM и сигналы; Борис ("t") — не имеет срочных пунктов.
  if (f.payload.contractSource) {
    f.payload.contractSource.signals = f.payload.contractSource.signals.filter(
      (sig) => !sig.text.includes("Борис")
    );
  }
  f.payload.outcomeMismatches = [
    {
      id: "701",
      title: "Выдуманная сделка 1",
      amount: 1000,
      managerId: "s",
      managerName: "Алия Тестовая",
      outcome: "won:000000000001/1"
    }
  ];

  // Запас задач/долгов, чтобы страница прокручивалась до #signals на 1440 и 375 px.
  f.payload.groups[0].managers[0].topTasks = Array.from({ length: 4 }, (_, i) => ({
    id: `t-${i + 1}`,
    dealId: `90${i + 1}`,
    title: `Выдуманная задача ${i + 1}`,
    deadline: "2026-10-28",
    amount: 50000,
    isOverdue: true,
    overdueDays: 2,
    rank: i + 1,
    kind: "overdue" as const,
    group: 1 as const
  }));

  const closed = structuredClone(f.payload);
  closed.closedMonth = true;
  closed.asOfDate = "2026-09-30";
  closed.generatedAt = "2026-09-30 23:59 (UTC+5)";
  closed.closedMonths = undefined;
  f.payload.closedMonths = { "2026-09": closed };

  const reg: RegisterPagePayload = {
    asOfDate: f.payload.asOfDate,
    generatedAt: f.payload.generatedAt,
    portal: f.payload.portal,
    register: f.register,
    reconciliation: f.payload.contractSource?.reconciliation
  };
  return { payload: f.payload, reg, aliases: f.aliases };
}

describe("wave 1 shell: urgent jump, TV removal & auto-refresh", () => {
  let browser: Browser;
  let server: http.Server;
  let baseUrl: string;
  let tempDir: string;
  const routes = new Map<string, string>();

  beforeAll(async () => {
    const sample = buildSamplePayload();
    const emptyPayload = structuredClone(sample.payload);
    emptyPayload.outcomeMismatches = [];
    if (emptyPayload.contractSource) {
      emptyPayload.contractSource.signals = [];
    }

    const viewerAliya = renderManagerVariant(
      buildManagerVariant({
        pult: sample.payload,
        reg: sample.reg,
        planDeals: [],
        managerId: "s",
        aliases: sample.aliases
      })!
    );
    const viewerBoris = renderManagerVariant(
      buildManagerVariant({
        pult: sample.payload,
        reg: sample.reg,
        planDeals: [],
        managerId: "t",
        aliases: sample.aliases
      })!
    );

    routes.set("/index.html", renderPultHtml(sample.payload));
    routes.set("/empty.html", renderPultHtml(emptyPayload));
    routes.set("/viewer-urgent.html", viewerAliya.detail);
    routes.set("/viewer-clean.html", viewerBoris.detail);

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pult-wave1-shell-"));
    fs.writeFileSync(path.join(tempDir, "index.html"), routes.get("/index.html")!, "utf8");

    server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      const html = routes.get(reqUrl.pathname === "/" ? "/index.html" : reqUrl.pathname);
      if (!html) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(html);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Failed to bind server");
    baseUrl = `http://127.0.0.1:${addr.port}`;

    browser = await chromium.launch({ headless: true });
  });

  afterAll(async () => {
    await browser?.close();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  for (const width of [1440, 375]) {
    it(`jumps from #month to #signals via keyboard without sticky overlap at ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: "reduce" });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      try {
        await page.goto(`${baseUrl}/index.html#pult`);
        const btn = page.locator("#urgentJumpBtn");
        expect(await btn.isVisible()).toBe(true);
        expect(await btn.innerText()).toContain("К срочному");

        await btn.focus();
        await page.keyboard.press("Enter");

        await page.waitForFunction(() => window.scrollY > 0);
        const geom = await page.evaluate(() => {
          const bar = document.querySelector(".bar")!.getBoundingClientRect();
          const dateline = document.querySelector(".dateline")!.getBoundingClientRect();
          const signals = document.getElementById("signals")!.getBoundingClientRect();
          const heading = document.querySelector("#signals h2")!.getBoundingClientRect();
          return {
            stickyBottom: Math.max(bar.bottom, dateline.bottom),
            signalsTop: signals.top,
            headingTop: heading.top,
            overflow: document.documentElement.scrollWidth > innerWidth
          };
        });
        expect(geom.overflow).toBe(false);
        expect(geom.signalsTop).toBeGreaterThanOrEqual(geom.stickyBottom - 1);
        expect(geom.headingTop).toBeGreaterThanOrEqual(geom.stickyBottom - 1);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

    it(`hides urgent jump when no urgent items, in myMgr without urgent items, closed month; key T does not enter TV at ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      try {
        // 1. Нет срочных пунктов вообще -> «Срочного нет», ссылки нет.
        await page.goto(`${baseUrl}/empty.html#pult`);
        expect(await page.locator("#signals").innerText()).toContain("Срочного нет");
        expect(await page.locator("#urgentJumpBtn").count()).toBe(0);

        // 2. Режим «Я — ...» на полной странице: у Бориса ("t") нет срочных пунктов -> «У вас нет срочных пунктов», перехода нет.
        await page.goto(`${baseUrl}/index.html#pult`);
        expect(await page.locator("#urgentJumpBtn").count()).toBe(1);
        await page.selectOption("#meSelect", "t");
        expect(await page.locator("#signals").innerText()).toContain("У вас нет срочных пунктов");
        expect(await page.locator("#urgentJumpBtn").count()).toBe(0);

        // У Алии ("s") есть срочный пункт -> переход появляется.
        await page.selectOption("#meSelect", "s");
        expect(await page.locator("#urgentJumpBtn").count()).toBe(1);

        // 3. Закрытый месяц -> #signals скрыт, перехода нет.
        await page.selectOption("#monthSelect", "2026-09");
        expect(await page.locator("#signals").isVisible()).toBe(false);
        expect(await page.locator("#urgentJumpBtn").count()).toBe(0);

        // Возврат на текущий месяц -> переход снова появляется.
        await page.selectOption("#monthSelect", "2026-10");
        expect(await page.locator("#urgentJumpBtn").count()).toBe(1);

        // 4. ТВ-режима больше нет: клавиша T ничего не меняет, кнопка перехода остаётся.
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.keyboard.press("t");
        expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
        expect(await page.locator("#urgentJumpBtn").count()).toBe(1);
        expect(new URL(page.url()).searchParams.get("tv")).toBeNull();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

    it(`respects viewer role for urgent jump; T does nothing and ?tv=1 is ignored at ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      try {
        // Viewer без срочных пунктов (Борис) -> перехода нет.
        await page.goto(`${baseUrl}/viewer-clean.html`);
        expect(await page.locator("#signals").innerText()).toContain("У вас нет срочных пунктов");
        expect(await page.locator("#urgentJumpBtn").count()).toBe(0);

        // Viewer со срочными пунктами (Алия) -> переход есть и работает с клавиатуры.
        await page.goto(`${baseUrl}/viewer-urgent.html`);
        expect(await page.locator("#urgentJumpBtn").count()).toBe(1);
        await page.locator("#urgentJumpBtn").focus();
        await page.keyboard.press("Space");
        await page.waitForFunction(() => window.scrollY > 0);

        // Клавиша T больше не включает ТВ и не добавляет ?tv=1; viewer остаётся с ограниченным доступом.
        await page.keyboard.press("t");
        expect(new URL(page.url()).searchParams.get("tv")).toBeNull();
        expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
        expect(await page.locator("#meSelect").isDisabled()).toBe(true);
        expect(await page.locator("#urgentJumpBtn").count()).toBe(1);
        expect(await page.locator("#tvBtn, #scenes, .tv-cycle").count()).toBe(0);

        // Прямой вход с ?tv=1 ведёт себя как обычная страница (без body.tv и сцен).
        await page.goto(`${baseUrl}/viewer-urgent.html?tv=1#pult`);
        expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
        expect(await page.locator("#tvBtn, #scenes, .tv-cycle").count()).toBe(0);
        expect(await page.locator("#tab-pult").getAttribute("class")).toContain("on");
        await page.keyboard.press("t");
        expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
        await page.reload();
        expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
        expect(await page.locator("#meSelect").isDisabled()).toBe(true);
        expect(await page.locator("#urgentJumpBtn").count()).toBe(1);

        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
  }

  it("TV mode is completely removed: no controls or scenes, ?tv=1 behaves like normal page, key T does nothing", async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    try {
      // 1. В разметке и на обычной странице нет ТВ-кнопки, сцен, прогресс-бара и автопереключения.
      await page.goto(`${baseUrl}/index.html#pult`);
      expect(await page.locator("#tab-pult").getAttribute("class")).toContain("on");
      expect(await page.locator("#tvBtn, #scenes, .tv-cycle, #tvCycle").count()).toBe(0);
      expect(await page.locator("#foot").innerText()).toContain("клавиши 1 2 3");
      expect(await page.locator("#foot").innerText()).not.toContain("и T");
      expect(await page.evaluate(() => document.querySelectorAll(".scene").length)).toBe(0);

      // Старый hash рынка (#ip) на главной больше не открывает вкладку: мягкий переход на «Сегодня».
      await page.evaluate(() => { location.hash = "#ip/2026-09"; });
      await page.waitForFunction(() => location.hash === "#pult/2026-10");
      expect(await page.locator("#tab-pult").getAttribute("class")).toContain("on");
      expect(await page.locator("#tab-ip, #tab-kt").count()).toBe(0);

      await page.keyboard.press("t");
      expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
      expect(new URL(page.url()).searchParams.get("tv")).toBeNull();
      expect(await page.locator("#tab-pult").getAttribute("class")).toContain("on");
      expect(await page.evaluate(() => document.querySelectorAll(".scene").length)).toBe(0);

      // 2. Прямая ссылка ?tv=1 не включает ТВ-режим: старый hash рынка ведёт на «Сегодня», сцены и таймеры не запускаются.
      await page.goto(`${baseUrl}/index.html?tv=1#ip/2026-09`);
      expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
      await page.waitForFunction(() => location.hash === "#pult/2026-10");
      expect(await page.locator("#tab-pult").getAttribute("class")).toContain("on");
      expect(await page.locator("#tab-ip, #tab-kt").count()).toBe(0);
      expect(await page.locator("#tvBtn, #scenes, .tv-cycle, #tvCycle").count()).toBe(0);
      expect(await page.evaluate(() => document.querySelectorAll(".scene").length)).toBe(0);
      expect(await page.evaluate(() => {
        const pageEl = document.querySelector(".page") as HTMLElement | null;
        return { zoom: pageEl?.style.zoom || "", scenes: document.querySelectorAll("#scenes i").length };
      })).toEqual({ zoom: "", scenes: 0 });

      // hashchange работает как в обычном SPA (раньше в ТВ он игнорировался).
      await page.evaluate(() => { location.hash = "#pult/2026-10"; });
      await page.waitForFunction(() => document.getElementById("tab-pult")?.classList.contains("on"));
      expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
      expect(new URL(page.url()).hash).toBe("#pult/2026-10");

      // Перезагрузка с ?tv=1 не включает ТВ.
      await page.reload();
      expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
      expect(await page.locator("#tab-pult").getAttribute("class")).toContain("on");
      expect(await page.locator("#tvBtn, #scenes, .tv-cycle").count()).toBe(0);

      // 3. Клавиша T (включая ввод в поле и раскладку) ничего не делает; обычные горячие клавиши 1 2 3 работают.
      await page.locator("#searchBtn").click();
      await page.locator("#quickSearchInput").press("t");
      expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
      await page.keyboard.press("Escape");
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.keyboard.press("2");
      expect(await page.locator('#periodsNav button[data-p="week"]').getAttribute("aria-pressed")).toBe("true");
      expect(new URL(page.url()).hash).toBe("#pult/2026-10");
      expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);

      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  describe("W1-A/C/E/F/J: роутер, роль менеджера, свежесть и гигиена", () => {
    beforeAll(() => {
      // Полный пульт с «Радаром» для диплинков W1-A.
      const rf = fixture();
      rf.payload.asOfDate = "2026-10-29";
      rf.payload.generatedAt = "2026-10-29 14:30 (UTC+5)";
      attachRegisterContracts(rf.payload, rf.register, rf.deals, rf.aliases);
      rf.payload.radar = radarMissedView();
      routes.set("/radar.html", renderPultHtml(rf.payload));

      // Полный пульт с партнёрской продажей для расшифровки договоров W1-C.
      const pf = fixture([{ id: "d4", title: "Каппа", amount: 2000000, assignedById: "s", stageSemanticId: "S" }]);
      const partnerRegister = buildRegisterView({
        fileName: "ОП тест.xlsx", asOf: "2026-10-28", month: "2026-10",
        rows: [...pf.rows, { ...pf.rows[0], customer: "Каппа", sale: 2000000, partner: true }],
        plans: { Алия: 1000, Борис: 1000, B2B: 500 }, missing: [], extraDealsCount: 0
      });
      attachRegisterContracts(pf.payload, partnerRegister, pf.deals, pf.aliases);
      routes.set("/partner.html", renderPultHtml(pf.payload));

      // «Выручка» с ролью менеджера, но без статической чистки меню: ссылки убирает register.client.js.
      const sample = buildSamplePayload();
      routes.set(
        "/reg-viewer.html",
        renderRegisterHtml({ ...sample.reg, viewer: { kind: "manager", managerId: "s", name: "Алия Тестовая" } })
      );
    });

    it("W1-J/F: одна h1, skip-link, favicon, noscript, кнопка «Обновить» и метка «Данные на …» целиком на 375", async () => {
      const page = await browser.newPage({ viewport: { width: 375, height: 850 }, reducedMotion: "reduce" });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      try {
        await page.goto(`${baseUrl}/index.html#pult`);
        expect(await page.locator("h1").count()).toBe(1);
        expect(await page.locator("h1.sr-only").textContent()).toBe("Пульт продаж F3");
        expect(await page.locator("noscript").textContent()).toContain("нужен JavaScript");
        expect(await page.locator('link[rel="icon"][href^="data:image/svg+xml"]').count()).toBe(1);
        expect(await page.locator('main#top[tabindex="-1"]').count()).toBe(1);

        // Первый элемент по Tab — skip-link, при фокусе он виден.
        await page.keyboard.press("Tab");
        expect(await page.evaluate(() => document.activeElement?.className)).toBe("skip-link");
        const skip = await page.locator(".skip-link").boundingBox();
        expect(skip).not.toBeNull();
        expect(skip!.y).toBeGreaterThanOrEqual(0);

        // Метка свежести: «Данные на 14:30 · сборка 29.10» помещается на 375 без обрезки.
        const live = await page.evaluate(() => {
          const t = document.getElementById("liveText")!;
          const mobile = t.querySelector(".live-mobile") as HTMLElement | null;
          return {
            text: t.innerText.replace(/\s+/g, " ").trim(),
            scroll: t.scrollWidth,
            client: t.clientWidth,
            mobileVisible: mobile ? getComputedStyle(mobile).display !== "none" : false,
            title: document.getElementById("live")!.getAttribute("title") || "",
            overflow: document.documentElement.scrollWidth > innerWidth,
          };
        });
        expect(live.text).toContain("Данные на 14:30 · сборка 29.10");
        expect(live.title).toContain("29.10 14:30");
        expect(live.mobileVisible).toBe(true);
        expect(live.scroll).toBeLessThanOrEqual(live.client);
        expect(live.overflow).toBe(false);

        // Кнопка «Обновить» видима и имеет доступное имя; клавиша T её не скрывает (ТВ удалён).
        const btn = page.locator("#refreshBtn");
        expect(await btn.isVisible()).toBe(true);
        expect(await btn.getAttribute("aria-label")).toBe("Обновить данные");
        await page.keyboard.press("t");
        expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
        expect(await btn.isVisible()).toBe(true);

        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

    it("W1-A: диплинки радара — прежний текст без «=», f=today на hashchange и q с кириллицей", async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      try {
        await page.goto(`${baseUrl}/radar.html#pult`);
        const input = page.locator("#tab-radar-ip .radar-search-input");

        // Прежний hash без «=»: браузер кодирует кириллицу, поиск должен получить исходный текст.
        await page.evaluate(() => { location.hash = "#radar-ip?88417401-ЗЦП1"; });
        await page.waitForTimeout(150);
        expect(await page.locator("#tab-radar-ip").getAttribute("class")).toContain("on");
        expect(await input.inputValue()).toBe("88417401-ЗЦП1");

        // Тот же путь с новым query: hashchange с f=today применяется.
        await page.evaluate(() => { location.hash = "#radar-ip"; });
        await page.waitForTimeout(100);
        await page.evaluate(() => { location.hash = "#radar-ip?f=today"; });
        await page.waitForTimeout(150);
        expect(await page.locator('#tab-radar-ip [data-radar-time="today"]').getAttribute("aria-pressed")).toBe("true");
        expect(await input.inputValue()).toBe("");

        // Прямой заход с q (кириллица) — как в holdout.
        await page.goto(`${baseUrl}/radar.html#radar-ip?q=88417401-ЗЦП1`);
        await page.waitForTimeout(150);
        expect(await page.locator("#tab-radar-ip").getAttribute("class")).toContain("on");
        expect(await input.inputValue()).toBe("88417401-ЗЦП1");

        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

    it("W1-E: менеджер без данных КТ не видит переключатель КТ, а недоступные hash ведут на «Сегодня»; reg.html чистит меню", async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      try {
        for (const hash of ["#plans-kt", "#radar-kt", "#kt", "#foo", "#competitors-ip", "#fin"]) {
          await page.goto(`${baseUrl}/viewer-urgent.html${hash}`);
          await page.waitForTimeout(60);
          expect(new URL(page.url()).hash, hash).toBe("#pult/2026-10");
          expect(await page.locator("#tab-pult").getAttribute("class")).toContain("on");
          expect(await page.locator('#productSwitch button[data-product="kt"]').count()).toBe(0);
        }
        expect(
          await page.locator('.sections a[href="./fin.html"], .sections a[href="./fin-reports.html"], .sections a[data-t="competitors"]').count()
        ).toBe(0);

        // hashchange на недоступную вкладку из активного пульта тоже возвращает на «Сегодня».
        await page.goto(`${baseUrl}/viewer-urgent.html#pult`);
        await page.evaluate(() => { location.hash = "#plans-kt"; });
        await page.waitForTimeout(150);
        expect(new URL(page.url()).hash).toBe("#pult/2026-10");
        expect(await page.locator("#tab-pult").getAttribute("class")).toContain("on");

        // Полная роль: старый hash #kt на главной тоже ведёт на «Сегодня», а рынок открывается отдельной ссылкой.
        await page.goto(`${baseUrl}/index.html#kt`);
        await page.waitForTimeout(100);
        expect(new URL(page.url()).hash).toBe("#pult/2026-10");
        expect(await page.locator("#tab-pult").getAttribute("class")).toContain("on");
        expect(await page.locator("#tab-kt, #tab-ip").count()).toBe(0);
        expect(await page.locator('.sections a[href="./market.html"]').count()).toBe(1);

        // «Выручка» менеджера: клиентская гигиена убирает «Финансы» и «Конкуренты», «Поставщики» остаются.
        await page.goto(`${baseUrl}/reg-viewer.html`);
        await page.waitForTimeout(150);
        expect(
          await page.locator('.sections a[href="./fin.html"], .sections a[href="./fin-reports.html"], .sections a[href="./#competitors-ip"], .sections a[href="./#competitors-kt"]').count()
        ).toBe(0);
        expect(await page.locator('.sections a[href="./suppliers.html"]').count()).toBe(1);

        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

    it("W1-C: выручка — главная плитка сверху, договоры ниже с расшифровкой партнёрских, «Отдел · N менеджеров»", async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      try {
        await page.goto(`${baseUrl}/partner.html#pult`);
        const tiles = await page.evaluate(() => [...document.querySelectorAll(".month-tiles > .month-tile")].map((e) => {
          const r = e.getBoundingClientRect();
          return { label: e.querySelector(".label")?.textContent?.trim() || "", x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), text: (e as HTMLElement).innerText.replace(/\s+/g, " ") };
        }));
        const revenue = tiles.find((t) => t.label === "Выручка")!;
        const contracts = tiles.find((t) => t.label === "Договоры")!;
        expect(revenue.y).toBeLessThan(contracts.y);
        expect(revenue.x).toBe(contracts.x);
        expect(revenue.w).toBeGreaterThan(contracts.w);
        expect(contracts.text).toContain("Договоры: 4 = 3 своих + 1 партнёрских (2,0 млн");
        expect(await page.locator("#month .partner-breakdown").isVisible()).toBe(true);

        // До выбора «Я — …» заголовка отдела нет; после выбора — есть и стоит над плитками.
        expect(await page.locator(".dept-head").count()).toBe(0);
        await page.selectOption("#meSelect", "s");
        expect(await page.locator(".dept-head").innerText()).toMatch(/Отдел · 2 менеджера/);
        expect(await page.evaluate(() => {
          const dept = document.querySelector(".dept-head")!;
          const tilesEl = document.querySelector(".month-tiles")!;
          return Boolean(dept.compareDocumentPosition(tilesEl) & Node.DOCUMENT_POSITION_FOLLOWING)
            && dept.getBoundingClientRect().top < tilesEl.getBoundingClientRect().top;
        })).toBe(true);

        // У менеджера в варианте «Отдел · N менеджеров» видно сразу.
        await page.goto(`${baseUrl}/viewer-urgent.html#pult`);
        expect(await page.locator(".dept-head").innerText()).toMatch(/Отдел · 2 менеджера/);

        // 375: без горизонтального оверфлоу, выручка всё ещё выше договоров.
        await page.setViewportSize({ width: 375, height: 850 });
        await page.waitForTimeout(150);
        const small = await page.evaluate(() => {
          const rects = [...document.querySelectorAll(".month-tiles > .month-tile")].map((e) => {
            const r = e.getBoundingClientRect();
            return { label: e.querySelector(".label")?.textContent?.trim() || "", x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) };
          });
          return { overflow: document.documentElement.scrollWidth > innerWidth, rects };
        });
        expect(small.overflow).toBe(false);
        const revSmall = small.rects.find((t) => t.label === "Выручка")!;
        const conSmall = small.rects.find((t) => t.label === "Договоры")!;
        expect(revSmall.y).toBeLessThan(conSmall.y);
        expect(revSmall.w).toBe(conSmall.w);

        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

    it("W1-F: SPA не перезагружается по расписанию; «Обновить» перезагружает; ?tv=1 не включает ТВ-киоск и не ломает автообновление", async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      let loads = 0;
      page.on("load", () => { loads++; });
      try {
        await page.clock.install({ time: new Date("2026-10-29T10:00:00+05:00") });
        await page.goto(`${baseUrl}/index.html#pult`);
        await page.waitForTimeout(100);

        // 16 минут с активностью — ни одной перезагрузки (старый безусловный reload на 15-й минуте убран).
        for (let i = 0; i < 16; i++) {
          await page.clock.fastForward(60 * 1000);
          await page.keyboard.press("Shift");
        }
        await page.waitForTimeout(150);
        expect(loads).toBe(1);

        // Модалка поиска открыта > 10 минут — даже без активности перезагрузки нет.
        await page.locator("#searchBtn").click();
        await page.clock.fastForward(11 * 60 * 1000);
        await page.waitForTimeout(150);
        expect(loads).toBe(1);
        expect(await page.evaluate(() => Boolean(document.querySelector("dialog[open]")))).toBe(true);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(80);

        // Кнопка «Обновить» перезагружает страницу.
        await Promise.all([page.waitForEvent("load"), page.locator("#refreshBtn").click()]);
        expect(loads).toBe(2);

        // ?tv=1 больше не включает ТВ-киоск: body.tv нет, а поведение автообновления — как у обычной страницы.
        await page.goto(`${baseUrl}/index.html?tv=1#pult`);
        await page.waitForTimeout(100);
        expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);
        expect(await page.locator("#tvBtn, #scenes, .tv-cycle").count()).toBe(0);
        loads = 0;

        // С активностью 16 минут (включая 15-ю) перезагрузки нет — отдельного ТВ-таймера больше не существует.
        for (let i = 0; i < 16; i++) {
          await page.clock.fastForward(60 * 1000);
          await page.keyboard.press("Shift");
        }
        await page.waitForTimeout(150);
        expect(loads).toBe(0);

        // Без активности > 10 минут обычный SPA-auto-refresh срабатывает (W1-F сохранён).
        await page.clock.fastForward(11 * 60 * 1000);
        await page.waitForTimeout(500);
        expect(loads).toBeGreaterThanOrEqual(1);
        expect(await page.evaluate(() => document.body.classList.contains("tv"))).toBe(false);

        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
  });
});
