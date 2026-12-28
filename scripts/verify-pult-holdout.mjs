// Run with: npx tsx scripts/verify-pult-holdout.mjs
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { chromium } from "playwright";
import { attachPlanLotLinksForPult } from "../src/bitrix/gzPlanLotLink.js";
import { calculateDailyMetrics, calculateRollups } from "../src/bitrix/salesPult/metrics.js";
import { attachRegisterContracts } from "../src/bitrix/salesPult/contracts.js";
import { buildPlansMonitorView, resolvePlanLifecycleStage } from "../src/bitrix/salesPult/plans/aggregate.js";
import { buildRadarView, toPultLinkLotInput } from "../src/bitrix/salesPult/radar/aggregate.js";
import { buildRegisterView } from "../src/bitrix/salesPult/register/buildView.js";
import {
  renderFinanceHtml,
  renderFinReportsHtml,
  renderMarketHtml,
  renderPultHtml,
  renderRegisterHtml
} from "../src/bitrix/salesPult/site.js";
import { buildManagerVariant, renderManagerVariant, stripManagerDeadLinks } from "../src/bitrix/salesPult/variants/manager.js";
import { buildRopVariant, renderRopVariant } from "../src/bitrix/salesPult/variants/rop.js";
import { buildRtoVariant, renderRtoVariant } from "../src/bitrix/salesPult/variants/rto.js";

const OUT_DIR = process.env.PULT_HOLDOUT_DIR
  ? path.resolve(process.env.PULT_HOLDOUT_DIR)
  : path.join(os.tmpdir(), "pult-holdout-dist");
const PORTAL = "https://crm.holdout.invalid";
const MONTHS_15 = [
  "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
  "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
  "2027-01", "2027-02", "2027-03"
];

const VIEWPORTS = [
  { width: 375, height: 812 },
  { width: 480, height: 812 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1150, height: 900 },
  { width: 1280, height: 800 },
  { width: 1360, height: 900 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 }
];

const MANAGER_A = { id: "101", name: "Габдулла Байдавлетов" };
const MANAGER_B = { id: "202", name: "Ахмет КУАНЫШКАЛИЕВ" };
const MANAGER_C = { id: "303", name: "Мария Смирнова" };
const SECRET_B = {
  planNumber: "99528571",
  dealId: "52999",
  dealUrl: `${PORTAL}/crm/deal/details/52999/`,
  managerName: MANAGER_B.name,
  amountStr: "77654321",
  amountFormatted: "77,7",
  lotDealId: "72002",
  lotDealUrl: `${PORTAL}/crm/deal/details/72002/`
};

function almatyTimestamp(offsetMinutes = -5) {
  const ms = Date.now() + offsetMinutes * 60_000;
  const almaty = new Date(ms + 5 * 3_600_000);
  const iso = almaty.toISOString();
  return {
    asOfDate: iso.slice(0, 10),
    generatedAt: `${iso.slice(0, 10)} ${iso.slice(11, 16)} (UTC+5)`,
    asOfTimeIso: `${iso.slice(0, 19)}+05:00`,
    nowMs: ms
  };
}

