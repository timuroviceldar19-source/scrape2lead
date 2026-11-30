export interface MarketKindConfig {
  name: string;
  patterns: string[];
  textPatterns?: string[];
  /** A kind may include low-cost kits without lowering the hardware threshold. */
  minUnitPrice?: number;
}

export interface MarketGroupConfig {
  name: string;
  prefixes: string[];
  kinds: MarketKindConfig[];
}

export type OurBinConfig = string | { bin: string; name?: string };

export interface MarketConfig {
  ourBins: OurBinConfig[];
  bin?: string;
  ourCompanyNames?: Record<string, string>;
  minUnitPrice: number;
  excludedStatuses: number[];
  allowedStatuses: number[];
  methods: Record<string, string>;
  groups: {
    "ИП": MarketGroupConfig;
    "КТ": MarketGroupConfig;
  };
  /**
   * Виды товара, которые остаются в кэше, но не показываются на «Рынке» (с 30.11.2026 список пуст:
   * мультимедийные системы идут стоимостью панелей, как учебные комплекты). Применяется при чтении
   * и не входит в `marketConfigKey`, поэтому смена списка не перезагружает историю рынка.
   */
  hiddenKinds?: string[];
}

export interface MarketUnit {
  id: number;
  unitIndex?: number;
  month: string;
  date: string;
  group: "ИП" | "КТ";
  code: string;
  kind: string;
  sum: number;
  qty: number;
  price: number;
  supplier: string;
  customer: string;
  supplierName: string;
  customerName: string;
  method: string;
  us: boolean;
}

export interface MarketSupplierItem {
  bin: string;
  name: string;
  details?: string;
  sum: number;
  contracts: number;
  qty: number;
  us: boolean;
  /** The supplier's largest contracts of the month, at most 20. */
  contractList: MarketContractItem[];
}

export interface MarketCompanyItem {
  bin: string;
  name: string;
}

export interface MarketMonthCompanyItem extends MarketCompanyItem {
  sum: number;
}

export interface MarketYtdCompanyItem extends MarketCompanyItem {
  sum: number;
  share: number;
}

export interface MarketYtdView {
  totalSum: number;
  sum: number;
  share: number;
  rank: number;
  totalSuppliers: number;
  companies: MarketYtdCompanyItem[];
}

export interface MarketMonthItem {
  m: string;
  sum: number;
  us: number;
  contracts: number;
  ourCompanies?: MarketMonthCompanyItem[];
}

export interface MarketMethodItem {
  name: string;
  sum: number;
  us: number;
  contracts: number;
}

export interface MarketKindItem {
  kind: string;
  sum: number;
  qty: number;
  us: number;
  p25: number;
  med: number;
  p75: number;
  usMed: number | null;
  n: number;
}

export interface MarketLostItem {
  id: number;
  date: string;
  supplierBin: string;
  supplier: string;
  customerBin: string;
  customer: string;
  method: string;
  sum: number;
  qty: number;
  kind: string;
  price: number;
  /** The contract page on the procurement portal. */
  url: string;
}

export interface MarketContractItem {
  id: number;
  date: string;
  supplier: string;
  customer: string;
  kind: string;
  sum: number;
  qty: number;
  us: boolean;
  /** The contract page on the procurement portal. */
  url: string;
}

export interface MarketCustomerItem {
  bin: string;
  name: string;
  sum: number;
  us: number;
  contracts: number;
  /** The customer's largest contracts of the month, at most 20. */
  contractList: MarketContractItem[];
}

export type MarketGroupMonthView = Omit<MarketGroupView, "months" | "monthViews">;

export interface MarketGroupView {
  group: "ИП" | "КТ";
  month: string;
  total: {
    sum: number;
    contracts: number;
    qty: number;
    suppliers: number;
    customers: number;
  };
  prev: {
    sum: number;
    contracts: number;
    toDay: string;
  };
  us: {
    sum: number;
    contracts: number;
    qty: number;
    rank: number;
    share: number;
  };
  suppliers: MarketSupplierItem[];
  othersSum: number;
  months: MarketMonthItem[];
  monthViews?: Record<string, MarketGroupMonthView>;
  methods: MarketMethodItem[];
  kinds: MarketKindItem[];
  lost: MarketLostItem[];
  customers: MarketCustomerItem[];
  ourCompanies?: MarketCompanyItem[];
  ytd?: MarketYtdView;
}

export type MarketEducationPending = Record<string, { contracts: number; sum: number; ids: number[] }>;

export interface MarketFullContractItem {
  id: number;
  date: string;
  supplier: string;
  customer: string;
  kind: string;
  method: string;
  qty: number;
  sum: number;
  us: boolean;
}

export interface MarketMonthContractsPayload {
  group: "ИП" | "КТ";
  month: string;
  total: {
    contracts: number;
    sum: number;
    qty: number;
  };
  contracts: MarketFullContractItem[];
}

export interface MarketView {
  asOf: string;
  months?: string[];
  ip: MarketGroupView | null;
  kt: MarketGroupView | null;
  educationPending: MarketEducationPending;
  updatedAt?: string;
  stale?: boolean;
  error?: string;
}
