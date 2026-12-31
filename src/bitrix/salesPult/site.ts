import { buildFinanceInsights } from "./finance/insights.js";
import fs from "node:fs";
import {
  buildPultView,
  buildPultSignals,
  safeJson,
  calculatePace,
  calculateMonthForecast,
  judgeMetricStatus,
  buildCallNotes,
  formatMoney,
  plural,
  pluralDeals,
  pluralDays,
  decodeHtmlEntities,
  escapeHtml,
  cleanFirstName,
  cleanFullName,
  initials,
  cleanTaskTitle,
  getTaskStatus,
  formatDebtLines,
  formatTaskLine,
  formatTaskDeadline,
  formatOverdue,
  formatUpdatedTime,
  getAlmatyHour,
  isWorkDay,
  getMonthWorkDays,
  DEFAULT_HOLIDAYS,
  type SalesPultPayload,
  type PultGroupView,
  type PultManagerView,
  type DayDynamic,
  type SignalItem,
  type DebtLine,
  type PultView,
  type PultPeriodView,
  type PultMonthView,
  type PultMetricStatusView,
  type PultSalesManagerView,
  type PultTenderManagerView
} from "./pace.js";

import type { RegisterView } from "./register/types.js";
import type { FinanceView } from "./finance/types.js";
import type { OpiuView } from "./finance/opiuTypes.js";
import type { MarketView } from "../../kz/market/types.js";
import type { CompetitorsGroupView, CompetitorsView } from "../../kz/competitors/types.js";
import type { PlansGroupView, PlansMonitorView } from "./plans/types.js";
import type { PultMarketHints, MarketHintKind, MarketHintCustomer } from "./types.js";
export type { PultMarketHints } from "./types.js";

const pultHtml = fs.readFileSync(new URL("./page/pult.html", import.meta.url), "utf8");
const regHtml = fs.readFileSync(new URL("./page/reg.html", import.meta.url), "utf8");
const finHtml = fs.readFileSync(new URL("./page/fin.html", import.meta.url), "utf8");
const marketHtml = fs.readFileSync(new URL("./page/market.html", import.meta.url), "utf8");
const finCss = fs.readFileSync(new URL("./page/fin.css", import.meta.url), "utf8");
const finClientJs = fs.readFileSync(new URL("./page/fin.client.js", import.meta.url), "utf8");
const finReportsHtml = fs.readFileSync(new URL("./page/fin-reports.html", import.meta.url), "utf8");
const finReportsCss = fs.readFileSync(new URL("./page/fin-reports.css", import.meta.url), "utf8");
const finReportsClientJs = fs.readFileSync(new URL("./page/fin-reports.client.js", import.meta.url), "utf8");
const pultCss = fs.readFileSync(new URL("./page/pult.css", import.meta.url), "utf8");
const managerHtml = fs.readFileSync(new URL("./page/manager.html", import.meta.url), "utf8");
const managerCss = fs.readFileSync(new URL("./page/manager.css", import.meta.url), "utf8");
const managerClientJs = fs.readFileSync(new URL("./page/manager.client.js", import.meta.url), "utf8");
const pultClientJs = fs.readFileSync(new URL("./page/pult.client.js", import.meta.url), "utf8");
const registerClientJs = fs.readFileSync(new URL("./page/register.client.js", import.meta.url), "utf8");
const regRunnerClientJs = fs.readFileSync(new URL("./page/reg.client.js", import.meta.url), "utf8");
const marketClientJs = fs.readFileSync(new URL("./page/market.client.js", import.meta.url), "utf8");
const marketPageRunnerClientJs = fs.readFileSync(new URL("./page/market.page.client.js", import.meta.url), "utf8");

const plansClientJs = fs.readFileSync(new URL("./page/plans.client.js", import.meta.url), "utf8");
const radarClientJs = fs.readFileSync(new URL("./page/radar.client.js", import.meta.url), "utf8");
const competitorsClientJs = fs.readFileSync(new URL("./page/competitors.client.js", import.meta.url), "utf8");
const stockClientJs = fs.readFileSync(new URL("./page/stock.client.js", import.meta.url), "utf8");
const pultPageClientJs = `${stockClientJs}\n${plansClientJs}\n${radarClientJs}\n${competitorsClientJs}\n${pultClientJs}`;
const regPageClientJs = `${registerClientJs}\n${regRunnerClientJs}`;
const marketPageClientJs = `${marketClientJs}\n${marketPageRunnerClientJs}`;

const PLACEHOLDER_RE = /\/\*__CSS__\*\/|__PAYLOAD__|__VIEW__|__INSIGHTS__|\/\*__CLIENT_JS__\*\//g;