function futureOrPastAlmaty(baseMs, offsetHours) {
  const d = new Date(baseMs + offsetHours * 3_600_000 + 5 * 3_600_000);
  const iso = d.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

function makePlanDeal(overrides) {
  const id = overrides.id;
  return {
    id,
    dealUrl: `${PORTAL}/crm/deal/details/${id}/`,
    planNumber: overrides.planNumber,
    planUrl: `https://procurement.gov.kz/ru/registry/show_plan/${overrides.planNumber}`,
    pointId: overrides.pointId ?? overrides.planNumber,
    month: overrides.month ?? "2026-12",
    customerName: overrides.customerName ?? "КГУ «Специализированный лицей №1»",
    customerBin: overrides.customerBin ?? "120340005678",
    itemName: overrides.itemName ?? "Интерактивная панель 75 дюймов 4K",
    truCode: overrides.truCode ?? "262030.100.000021",
    kind: overrides.kind ?? "Интерактивные панели",
    qty: overrides.qty ?? 1,
    price: overrides.price ?? overrides.sum ?? 5_000_000,
    sum: overrides.sum ?? 5_000_000,
    method: overrides.method ?? "Запрос ценовых предложений",
    portalStatus: overrides.portalStatus ?? "Опубликован",
    managerId: overrides.managerId ?? MANAGER_A.id,
    managerName: overrides.managerName ?? MANAGER_A.name,
    isNewStage: overrides.isNewStage ?? false,
    outcomeCategory: overrides.outcomeCategory ?? "open",
    group: overrides.group ?? "ИП",
    dateCreate: overrides.dateCreate ?? "2026-12-01T10:00:00+05:00",
    outcomeKey: overrides.outcomeKey ?? (overrides.outcomeCategory === "published" ? `published:${overrides.planNumber}` : ""),
    isOpen: overrides.isOpen ?? true,
    isWonCrm: overrides.isWonCrm ?? false,
    isLostCrm: overrides.isLostCrm ?? false,
    linkedLotIds: overrides.linkedLotIds ?? []
  };
}

function makeRawLot({ id, lotNumber, assignedById, endAtStr, statusText, closed = "N", semantic = "P", sum = 15_000_000, linkedPlanIds = [], planId = "", stageId = "C43:PREPARATION", customerName = "КГУ «Специализированный лицей №1»", itemName = "Интерактивная панель 75 дюймов 4K" }) {
  return {
    ID: id,
    TITLE: `GZ ${lotNumber} — ${itemName}`,
    STAGE_ID: stageId,
    STAGE_SEMANTIC_ID: semantic,
    CLOSED: closed,
    ASSIGNED_BY_ID: assignedById,
    DATE_CREATE: "2026-12-10T10:00:00+05:00",
    BEGINDATE: "2026-12-10",
    CLOSEDATE: endAtStr ? endAtStr.slice(0, 10) : "2026-12-28",
    OPPORTUNITY: String(sum),
    ORIGIN_ID: `gz-lot:${lotNumber}`,
    COMMENTS: [
      `GZ лот: ${lotNumber} (${itemName})`,
      `Приём заявок: 2026-12-10 09:00 — ${endAtStr} (время Алматы)`,
      `Статус: ${statusText}`,
      `Лот: https://procurement.gov.kz/ru/registry/lots/${lotNumber}`
    ].join("\n"),
    UF_CRM_6627AEBD4503E: "Запрос ценовых предложений",
    UF_CRM_6627AEBD54B8D: itemName,
    UF_CRM_6627AEBD67FFF: "2",
    UF_CRM_6627AEBD72587: customerName,
    UF_CRM_6627AEBD85B4D: statusText,
    ...(planId ? { UF_CRM_PLAN_ID: planId } : {}),
    ...(linkedPlanIds.length ? { UF_CRM_S2L_LINKED_PLANS: linkedPlanIds } : {})
  };
}

function buildMarketGroup(group, asOfMonth) {
  const isIp = group === "ИП";
  const months = MONTHS_15.map((m, idx) => ({
    m,
    sum: (isIp ? 240_000_000 : 180_000_000) + idx * 18_500_000,
    us: (isIp ? 48_000_000 : 22_000_000) + idx * 2_000_000,
    contracts: 18 + idx
  }));
  const makeSlice = (m) => ({
    group,
    month: m,
    total: { sum: isIp ? 3_840_000_000 : 2_120_000_000, contracts: 142, qty: 860, suppliers: 28, customers: 64 },
    prev: { sum: isIp ? 3_210_000_000 : 1_890_000_000, contracts: 120, toDay: `${m}-15` },
    us: { sum: isIp ? 912_400_000 : 410_200_000, contracts: 31, qty: 215, rank: 2, share: isIp ? 0.24 : 0.19 },
    suppliers: [
      {
        bin: "010140001234",
        name: "ТОО «Ф3 Холдинг»",
        sum: isIp ? 912_400_000 : 410_200_000,
        contracts: 31,
        qty: 215,
        us: true,
        contractList: [
          { id: 901, date: `${m}-10`, supplier: "ТОО «Ф3 Холдинг»", customer: "КГУ «Школа-гимназия №1»", kind: "Интерактивные панели", sum: 45_000_000, qty: 10, us: true, url: "https://procurement.gov.kz/ru/egzcontract/cpublic/show/901" }
        ]
      },
      {
        bin: "020240009999",
        name: "ТОО «Конкурент Плюс»",
        sum: isIp ? 1_120_000_000 : 610_000_000,
        contracts: 38,
        qty: 290,
        us: false,
        contractList: []
      }
    ],
    othersSum: isIp ? 1_807_600_000 : 1_099_800_000,
    methods: [
      { name: "Запрос ценовых предложений", sum: 1_900_000_000, us: 500_000_000, contracts: 90 },
      { name: "Открытый конкурс", sum: 1_940_000_000, us: 412_400_000, contracts: 52 }
    ],
    kinds: [
      { kind: isIp ? "Интерактивные панели" : "Ноутбуки", sum: 3_840_000_000, qty: 860, us: 912_400_000, p25: 1_200_000, med: 1_550_000, p75: 2_100_000, usMed: 1_490_000, n: 142 }
    ],
    lost: [
      {
        id: 902, date: `${m}-12`, supplierBin: "020240009999", supplier: "ТОО «Конкурент Плюс»",
        customerBin: "120340005678", customer: "КГУ «Школа №2»", method: "ЗЦП", sum: 18_500_000, qty: 10,
        kind: isIp ? "Интерактивные панели" : "Ноутбуки", price: 1_850_000,
        url: "https://procurement.gov.kz/ru/egzcontract/cpublic/show/902"
      }
    ],
    customers: [
      {
        bin: "120340005678", name: "КГУ «Управление образования области»", sum: 620_000_000, us: 180_000_000, contracts: 14,
        contractList: [
          { id: 903, date: `${m}-11`, supplier: "ТОО «Ф3 Холдинг»", customer: "КГУ «Управление образования области»", kind: isIp ? "Интерактивные панели" : "Ноутбуки", sum: 180_000_000, qty: 40, us: true, url: "https://procurement.gov.kz/ru/egzcontract/cpublic/show/903" }
        ]
      }
    ],
    ourCompanies: [{ bin: "010140001234", name: "ТОО «Ф3 Холдинг»" }],
    ytd: {
      totalSum: 5_039_200_000,
      sum: 1_233_900_000,
      share: 0.245,
      rank: 2,
      totalSuppliers: 42,
      companies: [
        { bin: "010140001234", name: "ТОО «Ф3 Холдинг»", sum: 833_900_000, share: 0.165 },
        { bin: "010140005678", name: "ТОО «Партнёр Ф3»", sum: 400_000_000, share: 0.08 }
      ]
    }
  });
  return {
    ...makeSlice(asOfMonth),
    months,
    monthViews: Object.fromEntries(MONTHS_15.map((m) => [m, makeSlice(m)]))
  };
}

function buildCompetitorsGroup(group) {
  const sampleLot = {
    annoId: "1001", lotNumber: "89001122-ОК1", date: "2026-12-05", customerBin: "120340005678",
    customerName: "КГУ «Специализированный лицей №10»", kind: "Интерактивные панели",
    status: "Закупка состоялась", admittedStatus: "Допущен", rejectionShort: "",
    bidUnitPrice: 1_490_000, bidTotalPrice: 14_900_000, plannedSum: 16_000_000,
    discountPct: 6.9, condDiscountPct: 2.0, otpKtpPct: 0, isWinner: true, isSecond: false,
    url: "https://procurement.gov.kz/ru/registry/lots/89001122-ОК1"
  };
  const makeSlice = (period) => ({
    period,
    summary: {
      lotsTotal: 84, wonLots: 62, failedLots: 14, cancelledLots: 8, activeLots: 12,
      bidsTotal: 140, bidsAdmitted: 122, bidsRejected: 18, rejectedSharePct: 12.9,
      wonSum: 1_450_000_000, wonPlanSum: 1_580_000_000, avgDiscountPct: 8.2, medianDiscountPct: 7.4,
      ourWinsCount: 14, ourWinsSum: 410_000_000
    },
    competitorsTotal: 2,
    competitors: [
      {
        bin: "020240009999", name: "ТОО «Конкурент Плюс Казахстан»", ourCompany: "", us: false,
        bids: 31, admitted: 28, rejected: 3, wins: 19, secondPlaces: 5, winRateAdmittedPct: 67.9,
        wonSum: 640_000_000, medianDiscountPct: 8.4, meanCondDiscountPct: 2.1, otpKtpCount: 2,
        totalLotsInList: 1, lotList: [sampleLot]
      },
      {
        bin: "010140001234", name: "ТОО «Ф3 Холдинг»", ourCompany: "ТОО «Ф3 Холдинг»", us: true,
        bids: 36, admitted: 32, rejected: 4, wins: 14, secondPlaces: 7, winRateAdmittedPct: 43.8,
        wonSum: 410_000_000, medianDiscountPct: 6.5, meanCondDiscountPct: 1.5, otpKtpCount: 4,
        totalLotsInList: 1, lotList: [{ ...sampleLot, lotNumber: "89001123-ОК1" }]
      }
    ],
    headToHead: [
      {
        bin: "020240009999", name: "ТОО «Конкурент Плюс Казахстан»", sharedLots: 9,
        rivalWonOverUs: 6, weWonOverRival: 3, bothLost: 0,
        lostByPrice: 4, lostByCondDiscount: 2, lostByOurRejected: 0,
        wonByPrice: 2, wonByCondDiscount: 1, wonByRivalRejected: 0,
        lots: [
          {
            annoId: "1001", lotNumber: "89001122-ОК1", date: "2026-12-05", customerBin: "120340005678",
            customerName: "КГУ «Лицей №10»", kind: "Интерактивные панели", status: "Закупка состоялась",
            ourCompany: "ТОО «Ф3 Холдинг»", ourAdmitted: "Допущен", ourPrice: 15_400_000, ourCondDisc: 1.5,
            winnerBin: "020240009999", winnerName: "ТОО «Конкурент Плюс Казахстан»", winnerPrice: 14_900_000,
            winnerDiscountPct: 6.9, winnerCondDisc: 2.0, rivalAdmitted: "Допущен", rivalPrice: 14_900_000,
            rivalCondDisc: 2.0, rivalWon: true, weWon: false, reason: "price",
            url: "https://procurement.gov.kz/ru/registry/lots/89001122-ОК1"
          }
        ]
      }
    ],
    ourRejections: [
      {
        annoId: "1002", lotNumber: "89001124-ОК1", date: "2026-12-05", ourCompany: "ТОО «Ф3 Холдинг»", ourBin: "010140001234",
        customerName: "КГУ «Лицей №10»", kind: "Интерактивные панели", status: "Закупка состоялась",
        rejectionShort: "Нет сертификата", rejectionDetail: "Не предоставлена копия сертификата соответствия",
        ourPrice: 14_500_000, ourUnitPrice: 1_450_000, winnerName: "ТОО «Конкурент Плюс Казахстан»", winnerBin: "020240009999",
        winnerPrice: 15_500_000, winnerUnitPrice: 1_550_000, cheaperThanWinner: true, cheaperByPct: 6.5,
        url: "https://procurement.gov.kz/ru/registry/lots/89001124-ОК1"
      }
    ],
    ourRejectionsCheaperCount: 1,
    losses: {
      rejected: {
        count: 1, sumOur: 14_500_000, cheaperCount: 1, cheaperSumOur: 14_500_000,
        byReason: [
          {
            key: "documents", label: "Документы", count: 1, sumOur: 14_500_000, cheaperCount: 1,
            lots: [{ lotNumber: "89001124-ОК1", date: "2026-12-05", ourCompany: "ТОО «Ф3 Холдинг»", ourPrice: 14_500_000, winnerPrice: 15_500_000, cheaper: true, url: "https://procurement.gov.kz/ru/registry/lots/89001124-ОК1" }]
          }
        ]
      },
      lostHeadToHead: {
        byPrice: { count: 4, sumOur: 120_000_000, sumGap: 8_000_000 },
        byCondDiscount: { count: 2, sumOur: 60_000_000, sumGap: -2_000_000 }
      },
      recentCheaper: { days: 7, count: 1, sumOur: 14_500_000, lots: [{ lotNumber: "89001124-ОК1", date: "2026-12-05", ourCompany: "ТОО «Ф3 Холдинг»", ourPrice: 14_500_000, winnerPrice: 15_500_000, cheaper: true, url: "https://procurement.gov.kz/ru/registry/lots/89001124-ОК1" }] }
    },
    prices: {
      rows: [
        {
          label: "Интерактивные панели 75", lotsCount: 28,
          plan: { min: 1_500_000, med: 1_650_000, max: 1_900_000, n: 28 },
          compAdmitted: { min: 1_350_000, med: 1_500_000, max: 1_850_000, n: 18 },
          compWinner: { min: 1_350_000, med: 1_480_000, max: 1_750_000, n: 14 },
          ourAdmitted: { min: 1_400_000, med: 1_550_000, max: 1_700_000, n: 10 },
          ourWinner: { min: 1_400_000, med: 1_520_000, max: 1_650_000, n: 6 }
        }
      ],
      kitsRow: null,
      excludedTypoCount: 0
    },
    specTemplates: []
  });
  return {
    group,
    ...makeSlice("all"),
    months: MONTHS_15.map((m, i) => ({ m, lots: 5 + i, wonLots: 4 + i, wonSum: 95_000_000 + i * 5_000_000, ourWonSum: 25_000_000 + i * 2_000_000 })),
    monthViews: {
      all: makeSlice("all"),
      ...Object.fromEntries(MONTHS_15.map((m) => [m, makeSlice(m)]))
    }
  };
}

function buildFinancePayload(asOfDate, generatedAt) {
  return {
    asOfDate,
    generatedAt,
    finance: {
      file: { id: "fin-1", name: "Финансовый отчёт декабрь.xlsx", uploadedAt: new Date(Date.now() - 3600_000).toISOString() },
      snapshots: [
        { dataDate: "2026-12-18", cash: 1_120_000_000, inventory: 1_450_000_000, debtors: 1_233_900_000, problemDebts: 125_400_000, loans: 420_000_000, paymentsDue: 310_000_000, revenue: 5_039_200_000, profit: 890_500_000 },
        { dataDate: asOfDate, cash: 1_284_600_000, inventory: 1_510_200_000, debtors: 1_295_100_000, problemDebts: 118_900_000, loans: 405_000_000, paymentsDue: 285_000_000, revenue: 5_245_800_000, profit: 942_300_000 }
      ],
      report: {
        dataDate: asOfDate,
        periodLabel: "01.12 – 20.12.2026",
        companies: ["ТОО Альфа", "ТОО Бета"],
        pnl: {
          current: {
            date: asOfDate,
            revenue: { values: [3_100_000_000, 2_145_800_000], total: 5_245_800_000 },
            cost: { values: [2_000_000_000, 1_410_000_000], total: 3_410_000_000 },
            expenses: { values: [510_000_000, 383_500_000], total: 893_500_000 },
            profit: { values: [590_000_000, 352_300_000], total: 942_300_000 }
          }
        },
        balances: [
          { code: "1210", label: "Дебиторская задолженность", values: [780_000_000, 515_100_000], total: 1_295_100_000 },
          { code: "1330", label: "Товары на складе", values: [910_000_000, 600_200_000], total: 1_510_200_000 }
        ],
        tax: { date: asOfDate, label: "КПН к оплате", values: [120_000_000, 80_000_000], total: 200_000_000 },
        cash: {
          banks: ["Kaspi", "Halyk"],
          rows: [
            { company: "ТОО Альфа", byBank: [420_000_000, 310_000_000], total: 730_000_000, inventory: 910_000_000 },
            { company: "ТОО Бета", byBank: [304_600_000, 250_000_000], total: 554_600_000, inventory: 600_200_000 }
          ],
          byBank: [724_600_000, 560_000_000],
          total: 1_284_600_000,
          inventory: 1_510_200_000
        },
        cashFlow: { prevDate: "2026-12-19", prev: 1_120_000_000, today: 1_284_600_000, withoutIncoming: 1_090_000_000, spent: 30_000_000 },
        incoming: [{ payer: "КГУ «Управление образования»", company: "ТОО Альфа", amount: 194_600_000 }],
        incomingTotal: 194_600_000,
        debtors: {
          companies: ["ТОО Альфа", "ТОО Бета"],
          rows: [{ name: "КГУ «Школа №1»", company: "ТОО Альфа", amount: 1_233_900_000, saleDate: "2026-11-10" }],
          totals: [1_233_900_000, 61_200_000],
          total: 1_295_100_000
        },
        problemDebts: {
          companies: ["ТОО Альфа"],
          rows: [{ name: "ТОО «Проблемный заказчик»", company: "ТОО Альфа", amount: 118_900_000, saleDate: "2026-06-01", note: "претензия" }],
          totals: [118_900_000],
          total: 118_900_000
        },
        liabilities: [{ label: "Кредиты", values: [250_000_000, 155_000_000], total: 405_000_000 }],
        payments: [{ label: "Календарь", items: [{ tag: "F3", payee: "ТОО Поставщик", amount: 285_000_000 }], total: 285_000_000 }],
        rates: [{ label: "USD/KZT", value: 501.4 }],
        warnings: []
      },
      realization: {
        files: { "client-tmc": { id: "real-1", name: "Реализация 2026.xlsx", uploadedAt: new Date().toISOString() } },
        clientTmc: {
          kind: "client-tmc",
          organization: "ТОО Альфа",
          periodLabel: "Декабрь 2026",
          hasProfit: true,
          levels: ["Клиент", "Группа", "ТМЦ"],
          totals: { qtySale: 100, qtyReturn: 0, qtyNet: 100, sumSale: 1_500_000_000, sumReturn: 0, sumNet: 1_500_000_000, excise: 0, vat: 160_714_286, sumNoTax: 1_339_285_714, cost: 920_000_000, profit: 419_285_714 },
          nodes: [
            {
              name: "КГУ «Управление образования»",
              metrics: { qtySale: 100, qtyReturn: 0, qtyNet: 100, sumSale: 1_500_000_000, sumReturn: 0, sumNet: 1_500_000_000, excise: 0, vat: 160_714_286, sumNoTax: 1_339_285_714, cost: 920_000_000, profit: 419_285_714 },
              children: [
                {
                  name: "Интерактивные панели",
                  metrics: { qtySale: 100, qtyReturn: 0, qtyNet: 100, sumSale: 1_500_000_000, sumReturn: 0, sumNet: 1_500_000_000, excise: 0, vat: 160_714_286, sumNoTax: 1_339_285_714, cost: 920_000_000, profit: 419_285_714 },
                  children: []
                }
              ]
            }
          ],
          warnings: []
        }
      }
    }
  };
}

function buildFinReportsPayload(asOfDate, generatedAt) {
  return {
    asOfDate,
    generatedAt,
    opiu: {
      file: { id: "opiu-1", name: "ОПиУ 2026.xlsx", uploadedAt: new Date(Date.now() - 3600_000).toISOString() },
      reports: [
        {
          id: "cons",
          sheetName: "ОПиУ конс.",
          isConsolidated: true,
          organization: "Группа компаний F3",
          unitLabel: "тенге без НДС",
          periodLabel: "12 мес. 2026",
          years: [
            { year: "2025", label: "2025", months: ["2025-12"] },
            { year: "2026", label: "12 мес. 2026", months: ["2026-12"] }
          ],
          months: ["2025-12", "2026-12"],
          rows: [
            { code: "010", label: "Выручка от реализации", isBold: true, isPercent: false, years: [3_840_000_000, 5_039_200_000], months: { "2025-12": 320_000_000, "2026-12": 480_000_000 } },
            { code: "011", label: "Себестоимость", isBold: false, isPercent: false, years: [2_420_000_000, 3_190_500_000], months: { "2025-12": 200_000_000, "2026-12": 300_000_000 } },
            { code: "020", label: "Валовая прибыль", isBold: true, isPercent: false, years: [1_420_000_000, 1_848_700_000], months: { "2025-12": 120_000_000, "2026-12": 180_000_000 } },
            { code: "050", label: "Чистая прибыль", isBold: true, isPercent: false, years: [810_000_000, 1_233_900_000], months: { "2025-12": 72_000_000, "2026-12": 115_000_000 } },
            { code: "ROS", label: "Рентабельность", isBold: false, isPercent: true, years: [0.21, 0.245], months: { "2025-12": 0.225, "2026-12": 0.24 } }
          ],
          breakdowns: {},
          warnings: []
        }
      ],
      balances: []
    }
  };
}

function generateSite() {
  const { asOfDate, generatedAt, asOfTimeIso, nowMs } = almatyTimestamp(-5);

  const rawPlans = [];
  // Manager A has 172 plans total, 103 open, 5 new, sum = 1 233 900 000!
  // Plus extra plans across all 15 months so total IP plan sum = 5 039 200 000!
  const remainingSumForA = 1_233_900_000;
  let sumA = 0;

  // Special linked plans for Manager A (counted inside 172)
  // 1) 1:1 active lot
  rawPlans.push(makePlanDeal({
    id: "51001", planNumber: "88417401", month: "2026-12", sum: 25_000_000,
    managerId: MANAGER_A.id, managerName: MANAGER_A.name,
    portalStatus: "Опубликован", outcomeCategory: "published", outcomeKey: "published:88417401",
    isOpen: true, linkedLotIds: ["71001"]
  }));
  sumA += 25_000_000;

  // 2) 1:N chain (4 re-announcements: ЗЦП1, ЗЦП2, ОИ3, ЗЦП10 active)
  rawPlans.push(makePlanDeal({
    id: "51002", planNumber: "88417402", month: "2026-12", sum: 32_000_000,
    managerId: MANAGER_A.id, managerName: MANAGER_A.name,
    portalStatus: "Опубликован", outcomeCategory: "published", outcomeKey: "published:88417402",
    isOpen: true, linkedLotIds: ["71011", "71012", "71013", "71014"]
  }));
  sumA += 32_000_000;

  // 3) N:1 consolidated -ОЛ- lot spanning Manager A & Manager B
  rawPlans.push(makePlanDeal({
    id: "51003", planNumber: "88417403", month: "2026-12", sum: 18_500_000,
    managerId: MANAGER_A.id, managerName: MANAGER_A.name,
    portalStatus: "Опубликован", outcomeCategory: "published", outcomeKey: "published:88417403",
    isOpen: true, linkedLotIds: ["71020"]
  }));
  sumA += 18_500_000;

  // 4) Closed lot (inRadar: false)
  rawPlans.push(makePlanDeal({
    id: "51004", planNumber: "88417404", month: "2026-12", sum: 14_000_000,
    managerId: MANAGER_A.id, managerName: MANAGER_A.name,
    portalStatus: "Опубликован", outcomeCategory: "published", outcomeKey: "published:88417404",
    isOpen: true, linkedLotIds: ["71030"]
  }));
  sumA += 14_000_000;

  // 5) Stale "Опубликован" lot with past endAt (isExpired: true, isActive: false)
  rawPlans.push(makePlanDeal({
    id: "51005", planNumber: "88417405", month: "2026-12", sum: 11_000_000,
    managerId: MANAGER_A.id, managerName: MANAGER_A.name,
    portalStatus: "Опубликован", outcomeCategory: "published", outcomeKey: "published:88417405",
    isOpen: true, linkedLotIds: ["71040"]
  }));
  sumA += 11_000_000;

  // 6) contract-draft plan (must NOT count as published-no-lot)
  rawPlans.push(makePlanDeal({
    id: "51006", planNumber: "88417406", month: "2026-12", sum: 9_000_000,
    managerId: MANAGER_A.id, managerName: MANAGER_A.name,
    portalStatus: "Проект договора", outcomeCategory: "published", outcomeKey: "contract-draft:88417406",
    isOpen: true
  }));
  sumA += 9_000_000;

  // 7) published-no-lot plan
  rawPlans.push(makePlanDeal({
    id: "51007", planNumber: "88417407", month: "2026-12", sum: 7_500_000,
    managerId: MANAGER_A.id, managerName: MANAGER_A.name,
    portalStatus: "Опубликован", outcomeCategory: "published", outcomeKey: "published:88417407",
    isOpen: true
  }));
  sumA += 7_500_000;

  // 8) Manager A plan linked to lot owned by Manager B (for isolation check!)
  rawPlans.push(makePlanDeal({
    id: "51008", planNumber: "88417408", month: "2026-12", sum: 6_400_000,
    managerId: MANAGER_A.id, managerName: MANAGER_A.name,
    portalStatus: "Опубликован", outcomeCategory: "published", outcomeKey: "published:88417408",
    isOpen: true, linkedLotIds: [SECRET_B.lotDealId]
  }));
  sumA += 6_400_000;

  // Fill Manager A to 172 total (103 open, 5 new)
  const extraACount = 172 - 8;
  const openTargetExtra = 103 - 8; // 95
  const perExtra = Math.floor((remainingSumForA - sumA) / extraACount);
  for (let i = 0; i < extraACount; i++) {
    const isLast = i === extraACount - 1;
    const val = isLast ? remainingSumForA - sumA : perExtra;
    sumA += val;
    const isOpen = i < openTargetExtra;
    const isNew = i < 5;
    const isWon = !isOpen && i < openTargetExtra + 28;
    const isLost = !isOpen && !isWon && i < openTargetExtra + 55;
    rawPlans.push(makePlanDeal({
      id: String(51100 + i),
      planNumber: String(88418000 + i),
      month: MONTHS_15[i % MONTHS_15.length],
      sum: val,
      managerId: MANAGER_A.id,
      managerName: MANAGER_A.name,
      portalStatus: isOpen ? "Утвержден" : isWon ? "Договор действует" : isLost ? "Закупка не состоялась" : "Отменен",
      outcomeCategory: isOpen ? "open" : isWon ? "won" : isLost ? "lost" : "cancelled",
      isOpen,
      isNewStage: isNew,
      isWonCrm: isWon,
      isLostCrm: isLost
    }));
  }

  // Manager B secret plan inside the SAME consolidated -ОЛ- lot 71020
  rawPlans.push(makePlanDeal({
    id: SECRET_B.dealId, planNumber: SECRET_B.planNumber, month: "2026-12", sum: 77_654_321,
    managerId: MANAGER_B.id, managerName: MANAGER_B.name,
    portalStatus: "Опубликован", outcomeCategory: "published", outcomeKey: `published:${SECRET_B.planNumber}`,
    isOpen: true, linkedLotIds: ["71020"]
  }));

  // Manager B & C big plans across 15 months so total = 5 039 200 000!
  const remainingTotal = 5_039_200_000 - remainingSumForA - 77_654_321;
  const bShare = Math.round(remainingTotal * 0.55);
  const cShare = remainingTotal - bShare;
  const bCount = 24;
  const cCount = 20;
  let bAcc = 0;
  for (let i = 0; i < bCount; i++) {
    const val = i === bCount - 1 ? bShare - bAcc : Math.floor(bShare / bCount);
    bAcc += val;
    rawPlans.push(makePlanDeal({
      id: String(52100 + i), planNumber: String(99530000 + i), month: MONTHS_15[i % MONTHS_15.length],
      sum: val, managerId: MANAGER_B.id, managerName: MANAGER_B.name,
      portalStatus: i < 12 ? "Утвержден" : "Договор действует",
      outcomeCategory: i < 12 ? "open" : "won", isOpen: i < 12, isWonCrm: i >= 12
    }));
  }
  let cAcc = 0;
  for (let i = 0; i < cCount; i++) {
    const val = i === cCount - 1 ? cShare - cAcc : Math.floor(cShare / cCount);
    cAcc += val;
    rawPlans.push(makePlanDeal({
      id: String(53100 + i), planNumber: String(77530000 + i), month: MONTHS_15[i % MONTHS_15.length],
      sum: val, managerId: MANAGER_C.id, managerName: MANAGER_C.name,
      portalStatus: i < 10 ? "Утвержден" : "Закупка не состоялась",
      outcomeCategory: i < 10 ? "open" : "lost", isOpen: i < 10, isLostCrm: i >= 10
    }));
  }

  // Lots covering every Plan↔Lot scenario
  const rawLots = [
    // 1:1 active lot
    makeRawLot({ id: "71001", lotNumber: "88417401-ЗЦП1", assignedById: MANAGER_A.id, endAtStr: futureOrPastAlmaty(nowMs, 36), statusText: "Опубликован (прием заявок)", sum: 25_000_000, linkedPlanIds: ["51001"], planId: "88417401" }),
    // 1:N chain (4 re-announcements; ЗЦП10 is active & newest, others expired/failed)
    makeRawLot({ id: "71011", lotNumber: "88417402-ЗЦП1", assignedById: MANAGER_A.id, endAtStr: futureOrPastAlmaty(nowMs, -240), statusText: "Закупка не состоялась", closed: "Y", semantic: "F", sum: 32_000_000, linkedPlanIds: ["51002"] }),
    makeRawLot({ id: "71012", lotNumber: "88417402-ЗЦП2", assignedById: MANAGER_A.id, endAtStr: futureOrPastAlmaty(nowMs, -160), statusText: "Закупка не состоялась", closed: "Y", semantic: "F", sum: 32_000_000, linkedPlanIds: ["51002"] }),
    makeRawLot({ id: "71013", lotNumber: "88417402-ОИ3", assignedById: MANAGER_A.id, endAtStr: futureOrPastAlmaty(nowMs, -72), statusText: "Закупка не состоялась", closed: "Y", semantic: "F", sum: 32_000_000, linkedPlanIds: ["51002"] }),
    makeRawLot({ id: "71014", lotNumber: "88417402-ЗЦП10", assignedById: MANAGER_A.id, endAtStr: futureOrPastAlmaty(nowMs, 20), statusText: "Опубликован (прием заявок)", sum: 32_000_000, linkedPlanIds: ["51002"] }),
    // N:1 consolidated -ОЛ- lot spanning Manager A & Manager B
    makeRawLot({ id: "71020", lotNumber: "44097736-ОЛ-ОИ2", assignedById: MANAGER_A.id, endAtStr: futureOrPastAlmaty(nowMs, 12), statusText: "Опубликован (прием заявок)", sum: 117_265_432, linkedPlanIds: ["51003", SECRET_B.dealId] }),
    // Closed lot (inRadar must be false!)
    makeRawLot({ id: "71030", lotNumber: "88417404-ЗЦП1", assignedById: MANAGER_A.id, endAtStr: futureOrPastAlmaty(nowMs, -120), statusText: "Закупка состоялась", closed: "Y", semantic: "S", sum: 14_000_000, linkedPlanIds: ["51004"] }),
    // Stale "Опубликован" lot with past endAt (isExpired: true, isActive: false!)
    makeRawLot({ id: "71040", lotNumber: "88417405-ЗЦП1", assignedById: MANAGER_A.id, endAtStr: futureOrPastAlmaty(nowMs, -48), statusText: "Опубликован (прием заявок)", closed: "N", semantic: "P", sum: 11_000_000, linkedPlanIds: ["51005"] }),
    // Manager B lot linked to Manager A plan 51008
    makeRawLot({ id: SECRET_B.lotDealId, lotNumber: "88417408-ЗЦП1", assignedById: MANAGER_B.id, endAtStr: futureOrPastAlmaty(nowMs, 60), statusText: "Опубликован (прием заявок)", sum: 6_400_000, linkedPlanIds: ["51008"] })
  ];

  const managerNames = new Map([
    [MANAGER_A.id, MANAGER_A.name],
    [MANAGER_B.id, MANAGER_B.name],
    [MANAGER_C.id, MANAGER_C.name]
  ]);

  const links = attachPlanLotLinksForPult(
    rawPlans.map((d) => ({
      id: d.id, dealUrl: d.dealUrl, planNumber: d.planNumber, planUrl: d.planUrl,
      pointId: d.pointId, managerId: d.managerId, managerName: d.managerName,
      sum: d.sum, itemName: d.itemName, linkedLotIds: d.linkedLotIds
    })),
    rawLots.map((r) => toPultLinkLotInput(r, { managerNames, portal: PORTAL })),
    nowMs
  );

  const radarView = buildRadarView({
    lotDeals: rawLots,
    planDeals: rawPlans,
    asOfDate,
    asOfTime: asOfTimeIso,
    portal: PORTAL,
    managerNames,
    lotLinkedPlansById: links.lotLinkedPlansById,
    lotLinkedPlansByNumber: links.lotLinkedPlansByNumber
  });

  const inRadarLotNumbers = new Set();
  for (const g of [radarView.ip, radarView.kt]) {
    for (const col of [g.submitToday, g.discussion, g.secondChance, g.missed]) {
      for (const card of col) {
        if (card.sourceType === "lot" && card.lotNumber) inRadarLotNumbers.add(card.lotNumber);
      }
    }
  }

  const lotIndexForStage = Object.fromEntries(
    Object.entries(links.lotIndex).map(([k, v]) => [k, { ...v, inRadar: inRadarLotNumbers.has(v.lotNumber) }])
  );
  const planDealsWithLinks = rawPlans.map(({ linkedLotIds: _l, pointId: _p, ...deal }) => {
    const refs = links.planLotRefsById.get(deal.id);
    const next = refs && refs.length > 0 ? { ...deal, lotRefs: [...refs] } : { ...deal };
    next.lifecycleStage = resolvePlanLifecycleStage(next, lotIndexForStage);
    return next;
  });
  const planDealsWithoutLinks = rawPlans.map(({ linkedLotIds: _l, pointId: _p, ...deal }) => ({ ...deal }));

  const plansView = buildPlansMonitorView(planDealsWithLinks, {
    asOfDate,
    lotIndex: links.lotIndex,
    planLotRefsById: links.planLotRefsById,
    inRadarLotNumbers
  });
  const plansViewBaseline = buildPlansMonitorView(planDealsWithoutLinks, { asOfDate });

  // Main #pult payload
  const targets = {
    daily: { calls: 10, proposals: 3, contracts: 1 },
    weekly: { calls: 50, proposals: 15, contracts: 5 },
    monthly: { calls: 200, proposals: 60, contracts: 20 }
  };
  const dealsMap = new Map([
    ["9001", { id: "9001", title: "КГУ Лицей — Панели 75", amount: 1_233_900_000, assignedById: MANAGER_A.id, stageSemanticId: "S", contractDate: asOfDate }],
    ["9002", { id: "9002", title: "КГУ Школа — Ноутбуки", amount: 98_765_432, assignedById: MANAGER_B.id, stageSemanticId: "S", contractDate: asOfDate }]
  ]);
  const daily = [MANAGER_A.id, MANAGER_B.id, MANAGER_C.id].map((managerId) =>
    calculateDailyMetrics({
      managerId,
      date: asOfDate,
      calls: [],
      kpTransitions: [],
      contractTransitions: managerId === MANAGER_A.id
        ? [{ id: "t1", dealId: "9001", stageId: "WON", createdTime: asOfTimeIso }]
        : managerId === MANAGER_B.id
          ? [{ id: "t2", dealId: "9002", stageId: "WON", createdTime: asOfTimeIso }]
          : [],
      deals: dealsMap
    })
  );
  const fullPayload = {
    asOfDate,
    generatedAt,
    portal: PORTAL,
    pultUrl: "https://f3-pult.invalid",
    callsAvailable: true,
    proposalsTracked: true,
    targets,
    dynamics: [{ date: asOfDate, calls: 0, proposals: 0, contracts: 2, amount: 1_332_665_432 }],
    holidays: [],
    groups: [
      {
        id: "sales",
        name: "Продажи",
        managers: [
          {
            id: MANAGER_A.id,
            name: MANAGER_A.name,
            active: true,
            rollups: calculateRollups({ managerId: MANAGER_A.id, asOfDate, dailyMetrics: daily, deals: dealsMap, targets }),
            topTasks: [{ id: "task-1", title: "Согласовать коммерческое предложение по панелям 75 дюймов для управления образования", deadline: asOfDate, overdue: false, status: "open", dealId: "9001" }]
          },
          {
            id: MANAGER_C.id,
            name: MANAGER_C.name,
            active: true,
            rollups: calculateRollups({ managerId: MANAGER_C.id, asOfDate, dailyMetrics: daily, deals: dealsMap, targets }),
            topTasks: []
          }
        ]
      },
      {
        id: "tenders",
        name: "Тендеры",
        managers: [
          {
            id: MANAGER_B.id,
            name: MANAGER_B.name,
            active: true,
            rollups: calculateRollups({ managerId: MANAGER_B.id, asOfDate, dailyMetrics: daily, deals: dealsMap, targets }),
            topTasks: []
          }
        ]
      }
    ],
    market: {
      asOf: asOfDate,
      months: MONTHS_15,
      ip: buildMarketGroup("ИП", "2026-12"),
      kt: buildMarketGroup("КТ", "2026-12"),
      educationPending: {}
    },
    competitors: {
      asOf: asOfDate,
      updatedAt: asOfTimeIso,
      months: MONTHS_15,
      ip: buildCompetitorsGroup("ИП"),
      kt: buildCompetitorsGroup("КТ")
    },
    plans: plansView,
    radar: radarView
  };

  const regRows = [
    { date: asOfDate, manager: MANAGER_A.name, customer: "КГУ «Школа №1»", sale: 1_233_900_000, type: "Госзакупки", product: "Панель 75", qty: 100, cost: 800_000_000, extras: 0, portal: 1_233_900_000, val: 433_900_000, bonusMop: 500_000, bonusRop: 100_000, note: null, group: "ИП", kind: "Интерактивные панели", channel: "Госзакупки" },
    { date: asOfDate, manager: MANAGER_B.name, customer: "КГУ «Секрет»", sale: 98_765_432, type: "B2B", product: "Секретный товар", qty: 1, cost: 60_000_000, extras: 0, portal: 98_765_432, val: 38_765_432, bonusMop: 100_000, bonusRop: 20_000, note: null, group: "КТ", kind: "Ноутбуки", channel: "B2B" }
  ];
  const registerView = buildRegisterView({
    fileName: "ОП декабрь 2026.xlsx",
    asOf: asOfDate,
    month: asOfDate.slice(0, 7),
    rows: regRows,
    plans: { [MANAGER_A.name]: 1_500_000_000, [MANAGER_B.name]: 500_000_000, B2B: 500_000_000 },
    missing: [],
    extraDealsCount: 0
  });
  attachRegisterContracts(fullPayload, registerView, dealsMap, {});
  const regPayload = {
    asOfDate,
    generatedAt,
    portal: PORTAL,
    pultUrl: "https://f3-pult.invalid",
    register: registerView,
    reconciliation: fullPayload.contractSource?.reconciliation
  };
  const finPayload = buildFinancePayload(asOfDate, generatedAt);
  const finReportsPayload = buildFinReportsPayload(asOfDate, generatedAt);

  // Measure payload overhead WITH vs WITHOUT Plan↔Lot links
  const baselinePayload = { ...fullPayload, plans: plansViewBaseline };
  const htmlWithLinks = renderPultHtml(fullPayload);
  const htmlBaseline = renderPultHtml(baselinePayload);
  const rawDelta = Buffer.byteLength(htmlWithLinks, "utf8") - Buffer.byteLength(htmlBaseline, "utf8");
  const gzipDelta = zlib.gzipSync(htmlWithLinks).byteLength - zlib.gzipSync(htmlBaseline).byteLength;

  // Render all 4 role variants
  const ropVar = renderRopVariant(buildRopVariant({ pult: fullPayload, reg: regPayload }));
  const rtoVar = renderRtoVariant(buildRtoVariant({ pult: fullPayload }));
  const mgrVar = renderManagerVariant(buildManagerVariant({ pult: fullPayload, reg: regPayload, planDeals: planDealsWithLinks, managerId: MANAGER_A.id }));

  // «Рынок» — отдельная страница; главный PAYLOAD больше не содержит market.
  const marketPagePayload = {
    asOfDate,
    generatedAt,
    portal: PORTAL,
    pultUrl: "https://f3-pult.invalid",
    market: fullPayload.market
  };
  const marketHtml = renderMarketHtml(marketPagePayload);
  const marketPayloadJson = JSON.stringify(marketPagePayload, null, 2);

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  for (const [dir, files] of [
    ["full", {
      "index.html": htmlWithLinks,
      "reg.html": renderRegisterHtml(regPayload),
      "fin.html": renderFinanceHtml(finPayload),
      "fin-reports.html": renderFinReportsHtml(finReportsPayload),
      "market.html": marketHtml,
      "payload-market.json": marketPayloadJson
    }],
    ["rop", { "index.html": ropVar.index, "reg.html": ropVar.reg, "market.html": marketHtml, "payload-market.json": marketPayloadJson }],
    ["rto", { "index.html": rtoVar.index, "market.html": marketHtml, "payload-market.json": marketPayloadJson }],
    ["manager", { "index.html": mgrVar.index, "reg.html": mgrVar.reg, "market.html": stripManagerDeadLinks(marketHtml), "payload-market.json": marketPayloadJson }]
  ]) {
    const target = path.join(OUT_DIR, dir);
    fs.mkdirSync(target, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(target, name), content, "utf8");
    }
  }

  return { rawDelta, gzipDelta, mgrIndexHtml: mgrVar.index, mgrRegHtml: mgrVar.reg, fullIndexHtml: htmlWithLinks };
}

