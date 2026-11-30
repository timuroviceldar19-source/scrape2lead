import type {
  MarketUnit,
  MarketGroupView,
  MarketGroupMonthView,
  MarketView,
  MarketSupplierItem,
  MarketMonthItem,
  MarketMethodItem,
  MarketKindItem,
  MarketLostItem,
  MarketContractItem,
  MarketCustomerItem,
  MarketCompanyItem,
  MarketYtdCompanyItem,
  MarketYtdView,
  MarketConfig,
  MarketFullContractItem,
  MarketMonthContractsPayload
} from "./types.js";
import { loadMarketConfig } from "./config.js";
import { applyEducationVerdicts, loadEducationVerdicts, type EducationVerdict } from "./educationVerdicts.js";
import { loadPanelPrices, type PanelPrices } from "./panelShare.js";
import { GZ_PORTAL_ORIGIN } from "../goszakupOrigin.js";

/** A customer's or a supplier's drop-down list shows at most this many of the largest contracts. */
const MAX_LIST_CONTRACTS = 20;

/** Market units keep the contract id of the portal, so the public contract page opens by it. */
export function contractUrl(id: number): string {
  return `${GZ_PORTAL_ORIGIN}/ru/egzcontract/cpublic/show/${id}`;
}

function sumBy<T>(items: T[], fn: (item: T) => number): number {
  return items.reduce((s, x) => s + (fn(x) || 0), 0);
}

function countContracts(items: MarketUnit[]): number {
  return new Set(items.map((u) => u.id)).size;
}

function groupBy<T, K extends string>(items: T[], keyFn: (item: T) => K): Record<K, T[]> {
  return items.reduce((m, x) => {
    const k = keyFn(x);
    (m[k] ??= []).push(x);
    return m;
  }, {} as Record<K, T[]>);
}

export function calculateQuantile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * p;
  const low = Math.floor(idx);
  const high = Math.ceil(idx);
  return sorted[low] + (sorted[high] - sorted[low]) * (idx - low);
}

function getPreviousMonthKey(monthKey: string): string {
  const [yStr, mStr] = monthKey.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  if (m === 1) {
    return `${y - 1}-12`;
  }
  return `${y}-${String(m - 1).padStart(2, "0")}`;
}

function getOurBinsSet(cfg: MarketConfig): Set<string> {
  const bins = (cfg.ourBins || (cfg.bin ? [cfg.bin] : [])).map((b) => (typeof b === "string" ? b : b.bin));
  return new Set(bins);
}