export interface RegisterPagePayload {
  viewer?: import("./types.js").PultViewer;
  reconciliation?: import("./contracts.js").ContractReconciliation;
  asOfDate: string;
  generatedAt: string;
  portal?: string;
  pultUrl?: string;
  register: RegisterView;
}

/** Страница «Финансы»: только полный вариант пульта, менеджеру и на ТВ не собирается. */
export interface FinancePagePayload {
  asOfDate: string;
  generatedAt: string;
  finance: FinanceView;
  /** Спрос открытых лотов и планов по строкам склада: строка «спрос: …» у позиций без расхода. */
  stockDemand?: import("./stock/availability.js").StockDemandRow[];
}

/** Страница «Фин. отчёты» (ОПиУ): только полный вариант пульта, скрыта от РОП, РТО, менеджеров и ТВ. */
export interface FinReportsPagePayload {
  asOfDate: string;
  generatedAt: string;
  opiu: OpiuView;
}

/** Страница «Рынок»: отдельная от главного пульта, чтобы не утяжелять его PAYLOAD. */
export interface MarketPagePayload {
  viewer?: import("./types.js").PultViewer;
  asOfDate: string;
  generatedAt: string;
  portal?: string;
  pultUrl?: string;
  market: MarketView | null;
}

export function buildSignals(payload: SalesPultPayload): SignalItem[] {
  return buildPultSignals(payload);
}

export type PultPageView = PultView & { closedMonths: Record<string, PultView | null> };

/** Представление главной вместе с закрытыми месяцами — то, что страница получает как VIEW. */
export function buildPultPageView(payload: SalesPultPayload): PultPageView {
  return { ...buildPultView(payload), closedMonths: Object.fromEntries(
    Object.entries(payload.closedMonths || {}).map(([key, month]) => [key, month ? buildPultView(month) : null])
  ) };
}

/**
 * Компактная выжимка рынка для подсказок «Планов» и «Радара» (покупал у нас / медиана побед).
 * Полный рынок живёт на market.html; в основном PAYLOAD остаются только факты покупок и цены по видам.
 */
export function buildPultMarketHints(market: MarketView | null | undefined): PultMarketHints | undefined {
  if (!market) return undefined;
  const compactGroup = (group: MarketView["ip"] | MarketView["kt"]) => {
    if (!group) return null;
    const kinds: MarketHintKind[] = [];
    for (const row of group.kinds || []) {
      if (!row?.kind) continue;
      kinds.push({ kind: row.kind, med: row.med, usMed: row.usMed ?? null });
    }
    const seen = new Set<string>();
    const customers: MarketHintCustomer[] = [];
    const addPurchase = (bin: unknown, name: unknown, us: number) => {
      const b = typeof bin === "string" ? bin.trim() : "";
      const n = typeof name === "string" ? name.trim() : "";
      if (!b && !n) return;
      const key = JSON.stringify([b, n]);
      if (seen.has(key)) return;
      seen.add(key);
      customers.push({ bin: b, name: n, us });
    };
    const addSlice = (slice: MarketView["ip"] | MarketView["kt"]) => {
      if (!slice) return;
      for (const c of slice.customers || []) {
        if (Number(c.us) > 0 || (c.contractList || []).some(item => item.us)) {
          addPurchase(c.bin, c.name, Number(c.us) > 0 ? Number(c.us) : 1);
        }
      }
      for (const supplier of slice.suppliers || []) {
        if (!supplier.us) continue;
        for (const item of supplier.contractList || []) {
          addPurchase((item as unknown as { customerBin?: unknown }).customerBin, item.customer, 1);
        }
      }
    };
    addSlice(group);
    for (const [key, view] of Object.entries(group.monthViews || {})) {
      if (key !== "all") addSlice(view as MarketView["ip"] | MarketView["kt"]);
    }
    return { kinds, customers, suppliers: [] as [] };
  };
  const ip = compactGroup(market.ip);
  const kt = compactGroup(market.kt);
  if (!ip && !kt) return undefined;
  return { ...(ip ? { ip } : {}), ...(kt ? { kt } : {}) };
}

/** Убирает дубликат `monthViews.all` при сериализации: корневой объект группы уже содержит срез `all`. */
function compactGroupMonthViews<T extends { monthViews?: Record<string, unknown> }>(
  group: T | null | undefined
): T | null | undefined {
  if (!group || !group.monthViews || !Object.prototype.hasOwnProperty.call(group.monthViews, "all")) {
    return group;
  }
  const { all: _dup, ...restMonths } = group.monthViews;
  return { ...group, monthViews: restMonths };
}