function startStaticServer(rootDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      let filePath = path.join(rootDir, decodeURIComponent(reqUrl.pathname));
      if (reqUrl.pathname.endsWith("/")) filePath = path.join(filePath, "index.html");
      if (!filePath.startsWith(rootDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      res.setHeader("Content-Type", filePath.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream");
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function inspectLayout(page, label) {
  return await page.evaluate((ctxLabel) => {
    const issues = {
      headerOverlap: [],
      horizontalOverflow: null,
      leftClippedNavItem: null,
      indicatorMisaligned: null,
      orphanCurrencyWrap: [],
      managerCountsWrap: [],
      clippedFinTileValue: [],
      kpiGridOrphanHole: null
    };

    // 1. Header overlap
    const mark = document.querySelector(".bar .mark");
    const barRight = document.querySelector(".bar .bar-right");
    const navLinks = [...document.querySelectorAll(".bar .sections a")].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
    });
    const boxes = [];
    if (mark) boxes.push({ name: ".mark", r: mark.getBoundingClientRect() });
    for (const a of navLinks) boxes.push({ name: `nav:${a.textContent.trim()}`, r: a.getBoundingClientRect() });
    if (barRight) boxes.push({ name: ".bar-right", r: barRight.getBoundingClientRect() });
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].r, b = boxes[j].r;
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox > 1 && oy > 1) {
          issues.headerOverlap.push({ ctx: ctxLabel, a: boxes[i].name, b: boxes[j].name, aRect: { l: Math.round(a.left), r: Math.round(a.right), t: Math.round(a.top), b: Math.round(a.bottom) }, bRect: { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom) }, ox: Math.round(ox), oy: Math.round(oy) });
        }
      }
    }

    // 2. Horizontal overflow
    const sw = document.documentElement.scrollWidth;
    const iw = window.innerWidth;
    if (sw > iw + 1) {
      issues.horizontalOverflow = { ctx: ctxLabel, scrollWidth: sw, innerWidth: iw };
    }

    // 3. Left clipped nav item at scrollLeft = 0
    const nav = document.querySelector(".bar .sections");
    if (nav && navLinks.length > 0 && nav.scrollLeft === 0) {
      const navR = nav.getBoundingClientRect();
      const firstR = navLinks[0].getBoundingClientRect();
      if (firstR.left < navR.left - 1) {
        issues.leftClippedNavItem = { ctx: ctxLabel, navLeft: navR.left, firstLeft: firstR.left, text: navLinks[0].textContent.trim() };
      }
    }

    // 4. Indicator alignment
    const ind = document.querySelector(".sections .ind");
    const activeLink = document.querySelector(".sections a[aria-current='page']");
    if (nav && ind && activeLink && getComputedStyle(ind).display !== "none" && ind.offsetParent !== null) {
      const indR = ind.getBoundingClientRect();
      const actR = activeLink.getBoundingClientRect();
      const navR = nav.getBoundingClientRect();
      const padL = parseFloat(getComputedStyle(activeLink).paddingLeft) || 0;
      const expectedLeft = actR.left + padL;
      const delta = Math.abs(indR.left - expectedLeft);
      if (delta > 2.5 || indR.bottom > navR.bottom + 1) {
        issues.indicatorMisaligned = { ctx: ctxLabel, indLeft: indR.left, expectedLeft, delta: Number(delta.toFixed(2)), indBottom: indR.bottom, navBottom: navR.bottom };
      }
    }

    // 5. Orphan ₸ wrap (check Range.getClientRects on text node char ₸ vs previous non-whitespace char)
    const currencySelectors = ".plans-summary .readout .v, .plans-summary .plan-win-counts, .plans-summary .share .num, .radar-kpis .v, .month-tile";
    for (const host of document.querySelectorAll(currencySelectors)) {
      if (host.offsetParent === null) continue;
      // Новый непересекающийся разрез планов (plans-cut) — 4 узкие плитки с намеренно многострочным значением.
      if (host.closest(".plans-cut > .plan-cut-tile")) continue;
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const text = node.textContent || "";
        const idx = text.indexOf("₸");
        if (idx === -1) continue;
        // Find previous non-whitespace character index
        let prevIdx = idx - 1;
        while (prevIdx >= 0 && /\s/.test(text[prevIdx])) prevIdx--;
        if (prevIdx < 0) continue;
        const rPrev = document.createRange();
        rPrev.setStart(node, prevIdx);
        rPrev.setEnd(node, prevIdx + 1);
        const rCurr = document.createRange();
        rCurr.setStart(node, idx);
        rCurr.setEnd(node, idx + 1);
        const pr = rPrev.getBoundingClientRect();
        const cr = rCurr.getBoundingClientRect();
        if (pr.height > 0 && cr.height > 0 && Math.abs(cr.top - pr.top) > 4) {
          issues.orphanCurrencyWrap.push({ ctx: ctxLabel, text: text.trim().slice(0, 40), prevTop: Math.round(pr.top), currTop: Math.round(cr.top) });
        }
      }
    }

    // 6. Manager counts wrap at >= 761px
    if (window.innerWidth >= 761) {
      for (const el of document.querySelectorAll(".plans-summary .plan-win-counts, .plans-summary .share > .r:not(.head) > .num, .plans-summary .share > .cust-d > .r > .num")) {
        if (el.offsetParent === null) continue;
        const h = el.getBoundingClientRect().height;
        if (h >= 28) {
          issues.managerCountsWrap.push({ ctx: ctxLabel, text: el.innerText.trim(), height: Math.round(h) });
        }
      }
    }

    // 7. Clipped fin tile value
    for (const el of document.querySelectorAll(".fin-tile .v, .fr-tile .v")) {
      if (el.offsetParent === null) continue;
      if (el.scrollWidth > el.clientWidth + 1) {
        issues.clippedFinTileValue.push({ ctx: ctxLabel, text: el.innerText.trim(), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
      }
    }

    // 8. KPI grid orphan hole (legacy: 6 cards; plans-cut: 4 cards нового разреза планов)
    const kpiGrid = document.querySelector(".plans-outcomes");
    if (kpiGrid && kpiGrid.offsetParent !== null) {
      const cards = [...kpiGrid.children].filter((c) => c.offsetParent !== null);
      const expectedCards = kpiGrid.classList.contains("plans-cut") ? 4 : 6;
      if (cards.length !== expectedCards) {
        issues.kpiGridOrphanHole = { ctx: ctxLabel, count: cards.length, expected: expectedCards };
      } else {
        const rows = new Map();
        for (const c of cards) {
          const top = Math.round(c.getBoundingClientRect().top);
          rows.set(top, (rows.get(top) || 0) + 1);
        }
        const counts = [...rows.values()];
        if (new Set(counts).size > 1) {
          issues.kpiGridOrphanHole = { ctx: ctxLabel, rowCounts: counts };
        }
      }
    }

    return issues;
  }, label);
}