function getOurCompanyName(bin: string, cfg: MarketConfig, rawName?: string): string {
  if (cfg.ourCompanyNames?.[bin]) {
    return cfg.ourCompanyNames[bin];
  }
  const match = cfg.ourBins?.find((b) => (typeof b === "string" ? b === bin : b.bin === bin));
  if (match && typeof match !== "string" && match.name) return match.name;
  if (bin === "061140003942") return "F3";
  if (bin === "130540000688") return "Amanat Asia";
  if (rawName) {
    return rawName.replace(/^Товарищество с ограниченной ответственностью\s*/i, "ТОО ").replace(/"/g, "").trim();
  }
  return bin;
}

function getOurCompaniesList(cfg: MarketConfig): MarketCompanyItem[] {
  const bins = cfg.ourBins || (cfg.bin ? [cfg.bin] : []);
  return bins.map((b) => {
    const bin = typeof b === "string" ? b : b.bin;
    const name = getOurCompanyName(bin, cfg);
    return { bin, name };
  });
}

export function getPreviousWorkday(dateStr: string): string {
  const d = new Date(Date.parse(`${dateStr}T12:00:00Z`));
  do {
    d.setUTCDate(d.getUTCDate() - 1);
  } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

function resolveMarketGroupMonths(
  groupUnits: MarketUnit[],
  asOfDate: string,
  additionalMonths: string[] = []
): { defaultMonth: string; monthKeys: string[]; byMonth: Record<string, MarketUnit[]> } {
  const curMonth = asOfDate.slice(0, 7);
  const prevMonth = getPreviousMonthKey(curMonth);

  const curCandidate = groupUnits.filter((u) => u.month === curMonth);
  const prevUnits = groupUnits.filter((u) => u.month === prevMonth);

  // If early in the month and few contracts arrived, or no contracts in current month yet:
  // show previous month in full.
  const curCandidateContracts = countContracts(curCandidate);
  const isEarlyMonth = Number(asOfDate.slice(8, 10)) <= 5;
  const usePrevMonth = prevUnits.length > 0 && (curCandidateContracts === 0 || (isEarlyMonth && curCandidateContracts < 5));
  const defaultMonth = usePrevMonth ? prevMonth : curMonth;

  const byMonth = groupBy(groupUnits, (u) => u.month);
  // Месяц без подтверждённых комплектов остаётся доступен для списка «На проверке».
  for (const month of additionalMonths) byMonth[month] ??= [];
  const monthKeys = [...new Set([...Object.keys(byMonth), defaultMonth])].sort();
  return { defaultMonth, monthKeys, byMonth };
}

export function buildMarketGroupView(
  group: "ИП" | "КТ",
  allUnits: MarketUnit[],
  asOfDate: string,
  cfg: MarketConfig = loadMarketConfig(),
  additionalMonths: string[] = []
): MarketGroupView {
  const ourBins = getOurBinsSet(cfg);
  const ourCompaniesList = getOurCompaniesList(cfg);
  const isOurUnit = (u: MarketUnit) => ourBins.has(u.supplier);

  const groupUnits = allUnits.filter((u) => u.group === group);
  const { defaultMonth, monthKeys, byMonth } = resolveMarketGroupMonths(groupUnits, asOfDate, additionalMonths);

  const months: MarketMonthItem[] = Object.entries(byMonth)
    .map(([m, xs]) => {
      const monthOurCompanies = ourCompaniesList.map((comp) => ({
        bin: comp.bin,
        name: comp.name,
        sum: sumBy(xs.filter((u) => u.supplier === comp.bin), (u) => u.sum)
      }));
      return {
        m,
        sum: sumBy(xs, (u) => u.sum),
        us: sumBy(xs.filter(isOurUnit), (u) => u.sum),
        contracts: countContracts(xs),
        ourCompanies: monthOurCompanies
      };
    })
    .sort((a, b) => a.m.localeCompare(b.m));

  const monthViews: Record<string, MarketGroupMonthView> = {};
  for (const month of monthKeys) {
    monthViews[month] = buildSingleMonthGroupView(group, groupUnits, month, asOfDate, cfg, ourBins, ourCompaniesList);
  }
  return { ...monthViews[defaultMonth], months, monthViews };
}

function buildSingleMonthGroupView(
  group: "ИП" | "КТ",
  groupUnits: MarketUnit[],
  displayMonth: string,
  asOfDate: string,
  cfg: MarketConfig,
  ourBins: Set<string>,
  ourCompaniesList: MarketCompanyItem[]
): MarketGroupMonthView {
  const isOurUnit = (u: MarketUnit) => ourBins.has(u.supplier);
  const curMonth = asOfDate.slice(0, 7);
  const isClosedMonth = displayMonth < curMonth;
  const comparisonMonth = getPreviousMonthKey(displayMonth);

  const cur = groupUnits.filter((u) => u.month === displayMonth);
  const lastDate = cur.reduce((m, l) => (l.date > m ? l.date : m), "");
  const lastDay = lastDate ? lastDate.slice(8, 10) : (isClosedMonth ? "31" : asOfDate.slice(8, 10));
  const prev = groupUnits.filter((u) => u.month === comparisonMonth && u.date.slice(8, 10) <= lastDay);
  const ourUnits = cur.filter(isOurUnit);
  const competitorUnits = cur.filter((u) => !isOurUnit(u));

  // Contracts behind a sum: a customer's or a supplier's drop-down list
  const contractsOf = (xs: MarketUnit[]): MarketContractItem[] =>
    Object.entries(groupBy(xs, (u) => String(u.id)))
      .map(([idStr, items]) => ({
        id: Number(idStr),
        date: items[0]?.date || "",
        supplier: items[0]?.supplierName || items[0]?.supplier || "",
        customer: items[0]?.customerName || items[0]?.customer || "",
        kind: items[0]?.kind || "",
        sum: sumBy(items, (u) => u.sum),
        qty: sumBy(items, (u) => u.qty),
        us: items.some(isOurUnit),
        url: contractUrl(Number(idStr))
      }))
      .sort((a, b) => b.sum - a.sum)
      .slice(0, MAX_LIST_CONTRACTS);

  // Suppliers ranking: collapse all our companies into single row "Группа F3"
  const suppliers: MarketSupplierItem[] = [];
  if (ourUnits.length > 0) {
    const ourBySupplier = groupBy(ourUnits, (u) => u.supplier);
    const ourDetailsList = Object.entries(ourBySupplier)
      .map(([b, xs]) => {
        const cName = getOurCompanyName(b, cfg, xs[0]?.supplierName);
        const cSum = sumBy(xs, (u) => u.sum);
        return `${cName}: ${(cSum / 1e6).toLocaleString("ru-RU", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} млн`;
      });
    const details = ourDetailsList.length > 0 ? ourDetailsList.join(" · ") : undefined;

    suppliers.push({
      bin: [...ourBins][0] || "our-group",
      name: "F3 и партнёры",
      details,
      sum: sumBy(ourUnits, (u) => u.sum),
      contracts: countContracts(ourUnits),
      qty: sumBy(ourUnits, (u) => u.qty),
      us: true,
      contractList: contractsOf(ourUnits)
    });
  }

  const byCompetitor = groupBy(competitorUnits, (u) => u.supplier);
  for (const [bin, xs] of Object.entries(byCompetitor)) {
    suppliers.push({
      bin,
      name: xs[0]?.supplierName || bin,
      sum: sumBy(xs, (u) => u.sum),
      contracts: countContracts(xs),
      qty: sumBy(xs, (u) => u.qty),
      us: false,
      contractList: contractsOf(xs)
    });
  }

  suppliers.sort((a, b) => b.sum - a.sum);

  const rank = suppliers.findIndex((s) => s.us) + 1;
  const top12Suppliers = suppliers.slice(0, 12);
  const top12Sum = sumBy(top12Suppliers, (s) => s.sum);
  const curTotalSum = sumBy(cur, (u) => u.sum);
  const othersSum = curTotalSum - top12Sum;

  // Year-to-date (ytd) summary
  const currentYear = displayMonth.slice(0, 4);
  const ytdUnits = groupUnits.filter((u) => u.month.slice(0, 4) === currentYear && u.month <= displayMonth);
  const ytdTotalSum = sumBy(ytdUnits, (u) => u.sum);
  const ytdOurUnits = ytdUnits.filter(isOurUnit);
  const ytdOurSum = sumBy(ytdOurUnits, (u) => u.sum);
  const ytdShare = ytdTotalSum > 0 ? ytdOurSum / ytdTotalSum : 0;

  const ytdByCompetitor = groupBy(ytdUnits.filter((u) => !isOurUnit(u)), (u) => u.supplier);
  const ytdCompetitorSums = Object.values(ytdByCompetitor).map((xs) => sumBy(xs, (u) => u.sum));
  const allYtdSums = [...ytdCompetitorSums];
  if (ytdOurUnits.length > 0) {
    allYtdSums.push(ytdOurSum);
  }
  allYtdSums.sort((a, b) => b - a);
  const ytdRank = ytdOurUnits.length > 0 ? allYtdSums.indexOf(ytdOurSum) + 1 : 0;
  const ytdTotalSuppliers = allYtdSums.length;

  const ytdCompanies: MarketYtdCompanyItem[] = ourCompaniesList.map((comp) => {
    const compUnits = ytdUnits.filter((u) => u.supplier === comp.bin);
    const compSum = sumBy(compUnits, (u) => u.sum);
    const compShare = ytdTotalSum > 0 ? compSum / ytdTotalSum : 0;
    return {
      bin: comp.bin,
      name: comp.name,
      sum: compSum,
      share: compShare
    };
  });

  const ytd: MarketYtdView = {
    totalSum: ytdTotalSum,
    sum: ytdOurSum,
    share: ytdShare,
    rank: ytdRank,
    totalSuppliers: ytdTotalSuppliers,
    companies: ytdCompanies
  };

  // Methods
  const byMethod = groupBy(cur, (u) => u.method);
  const methods: MarketMethodItem[] = Object.entries(byMethod)
    .map(([name, xs]) => ({
      name,
      sum: sumBy(xs, (u) => u.sum),
      us: sumBy(xs.filter(isOurUnit), (u) => u.sum),
      contracts: countContracts(xs)
    }))
    .sort((a, b) => b.sum - a.sum);

  // Kinds
  const byKind = groupBy(cur, (u) => u.kind);
  const kinds: MarketKindItem[] = Object.entries(byKind)
    .map(([kind, xs]) => {
      const prices = xs.filter((u) => u.price > 0).map((u) => u.price);
      const usPrices = xs.filter((u) => isOurUnit(u) && u.price > 0).map((u) => u.price);
      return {
        kind,
        sum: sumBy(xs, (u) => u.sum),
        qty: sumBy(xs, (u) => u.qty),
        us: sumBy(xs.filter(isOurUnit), (u) => u.sum),
        p25: calculateQuantile(prices, 0.25),
        med: calculateQuantile(prices, 0.5),
        p75: calculateQuantile(prices, 0.75),
        usMed: usPrices.length ? calculateQuantile(usPrices, 0.5) : null,
        n: prices.length
      };
    })
    .sort((a, b) => b.sum - a.sum);

  // Lost contracts (exclude all companies from our group)
  const byContractId = groupBy(cur.filter((u) => !isOurUnit(u)), (u) => String(u.id));
  const lost: MarketLostItem[] = Object.entries(byContractId)
    .map(([idStr, xs]) => ({
      id: Number(idStr),
      date: xs[0]?.date || "",
      supplierBin: xs[0]?.supplier || "",
      supplier: xs[0]?.supplierName || xs[0]?.supplier || "",
      customerBin: xs[0]?.customer || "",
      customer: xs[0]?.customerName || xs[0]?.customer || "",
      method: xs[0]?.method || "",
      sum: sumBy(xs, (u) => u.sum),
      qty: sumBy(xs, (u) => u.qty),
      kind: xs[0]?.kind || "",
      price: xs[0]?.price || 0,
      url: contractUrl(Number(idStr))
    }))
    .sort((a, b) => b.sum - a.sum)
    .slice(0, 10);

  // Customers, each with the contracts behind the sum
  const byCustomer = groupBy(cur, (u) => u.customer);
  const customers: MarketCustomerItem[] = Object.entries(byCustomer)
    .map(([bin, xs]) => ({
      bin,
      name: xs[0]?.customerName || bin,
      sum: sumBy(xs, (u) => u.sum),
      us: sumBy(xs.filter(isOurUnit), (u) => u.sum),
      contracts: countContracts(xs),
      contractList: contractsOf(xs)
    }))
    .sort((a, b) => b.sum - a.sum)
    .slice(0, 10);

  return {
    group,
    month: displayMonth,
    total: {
      sum: curTotalSum,
      contracts: countContracts(cur),
      qty: sumBy(cur, (u) => u.qty),
      suppliers: suppliers.length,
      customers: new Set(cur.map((u) => u.customer)).size
    },
    prev: {
      sum: sumBy(prev, (u) => u.sum),
      contracts: countContracts(prev),
      toDay: lastDay
    },
    us: {
      sum: sumBy(ourUnits, (u) => u.sum),
      contracts: countContracts(ourUnits),
      qty: sumBy(ourUnits, (u) => u.qty),
      rank,
      share: curTotalSum > 0 ? sumBy(ourUnits, (u) => u.sum) / curTotalSum : 0
    },
    suppliers: top12Suppliers,
    othersSum,
    methods,
    kinds,
    lost,
    customers,
    ourCompanies: ourCompaniesList,
    ytd
  };
}

export function buildMarketView(
  units: MarketUnit[],
  asOfDate: string,
  cfg: MarketConfig = loadMarketConfig(),
  error?: string,
  updatedAt?: string,
  educationPending: MarketView["educationPending"] = {}
): MarketView {
  const pendingMonths = Object.keys(educationPending);
  const months = [...new Set([...units.map((u) => u.month), ...pendingMonths])].sort();
  const hasData = units.length > 0 || pendingMonths.length > 0;
  const ip = hasData ? buildMarketGroupView("ИП", units, asOfDate, cfg, pendingMonths) : null;
  const kt = hasData ? buildMarketGroupView("КТ", units, asOfDate, cfg) : null;
  const normalizedUpdatedAt = updatedAt?.trim() || undefined;
  const isStale = Boolean(normalizedUpdatedAt && normalizedUpdatedAt.slice(0, 10) < getPreviousWorkday(asOfDate));
  return {
    asOf: asOfDate,
    months,
    ip,
    kt,
    educationPending,
    updatedAt: normalizedUpdatedAt,
    stale: isStale,
    error
  };
}

/** Применяет те же правила, что и `loadMarketView`: `hiddenKinds`, вердикты и стоимость панелей в комплектах и мультимедийных системах. */
export function filterMarketUnitsForView(
  storedUnits: MarketUnit[],
  cfg: MarketConfig = loadMarketConfig(),
  verdicts: EducationVerdict[] = loadEducationVerdicts(),
  prices: PanelPrices = loadPanelPrices()
): ReturnType<typeof applyEducationVerdicts> {
  const hiddenKinds = new Set(cfg.hiddenKinds ?? []);
  const shown = hiddenKinds.size ? storedUnits.filter((u) => !hiddenKinds.has(u.kind)) : storedUnits;
  return applyEducationVerdicts(shown, verdicts, prices);
}

/** Собирает полный список договоров одного направления и месяца с группировкой по `String(u.id)`. */
export function buildMarketMonthContracts(
  group: "ИП" | "КТ",
  allUnits: MarketUnit[],
  month: string,
  cfg: MarketConfig = loadMarketConfig()
): MarketMonthContractsPayload {
  const ourBins = getOurBinsSet(cfg);
  const isOurUnit = (u: MarketUnit) => ourBins.has(u.supplier);
  const cur = allUnits.filter((u) => u.group === group && u.month === month);
  const contracts: MarketFullContractItem[] = Object.entries(groupBy(cur, (u) => String(u.id)))
    .map(([idStr, items]) => ({
      id: Number(idStr),
      date: items[0]?.date || "",
      supplier: items[0]?.supplierName || items[0]?.supplier || "",
      customer: items[0]?.customerName || items[0]?.customer || "",
      kind: items[0]?.kind || "",
      method: items[0]?.method || "",
      qty: sumBy(items, (u) => u.qty),
      sum: sumBy(items, (u) => u.sum),
      us: items.some(isOurUnit)
    }))
    .sort((a, b) => b.sum - a.sum || b.date.localeCompare(a.date) || b.id - a.id);

  return {
    group,
    month,
    total: {
      contracts: contracts.length,
      sum: sumBy(cur, (u) => u.sum),
      qty: sumBy(cur, (u) => u.qty)
    },
    contracts
  };
}

/** Формирует помесячные файлы договоров для ИП и КТ, включая пустые месяцы из `months`/`additionalMonths`. */
export function buildAllMarketMonthContracts(
  units: MarketUnit[],
  asOfDate: string,
  cfg: MarketConfig = loadMarketConfig(),
  educationPending: MarketView["educationPending"] = {},
  additionalMonths: string[] = []
): {
  ip: Record<string, MarketMonthContractsPayload>;
  kt: Record<string, MarketMonthContractsPayload>;
} {
  const pendingMonths = Object.keys(educationPending);
  const ipMonths = resolveMarketGroupMonths(
    units.filter((u) => u.group === "ИП"),
    asOfDate,
    [...pendingMonths, ...additionalMonths]
  ).monthKeys;
  const ktMonths = resolveMarketGroupMonths(
    units.filter((u) => u.group === "КТ"),
    asOfDate,
    additionalMonths
  ).monthKeys;

  const ip: Record<string, MarketMonthContractsPayload> = {};
  for (const month of ipMonths) {
    ip[month] = buildMarketMonthContracts("ИП", units, month, cfg);
  }
  const kt: Record<string, MarketMonthContractsPayload> = {};
  for (const month of ktMonths) {
    kt[month] = buildMarketMonthContracts("КТ", units, month, cfg);
  }
  return { ip, kt };
}