export function compactPlansForSerialize(plans: PlansMonitorView | null | undefined): PlansMonitorView | null | undefined {
  if (!plans) return plans;
  const ip = compactGroupMonthViews(plans.ip) as PlansGroupView | undefined;
  const kt = compactGroupMonthViews(plans.kt) as PlansGroupView | undefined;
  return {
    ...plans,
    ...(ip !== undefined ? { ip } : {}),
    ...(kt !== undefined ? { kt } : {})
  };
}

export function compactCompetitorsForSerialize(
  competitors: CompetitorsView | null | undefined
): CompetitorsView | null | undefined {
  if (!competitors) return competitors;
  const ip = compactGroupMonthViews(competitors.ip) as CompetitorsGroupView | null;
  const kt = compactGroupMonthViews(competitors.kt) as CompetitorsGroupView | null;
  return { ...competitors, ip, kt };
}

function plansGroupHasData(group: PlansGroupView | null | undefined): boolean {
  if (!group) return false;
  return (
    (Number(group.total?.count) || 0) > 0 ||
    (Array.isArray(group.openPlans) && group.openPlans.length > 0) ||
    (Array.isArray(group.months) && group.months.length > 0)
  );
}

export interface PultBundleResult {
  html: string;
  plansJson?: string;
  competitorsJson?: string;
}

function sanitizePultPayload(payload: SalesPultPayload): SalesPultPayload {
  const clone = { ...payload } as Record<string, unknown>;
  delete clone.register;
  delete clone.market;
  if ("market" in (payload as unknown as Record<string, unknown>) && !("marketHints" in clone)) {
    const hints = buildPultMarketHints(payload.market);
    if (hints) clone.marketHints = hints;
  }
  if (payload.plans && !("externalUrl" in (payload.plans as unknown as Record<string, unknown>))) {
    clone.plans = compactPlansForSerialize(payload.plans);
  }
  if (payload.competitors && !("externalUrl" in (payload.competitors as unknown as Record<string, unknown>))) {
    clone.competitors = compactCompetitorsForSerialize(payload.competitors);
  }
  if (payload.closedMonths && typeof payload.closedMonths === "object") {
    const closedMonths: Record<string, unknown> = {};
    for (const [key, month] of Object.entries(payload.closedMonths)) {
      if (!month || typeof month !== "object") {
        closedMonths[key] = month;
        continue;
      }
      const clean = { ...(month as unknown as Record<string, unknown>) };
      delete clean.register;
      delete clean.market;
      delete clean.plans;
      delete clean.competitors;
      if ("market" in (month as unknown as Record<string, unknown>) && !("marketHints" in clean)) {
        const hints = buildPultMarketHints((month as unknown as { market?: MarketView | null }).market);
        if (hints) clean.marketHints = hints;
      }
      closedMonths[key] = clean;
    }
    clone.closedMonths = closedMonths;
  }
  return clone as unknown as SalesPultPayload;
}

export function renderPultHtml(payload: SalesPultPayload): string {
  const safePayload = sanitizePultPayload(payload);
  return renderPultHtmlWithView(safePayload, buildPultPageView(safePayload));
}

/**
 * Сборка главной страницы с выносом тяжёлых `plans` и `competitors` в отдельные JSON-файлы
 * (`./plans.json`, `./competitors.json`). В HTML остаются только лёгкие заглушки, благодаря чему
 * вес `index.html` падает с ~10–15 МБ до ~1 МБ. Входной payload не мутируется.
 */
export function renderPultBundle(payload: SalesPultPayload, view?: PultPageView): PultBundleResult {
  const safePayload = sanitizePultPayload(payload);
  const resolvedView = view ?? buildPultPageView(safePayload);
  const lightPayload: Record<string, unknown> = { ...safePayload };
  let plansJson: string | undefined;
  let competitorsJson: string | undefined;

  const plans = safePayload.plans;
  if (plans && !plans.error && (plans.ip || plans.kt)) {
    plansJson = JSON.stringify(plans);
    lightPayload.plans = {
      asOf: plans.asOf,
      externalUrl: "./plans.json",
      hasIp: plansGroupHasData(plans.ip),
      hasKt: plansGroupHasData(plans.kt)
    };
  }

  const competitors = safePayload.competitors;
  if (competitors && !competitors.error && (competitors.ip || competitors.kt)) {
    competitorsJson = JSON.stringify(competitors);
    lightPayload.competitors = {
      asOf: competitors.asOf,
      ...(competitors.updatedAt ? { updatedAt: competitors.updatedAt } : {}),
      ...(competitors.stale ? { stale: true } : {}),
      externalUrl: "./competitors.json",
      months: competitors.months
    };
  }

  const html = renderPultHtmlWithView(lightPayload as unknown as SalesPultPayload, resolvedView);
  return {
    html,
    ...(plansJson !== undefined ? { plansJson } : {}),
    ...(competitorsJson !== undefined ? { competitorsJson } : {})
  };
}