async function main() {
  const { rawDelta, gzipDelta, mgrIndexHtml, mgrRegHtml } = generateSite();
  const { server, baseUrl } = await startStaticServer(OUT_DIR);
  const browser = await chromium.launch({ headless: true });

  const gates = {
    headerOverlap: [],
    horizontalOverflow: [],
    leftClippedNavItem: [],
    indicatorAligned: [],
    orphanCurrencyWrap: [],
    managerCountsWrap: [],
    clippedFinTileValue: [],
    kpiGridOrphanHole: [],
    functional: [],
    errorsAndVars: []
  };

  const payloadOk = rawDelta <= 250 * 1024 && gzipDelta <= 50 * 1024;
  if (!payloadOk) {
    gates.functional.push(`Payload delta exceeded budget: raw=${rawDelta}B, gzip=${gzipDelta}B`);
  }

  // Security isolation check on raw HTML of manager variant
  for (const [label, html] of [["manager/index.html", mgrIndexHtml], ["manager/reg.html", mgrRegHtml]]) {
    for (const [key, secret] of Object.entries(SECRET_B)) {
      if (html.includes(secret)) {
        gates.functional.push(`Role leak in ${label}: found secret ${key}=${secret}`);
      }
    }
  }

  const roleTargets = [
    { role: "full", pages: [
      { file: "index.html", hashes: ["#pult", "#radar-ip", "#plans-ip", "#competitors-ip"] },
      { file: "reg.html", hashes: [""] },
      { file: "fin.html", hashes: [""] },
      { file: "fin-reports.html", hashes: [""] },
      { file: "market.html", hashes: ["#ip", "#kt"] }
    ]},
    { role: "rop", pages: [
      { file: "index.html", hashes: ["#pult", "#radar-ip", "#plans-ip", "#competitors-ip"] },
      { file: "reg.html", hashes: [""] },
      { file: "market.html", hashes: ["#ip", "#kt"] }
    ]},
    { role: "rto", pages: [
      { file: "index.html", hashes: ["#pult", "#radar-ip", "#plans-ip", "#competitors-ip"] },
      { file: "market.html", hashes: ["#ip", "#kt"] }
    ]},
    { role: "manager", pages: [
      { file: "index.html", hashes: ["#day", "#results", "#opportunities"] },
      { file: "reg.html", hashes: [""] },
      { file: "market.html", hashes: ["#ip", "#kt"] }
    ]}
  ];

  let checksRun = 0;
  try {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.route("https://fonts.googleapis.com/**", (r) => r.abort());
    await page.route("https://fonts.gstatic.com/**", (r) => r.abort());

    page.on("pageerror", (err) => gates.errorsAndVars.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const txt = msg.text();
        if (!txt.includes("fonts.googleapis.com") && !txt.includes("fonts.gstatic.com") && !txt.includes("ERR_FAILED")) {
          gates.errorsAndVars.push(`console.error: ${txt}`);
        }
      }
    });

    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp);
      for (const rt of roleTargets) {
        for (const p of rt.pages) {
          const url = `${baseUrl}/${rt.role}/${p.file}`;
          await page.goto(url, { waitUntil: "domcontentloaded" });
          await page.evaluate(() => new Promise((r) => setTimeout(r, 80)));

          for (const hash of p.hashes) {
            const label = `${rt.role}/${p.file}${hash} @ ${vp.width}x${vp.height}`;
            checksRun++;
            if (hash) {
              await page.evaluate((h) => { location.hash = h; }, hash);
              await page.evaluate(() => new Promise((r) => setTimeout(r, 80)));
              if (hash === "#pult") {
                const row = page.locator("#sales .trow.body").first();
                if (await row.count()) {
                  await row.click().catch(() => {});
                  await page.evaluate(() => new Promise((r) => setTimeout(r, 40)));
                }
              }
            }
            const res = await inspectLayout(page, label);
            if (res.headerOverlap.length) gates.headerOverlap.push(...res.headerOverlap);
            if (res.horizontalOverflow) gates.horizontalOverflow.push(res.horizontalOverflow);
            if (res.leftClippedNavItem) gates.leftClippedNavItem.push(res.leftClippedNavItem);
            if (res.indicatorMisaligned) gates.indicatorAligned.push(res.indicatorMisaligned);
            if (res.orphanCurrencyWrap.length) gates.orphanCurrencyWrap.push(...res.orphanCurrencyWrap);
            if (res.managerCountsWrap.length) gates.managerCountsWrap.push(...res.managerCountsWrap);
            if (res.clippedFinTileValue.length) gates.clippedFinTileValue.push(...res.clippedFinTileValue);
            if (res.kpiGridOrphanHole) gates.kpiGridOrphanHole.push(res.kpiGridOrphanHole);

            // Check font family resolution on .ytd-box (market) and .fin-real-search (fin)
            if (rt.role === "full" && vp.width === 1440 && p.file === "market.html" && hash === "#ip") {
              const fontInfo = await page.evaluate(() => {
                const el = document.querySelector(".ytd-box .readout > div:last-child .v");
                return el ? getComputedStyle(el).fontFamily : "MISSING";
              });
              if (!fontInfo.includes("Geologica")) {
                gates.errorsAndVars.push(`.ytd-box fontFamily resolved to "${fontInfo}"`);
              }
            }
            if (rt.role === "full" && vp.width === 1440 && p.file === "fin.html") {
              const fontInfo = await page.evaluate(() => {
                const el = document.querySelector(".fin-real-search");
                return el ? getComputedStyle(el).fontFamily : "MISSING";
              });
              if (!fontInfo.includes("Geologica")) {
                gates.errorsAndVars.push(`.fin-real-search fontFamily resolved to "${fontInfo}"`);
              }
            }
          }
        }
      }
    }

    // Gate 9: Functional holdouts (2027 rollover, single-row month pills, <=12 bars, deep-links ignoring pult-me, closed & expired lot badges)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${baseUrl}/full/index.html#plans-ip/all`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 80)));

    const rolloverAll = await page.evaluate(() => {
      const yearBtns = [...document.querySelectorAll("#planMonths .year-seg button")].map((b) => b.textContent.trim());
      const barCount = document.querySelectorAll("#tab-plans-ip .plans-months .months .col").length;
      const chartMeta = document.querySelector("#tab-plans-ip .plans-months .block-head .meta")?.textContent || "";
      return { yearBtns, barCount, chartMeta };
    });
    if (JSON.stringify(rolloverAll.yearBtns) !== JSON.stringify(["2026", "2027", "Все"])) {
      gates.functional.push(`Expected .year-seg [2026,2027,Все], got ${JSON.stringify(rolloverAll.yearBtns)}`);
    }
    if (rolloverAll.barCount > 12) {
      gates.functional.push(`Expected <= 12 chart bars on all, got ${rolloverAll.barCount}`);
    }

    // Switch to 2026-all at 1024px and check month pills fit on 1 row
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.evaluate(() => { location.hash = "#plans-ip/2026-all"; });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 80)));
    const singleYearRow = await page.evaluate(() => {
      const btns = [...document.querySelectorAll("#planMonths button")];
      const tops = new Set(btns.map((b) => Math.round(b.getBoundingClientRect().top)));
      return { count: btns.length, rows: tops.size, height: Math.round(document.getElementById("planMonths").getBoundingClientRect().height) };
    });
    if (singleYearRow.rows > 1) {
      gates.functional.push(`2026-all month pills wrapped to ${singleYearRow.rows} rows at 1024px (count=${singleYearRow.count}, height=${singleYearRow.height}px)`);
    }

    // Deep-link round-trip with conflicting localStorage["pult-me"]
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate((otherId) => localStorage.setItem("pult-me", otherId), MANAGER_B.id);
    for (const [hash, expectedTab, expectedQuery, matchSel] of [
      ["#radar-ip?q=88417401-ЗЦП1", "tab-radar-ip", "88417401-ЗЦП1", ".radar-card"],
      ["#plans-ip/2026-12?q=88417401", "tab-plans-ip", "88417401", ".plans-table [data-plan-id]"],
      ["#plans-ip/2026-all", "tab-plans-ip", null, null],
      ["#plans-ip/all", "tab-plans-ip", null, null]
    ]) {
      await page.goto(`${baseUrl}/full/index.html`, { waitUntil: "domcontentloaded" });
      await page.evaluate((h) => { location.hash = h; }, hash);
      await page.evaluate(() => new Promise((r) => setTimeout(r, 120)));
      const st = await page.evaluate(({ tabId, q, sel }) => {
        const pane = document.getElementById(tabId);
        const active = pane?.classList.contains("on");
        if (!q) return { active, hasQuery: true };
        const matched = [...(pane?.querySelectorAll(sel) || [])].filter((el) =>
          (el.dataset.searchKeys || "").includes(q) || (el.innerText || "").includes(q)
        );
        const input = pane?.querySelector("input[type='search']");
        return { active, hasQuery: matched.length >= 1 && input?.value === q, count: matched.length, inputVal: input?.value };
      }, { tabId: expectedTab, q: expectedQuery, sel: matchSel });
      if (!st.active || !st.hasQuery) {
        gates.functional.push(`Deep-link ${hash} failed with conflicting pult-me: ${JSON.stringify(st)}`);
      }
    }

    // Check closed lot (no #radar-ip link) & expired lot (no .is-active badge)
    await page.goto(`${baseUrl}/full/index.html#plans-ip/2026-12`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 120)));
    const lotChecks = await page.evaluate(() => {
      const closedRow = document.querySelector('[data-plan-id="51004"]');
      const expiredRow = document.querySelector('[data-plan-id="51005"]');
      return {
        closedHasRadarLink: closedRow ? !!closedRow.querySelector('a[href^="#radar-"]') : null,
        expiredHasActiveBadge: expiredRow ? !!expiredRow.querySelector(".plan-lot-badge.is-active") : null,
        expiredText: expiredRow?.querySelector(".plan-lot-badge")?.textContent || ""
      };
    });
    if (lotChecks.closedHasRadarLink !== false) {
      gates.functional.push(`Closed lot 51004 radar link check failed: ${JSON.stringify(lotChecks)}`);
    }
    if (lotChecks.expiredHasActiveBadge !== false) {
      gates.functional.push(`Expired lot 51005 active badge check failed: ${JSON.stringify(lotChecks)}`);
    }

    // Hunter dashboard functional holdout (3 tabs, period toggle, zero dead hrefs, collapsed analytics)
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${baseUrl}/manager/index.html#day`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 80)));
    const hunterCheck = await page.evaluate(() => {
      const tabs = document.querySelectorAll(".hunter-nav a[data-htab]").length;
      const commercialVisible = !!document.getElementById("commercialStrip")?.getBoundingClientRect().height;
      const badHrefs = [...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href") || "")
        .filter((h) => !h || h.includes("undefined") || h.includes("null") || h.includes("fin.html") || h.includes("fin-reports.html") || h.includes("competitors"));
      const chatText = document.getElementById("chatReportPre")?.textContent?.trim() || "";
      const analyticsOpen = !!document.getElementById("oppAnalyticsDrawer")?.hasAttribute("open");
      return { tabs, commercialVisible, badHrefs, hasChat: chatText.length > 20, analyticsOpen };
    });
    if (hunterCheck.tabs !== 3 || !hunterCheck.commercialVisible || hunterCheck.badHrefs.length > 0 || !hunterCheck.hasChat || hunterCheck.analyticsOpen) {
      gates.functional.push(`Hunter holdout failed: ${JSON.stringify(hunterCheck)}`);
    }

    // Check CSS files for undefined custom properties (also include JS-injected inline --var: declarations)
    const cssDir = path.resolve("src/bitrix/salesPult/page");
    const definedVars = new Set();
    const usedVars = [];
    for (const file of fs.readdirSync(cssDir)) {
      if (!file.endsWith(".css") && !file.endsWith(".js")) continue;
      const txt = fs.readFileSync(path.join(cssDir, file), "utf8");
      if (file.endsWith(".css")) {
        for (const m of txt.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) definedVars.add(m[1]);
        for (const m of txt.matchAll(/var\((--[a-zA-Z0-9-]+)\s*(,)?/g)) {
          if (!m[2]) usedVars.push({ file, varName: m[1] });
        }
      } else {
        for (const m of txt.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) definedVars.add(m[1]);
        for (const m of txt.matchAll(/setProperty\(\s*["'](--[a-zA-Z0-9-]+)["']/g)) definedVars.add(m[1]);
      }
    }
    for (const u of usedVars) {
      if (!definedVars.has(u.varName)) {
        gates.errorsAndVars.push(`Undefined CSS var without fallback in ${u.file}: ${u.varName}`);
      }
    }

    // Save crisp verification screenshots (clear pult-me first so full radar renders!)
    await page.setViewportSize({ width: 1150, height: 900 });
    await page.goto(`${baseUrl}/full/index.html#plans-ip/2026-all`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => { localStorage.removeItem("pult-me"); });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 200)));
    await page.screenshot({ path: path.join(OUT_DIR, "holdout-plans-1150x900.png"), fullPage: false });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${baseUrl}/full/index.html`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => { localStorage.removeItem("pult-me"); location.hash = "#radar-ip"; });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 200)));
    await page.screenshot({ path: path.join(OUT_DIR, "holdout-radar-1440x900.png"), fullPage: false });

    await page.goto(`${baseUrl}/manager/index.html#day`, { waitUntil: "domcontentloaded" });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 150)));
    await page.screenshot({ path: path.join(OUT_DIR, "holdout-hunter-1440x900.png"), fullPage: false });

    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => new Promise((r) => setTimeout(r, 150)));
    await page.screenshot({ path: path.join(OUT_DIR, "holdout-hunter-375x812.png"), fullPage: false });

    await context.close();
  } finally {
    await browser.close();
    server.close();
  }

  console.log("=== HOLDOUT VERIFICATION SUMMARY ===");
  console.log(`Checks executed: ${checksRun}`);
  console.log(`Payload Plan↔Lot delta: raw=${rawDelta} bytes (${(rawDelta / 1024).toFixed(1)} KB), gzip=${gzipDelta} bytes (${(gzipDelta / 1024).toFixed(1)} KB)`);
  let failed = 0;
  for (const [gate, list] of Object.entries(gates)) {
    const ok = list.length === 0;
    if (!ok) failed++;
    console.log(`[${ok ? "PASS" : "FAIL"}] ${gate}: ${list.length}`);
    if (!ok) {
      for (const item of list.slice(0, 12)) {
        console.log("  ", JSON.stringify(item));
      }
      if (list.length > 12) console.log(`  ... and ${list.length - 12} more`);
    }
  }
  console.log(`Screenshots saved in: ${OUT_DIR}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