/** Страница из готового представления: вариант роли считает его сам из полного пульта. */
export function renderPultHtmlWithView(payload: SalesPultPayload, view: PultPageView): string {
  const safePayload = sanitizePultPayload(payload);
  const replacements: Record<string, string> = {
    "/*__CSS__*/": pultCss,
    "__PAYLOAD__": safeJson(safePayload),
    "__VIEW__": safeJson(view),
    "/*__CLIENT_JS__*/": pultPageClientJs
  };

  return pultHtml.replace(PLACEHOLDER_RE, (match) => replacements[match] ?? match);
}

export function renderRegisterHtml(payload: RegisterPagePayload): string {
  const replacements: Record<string, string> = {
    "/*__CSS__*/": pultCss,
    "__PAYLOAD__": safeJson(payload),
    "/*__CLIENT_JS__*/": regPageClientJs
  };

  return regHtml.replace(PLACEHOLDER_RE, (match) => replacements[match] ?? match);
}

export function renderFinanceHtml(payload: FinancePagePayload): string {
  // ОПиУ живёт на отдельной странице fin-reports.html — в fin.html его не встраиваем.
  const { opiu: _opiu, ...financeWithoutOpiu } = payload.finance;
  const safePayload: FinancePagePayload = { ...payload, finance: financeWithoutOpiu };
  const replacements: Record<string, string> = {
    "/*__CSS__*/": `${pultCss}\n${finCss}`,
    "__PAYLOAD__": safeJson(safePayload),
    "__INSIGHTS__": safeJson(buildFinanceInsights(safePayload.finance, safePayload.asOfDate)),
    "/*__CLIENT_JS__*/": finClientJs
  };

  return finHtml.replace(PLACEHOLDER_RE, (match) => replacements[match] ?? match);
}

export function renderFinReportsHtml(payload: FinReportsPagePayload): string {
  // Не дублируем первый отчёт в JSON, если уже передан массив reports (экономия ~1 МБ в HTML).
  const opiu = payload.opiu?.reports?.length
    ? (({ report: _dup, ...rest }) => rest)(payload.opiu)
    : payload.opiu;
  const safePayload: FinReportsPagePayload = { ...payload, opiu };
  const replacements: Record<string, string> = {
    "/*__CSS__*/": `${pultCss}\n${finCss}\n${finReportsCss}`,
    "__PAYLOAD__": safeJson(safePayload),
    "/*__CLIENT_JS__*/": finReportsClientJs
  };

  return finReportsHtml.replace(PLACEHOLDER_RE, (match) => replacements[match] ?? match);
}

export function renderMarketHtml(payload: MarketPagePayload): string {
  const replacements: Record<string, string> = {
    "/*__CSS__*/": pultCss,
    "__PAYLOAD__": safeJson(payload),
    "/*__CLIENT_JS__*/": marketPageClientJs
  };

  return marketHtml.replace(PLACEHOLDER_RE, (match) => replacements[match] ?? match);
}

/** Выделенный 3-вкладочный дашборд менеджера (хантера): изолированный бандл на токенах pult.css. */
export function renderManagerHtml(payload: import("./hunter/types.js").HunterDashboardPayload): string {
  const replacements: Record<string, string> = {
    "/*__CSS__*/": `${pultCss}\n${managerCss}`,
    "__PAYLOAD__": safeJson(payload),
    "/*__CLIENT_JS__*/": managerClientJs
  };

  return managerHtml.replace(PLACEHOLDER_RE, (match) => replacements[match] ?? match);
}

export {
  buildPultView,
  buildPultSignals,
  safeJson,
  calculatePace,
  calculateMonthForecast,
  judgeMetricStatus,
  buildCallNotes,
  formatMoney,
  plural,
  pluralDeals,
  pluralDays,
  decodeHtmlEntities,
  escapeHtml,
  cleanFirstName,
  cleanFullName,
  initials,
  cleanTaskTitle,
  getTaskStatus,
  formatDebtLines,
  formatTaskLine,
  formatTaskDeadline,
  formatOverdue,
  formatUpdatedTime,
  getAlmatyHour,
  isWorkDay,
  getMonthWorkDays,
  DEFAULT_HOLIDAYS,
  type SalesPultPayload,
  type PultGroupView,
  type PultManagerView,
  type DayDynamic,
  type SignalItem,
  type DebtLine,
  type PultView,
  type PultPeriodView,
  type PultMonthView,
  type PultMetricStatusView,
  type PultSalesManagerView,
  type PultTenderManagerView
};

