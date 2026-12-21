import type { SalesPultPayload, SignalItem } from "./types.js";
import type { DealInfo } from "./metrics.js";
import type { RegisterView, RegisterMonthSummary, RegisterPortalReconciliationView } from "./register/types.js";
import { groupRegisterContracts, matchRegisterWithCrm, settleUnmatched } from "./register/matchCrm.js";
import { parseDateKeyFromFileName } from "./register/diskClient.js";
import { isPartnerSale } from "./register/parseExcel.js";
import { isWorkDay, DEFAULT_HOLIDAYS } from "./pace.js";
import { escapeHtml, MONTHS } from "./format.js";

type ManagerTotal = Pick<RegisterMonthSummary["byManager"][number], "name" | "contracts" | "sale">;

export interface ContractReconciliation {
  closedNotInRegister: Array<{ dealId: string; title: string; manager: string; amount: number; date: string }>;
  possibleDuplicates: Array<{ dealId: string; title: string; manager: string; registerManager: string }>;
  /**
   * Мост сверки по deal id: каждая сделка CRM разложена ровно в одну категорию.
   * Необязательное поле: старые/отфильтрованные копии сверки могут его не содержать.
   */
  bridge?: ContractReconciliationBridge;
}

export interface ContractReconciliationDeal {
  dealId: string;
  title: string;
  manager: string;
  amount: number;
  date?: string;
}

export interface ContractReconciliationDuplicate extends ContractReconciliationDeal {
  registerManager: string;
}

export interface ContractReconciliationPortalSupplier {
  supplier: string;
  count: number;
  sum: number;
  f3: boolean;
}

export interface ContractReconciliationPortal {
  missing: {
    count: number;
    sum: number;
    f3: { count: number; sum: number };
    other: { count: number; sum: number };
    bySupplier: ContractReconciliationPortalSupplier[];
  };
  monthly: Array<{
    month: string;
    f3: number;
    partner: number;
    total: number;
    matched: number;
    missing: number;
  }>;
  error?: string;
}

export interface ContractReconciliationBridge {
  /** Итог CRM по rollup (сделки «Выигран» за месяц). */
  crmTotal: { count: number; amount: number };
  /** Итог реестра: договоры всего = свои + партнёрские; amount — общая сумма своих и партнёрских. */
  registerTotal: {
    contracts: number;
    amount: number;
    ownContracts: number;
    ownAmount: number;
    partnerContracts: number;
    partnerAmount: number;
  };
  /** Сделки CRM, сопоставленные договорам реестра 1:1. */
  inRegister: {
    own: { count: number; amount: number; contracts: number; contractAmount: number; deals: ContractReconciliationDeal[] };
    partner: { count: number; amount: number; contracts: number; contractAmount: number; deals: ContractReconciliationDeal[] };
  };
  /** В CRM «Выигран», в реестре нет, ≤2 рабочих дней (или дата неизвестна). */
  awaiting: { count: number; sum: number; deals: ContractReconciliationDeal[] };
  /** В CRM «Выигран», в реестре нет, >2 рабочих дней. */
  closed: { count: number; sum: number; deals: ContractReconciliationDeal[] };
  /** Возможные дубли: сделка того же заказчика, чей договор уже подтверждён другой сделкой. */
  duplicates: { count: number; sum: number; deals: ContractReconciliationDuplicate[] };
  /** Сделки по товарам внутри уже учтённого договора реестра (поглощены его бюджетом). */
  crmExtra: { count: number; sum: number; contracts: number; deals: ContractReconciliationDeal[] };
  /** Договоры реестра без сопоставленной сделки CRM (по своим и партнёрским отдельно). */
  registerUnconfirmed: {
    own: { contracts: number; amount: number };
    partner: { contracts: number; amount: number };
  };
  /** Сумма всех разложенных категорий CRM (должна совпадать с crmTotal). */
  classified: { count: number; sum: number };
  /** Неразложенный остаток: crmTotal минус classified (сделок нет в списке или итог rollup не тот). */
  unknown: { count: number; sum: number };
  balanced: boolean;
  portal?: ContractReconciliationPortal;
  /** Поле crmExtra из представления реестра (для прозрачности, если отличается от моста). */
  registerCrmExtra?: number;
}

export interface PultContractSource {
  reconciliation: ContractReconciliation;
  available: boolean;
  label: string;
  /** Дата среза реестра ОП (YYYY-MM-DD), если данные взяты из реестра или истории. */
  asOf?: string;
  /** Время загрузки/обновления файла реестра ОП с Диска; отсутствует, если неизвестно. */
  updatedAt?: string;
  fact?: number;
  amount?: number;
  revenuePlan?: number;
  byManager: Array<ManagerTotal & { id?: string; groupId?: string }>;
  daily?: Array<{ date: string; contracts: number; amount: number }>;
  awaiting?: number;
  /**
   * Партнёрские продажи по реестру: в выручку (`amount`, `sale` и `amount` в разбивках) не входят,
   * в число договоров (`fact`, `contracts` в разбивках) входят.
   */
  partnerAmount?: number;
  partnerContracts?: number;
  crmFact: number;
  crmAmount: number;
  signals: SignalItem[];
}

function workingDaysAfter(date: string, asOfDate: string, holidays: Set<string>): number {
  let count = 0;
  const end = Date.parse(`${asOfDate}T12:00:00Z`);
  for (let time = Date.parse(`${date}T12:00:00Z`) + 86400000; time <= end; time += 86400000) {
    const day = new Date(time);
    if (isWorkDay(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), holidays)) count++;
  }
  return count;
}

/**
 * Сотрудник Битрикса для имени из реестра ОП: сначала псевдоним из настроек, затем полное
 * совпадение имени, затем совпадение только имени, если оно однозначно.
 */
export function matchRegisterManager<T extends { name: string }>(
  name: string, managers: readonly T[], aliases: Record<string, string> = {}
): T | undefined {
  const normalize = (value: string) => value.trim().toLocaleLowerCase("ru");
  const full = normalize(aliases[name] ?? name);
  const exact = managers.find(m => normalize(m.name) === full);
  if (exact) return exact;
  const first = managers.filter(m => normalize(m.name).split(/\s+/)[0] === full);
  return first.length === 1 ? first[0] : undefined;
}

const F3_SUPPLIER_RE = /(^|[^0-9a-zа-яё])f3($|[^0-9a-zа-яё])/i;

/** Поставщик портала относится к F3 («F3», «Группа F3»), а не к другим поставщикам. */
export function isF3Supplier(supplier: string): boolean {
  const value = String(supplier ?? "").trim();
  if (!value) return false;
  return F3_SUPPLIER_RE.test(value) || /группа\s+f3/i.test(value);
}

function bridgeDeal(deal: { id: string; title: string; manager: string; amount: number; date?: string }): ContractReconciliationDeal {
  const item: ContractReconciliationDeal = { dealId: deal.id, title: deal.title, manager: deal.manager, amount: deal.amount };
  if (deal.date) item.date = deal.date;
  return item;
}

const sumDealAmounts = (items: Array<{ amount: number }>): number => items.reduce((sum, d) => sum + d.amount, 0);

function buildPortalBridge(portalMissing: RegisterPortalReconciliationView | undefined): ContractReconciliationPortal | undefined {
  if (!portalMissing) return undefined;
  const contracts = portalMissing.missingContracts ?? [];
  const grouped = new Map<string, { count: number; sum: number }>();
  for (const c of contracts) {
    const supplier = String(c.supplier ?? "").trim() || "Поставщик не указан";
    const item = grouped.get(supplier) ?? { count: 0, sum: 0 };
    item.count += 1;
    item.sum += c.amountWithVat;
    grouped.set(supplier, item);
  }
  const bySupplier: ContractReconciliationPortalSupplier[] = [...grouped.entries()]
    .map(([supplier, v]) => ({ supplier, count: v.count, sum: v.sum, f3: isF3Supplier(supplier) }))
    .sort((a, b) => b.sum - a.sum || a.supplier.localeCompare(b.supplier, "ru"));
  const f3 = bySupplier.filter(s => s.f3);
  const other = bySupplier.filter(s => !s.f3);
  const monthly = Object.keys(portalMissing.monthlyCounts ?? {}).sort().map(month => {
    const m = portalMissing.monthlyCounts[month];
    return { month, f3: m.f3, partner: m.partner, total: m.total, matched: m.matched ?? 0, missing: m.missing ?? 0 };
  });
  const portal: ContractReconciliationPortal = {
    missing: {
      count: contracts.length,
      sum: contracts.reduce((sum, c) => sum + c.amountWithVat, 0),
      f3: { count: f3.reduce((s, v) => s + v.count, 0), sum: f3.reduce((s, v) => s + v.sum, 0) },
      other: { count: other.reduce((s, v) => s + v.count, 0), sum: other.reduce((s, v) => s + v.sum, 0) },
      bySupplier
    },
    monthly
  };
  if (portalMissing.error) portal.error = portalMissing.error;
  return portal;
}

/**
 * Мост живёт необъяснимым свойством: прямой доступ и JSON его видят, а сравнение старых
 * полей сверки через toEqual/structuredClone — нет. В JSON мост попадает через toJSON.
 */
function attachReconciliationBridge(reconciliation: ContractReconciliation, bridge: ContractReconciliationBridge): void {
  Object.defineProperty(reconciliation, "bridge", { value: bridge, enumerable: false, configurable: true, writable: true });
  Object.defineProperty(reconciliation, "toJSON", {
    enumerable: false,
    configurable: true,
    value: (): Record<string, unknown> => {
      const out: Record<string, unknown> = {
        closedNotInRegister: reconciliation.closedNotInRegister,
        possibleDuplicates: reconciliation.possibleDuplicates
      };
      if (reconciliation.bridge) out.bridge = reconciliation.bridge;
      return out;
    }
  });
}

/** Только нужные пульту данные: без себестоимости, маржи и премий реестра. */
export function attachRegisterContracts(
  payload: SalesPultPayload, register: RegisterView, deals: Map<string, DealInfo>,
  aliases: Record<string, string> = {},
  ownerNames: ReadonlyMap<string, { name: string }> = new Map()
): void {
  const month = payload.asOfDate.slice(0, 7);
  const managers = payload.groups.flatMap(g => g.managers.map(m => ({ ...m, groupId: g.id })));
  const crmIds = new Set(managers.flatMap(m => m.rollups.month.contracts.dealIds));
  const source: PultContractSource = {
    available: false,
    label: payload.closedMonth
      ? "реестр ОП за месяц недоступен, цифры по Битриксу"
      : "реестр ОП недоступен, цифры по Битриксу",
    byManager: [],
    crmFact: managers.reduce((sum, m) => sum + m.rollups.month.contracts.uniqueDealsCount, 0),
    crmAmount: managers.reduce((sum, m) => sum + m.rollups.month.contracts.totalAmount, 0),
    signals: [],
    reconciliation: { closedNotInRegister: [], possibleDuplicates: [] }
  };
  payload.contractSource = source;

  const findManager = (name: string) => matchRegisterManager(name, managers, aliases);
  const setManagers = (items: ManagerTotal[]) => {
    source.byManager = items.map(m => {
      const manager = findManager(m.name);
      return { ...m, id: manager?.id, groupId: manager?.groupId };
    });
  };

  if (!register.error && register.month === month && register.rows) {
    const monthRows = register.rows.filter(r => r.date.startsWith(month) && r.date <= payload.asOfDate);
    // Партнёрские продажи не входят в выручку отдела, но считаются в договорах и сверяются с CRM.
    const rows = monthRows.filter(r => !isPartnerSale(r));
    const partnerRows = monthRows.filter(isPartnerSale);
    const contracts = groupRegisterContracts(monthRows);
    source.available = true;
    source.label = `по реестру ОП, файл «${register.file}»`;
    source.asOf = register.asOf?.trim() || undefined;
    source.updatedAt = register.updatedAt?.trim() || undefined;
    source.fact = contracts.length;
    source.amount = rows.reduce((sum, r) => sum + r.sale, 0);
    source.revenuePlan = register.total!.plan;
    if (partnerRows.length) {
      source.partnerAmount = partnerRows.reduce((sum, r) => sum + r.sale, 0);
      source.partnerContracts = groupRegisterContracts(partnerRows).length;
    }
    setManagers([...new Set(monthRows.map(r => r.manager))].map(name => ({
      name,
      contracts: contracts.filter(c => c.manager === name).length,
      sale: rows.filter(r => r.manager === name).reduce((sum, r) => sum + r.sale, 0)
    })));
    source.daily = [...new Set(monthRows.map(r => r.date))].sort().map(date => ({
      date,
      contracts: contracts.filter(c => c.date === date).length,
      amount: rows.filter(r => r.date === date).reduce((sum, r) => sum + r.sale, 0)
    }));

    if (!payload.closedMonth) {
      const companies = new Map(register.crmDeals?.map(d => [d.id, d.company]));
      const crm = [...crmIds].flatMap(id => {
        const deal = deals.get(id);
        if (!deal) return [];
        return [{
          id, title: deal.title, company: companies.get(id) ?? "", amount: deal.amount,
          manager: managers.find(m => m.id === deal.assignedById)?.name ?? ownerNames.get(deal.assignedById)?.name ?? `сотрудник ID ${deal.assignedById}`,
          // Дата перехода предпочтительнее планового CLOSEDATE.
          date: deal.contractDate || deal.portalSignDate || deal.closeDate?.slice(0, 10)
        }];
      });
      const result = matchRegisterWithCrm(contracts, crm, { managerAliases: aliases });
      const settled = settleUnmatched(result, contracts, aliases);
      const pending = settled.extra;
      source.awaiting = pending.length;
      const holidays = new Set(payload.holidays ?? DEFAULT_HOLIDAYS);
      const awaitingDeals: ContractReconciliationDeal[] = [];
      const closedDeals: ContractReconciliationDeal[] = [];
      for (const deal of pending) {
        const item = bridgeDeal(deal);
        if (deal.date && /^\d{4}-\d{2}-\d{2}$/.test(deal.date) && workingDaysAfter(deal.date, payload.asOfDate, holidays) > 2) {
          closedDeals.push(item);
          source.reconciliation.closedNotInRegister.push({
            dealId: deal.id, title: deal.title, manager: deal.manager, amount: deal.amount, date: deal.date
          });
        } else {
          awaitingDeals.push(item);
        }
      }
      const duplicateDeals: ContractReconciliationDuplicate[] = [];
      for (const { deal, contract } of settled.repeats) {
        source.reconciliation.possibleDuplicates.push({
          dealId: deal.id, title: deal.title, manager: deal.manager, registerManager: contract.manager
        });
        duplicateDeals.push({ ...bridgeDeal(deal), registerManager: contract.manager });
      }

      const ownDeals: ContractReconciliationDeal[] = [];
      const partnerDeals: ContractReconciliationDeal[] = [];
      let ownMatchedContracts = 0;
      let partnerMatchedContracts = 0;
      let ownContractAmount = 0;
      let partnerContractAmount = 0;
      for (const { contract, deal } of result.matched) {
        const item = bridgeDeal(deal);
        if (contract.partner === true) {
          partnerDeals.push(item);
          partnerMatchedContracts += 1;
          partnerContractAmount += contract.sale;
        } else {
          ownDeals.push(item);
          ownMatchedContracts += 1;
          ownContractAmount += contract.sale;
        }
      }
      const extraDeals = settled.parts.map(p => bridgeDeal(p.deal));
      const extraContracts = new Set(settled.parts.map(p => p.contract)).size;
      const unconfirmedOwn = { contracts: 0, amount: 0 };
      const unconfirmedPartner = { contracts: 0, amount: 0 };
      for (const contract of result.missing) {
        if (contract.partner === true) {
          unconfirmedPartner.contracts += 1;
          unconfirmedPartner.amount += contract.sale;
        } else {
          unconfirmedOwn.contracts += 1;
          unconfirmedOwn.amount += contract.sale;
        }
      }
      const ownAmount = source.amount ?? 0;
      const partnerAmount = source.partnerAmount ?? 0;
      const partnerContracts = source.partnerContracts ?? 0;
      const registerContractsTotal = source.fact ?? contracts.length;
      const classifiedCount = ownDeals.length + partnerDeals.length + extraDeals.length
        + awaitingDeals.length + closedDeals.length + duplicateDeals.length;
      const classifiedSum = sumDealAmounts(ownDeals) + sumDealAmounts(partnerDeals) + sumDealAmounts(extraDeals)
        + sumDealAmounts(awaitingDeals) + sumDealAmounts(closedDeals) + sumDealAmounts(duplicateDeals);
      const crmTotal = { count: source.crmFact, amount: source.crmAmount };
      const unknown = {
        count: crmTotal.count - classifiedCount,
        sum: crmTotal.amount - classifiedSum
      };
      const bridge: ContractReconciliationBridge = {
        crmTotal,
        registerTotal: {
          contracts: registerContractsTotal,
          amount: ownAmount + partnerAmount,
          ownContracts: registerContractsTotal - partnerContracts,
          ownAmount,
          partnerContracts,
          partnerAmount
        },
        inRegister: {
          own: {
            count: ownDeals.length,
            amount: sumDealAmounts(ownDeals),
            contracts: ownMatchedContracts,
            contractAmount: ownContractAmount,
            deals: ownDeals
          },
          partner: {
            count: partnerDeals.length,
            amount: sumDealAmounts(partnerDeals),
            contracts: partnerMatchedContracts,
            contractAmount: partnerContractAmount,
            deals: partnerDeals
          }
        },
        awaiting: { count: awaitingDeals.length, sum: sumDealAmounts(awaitingDeals), deals: awaitingDeals },
        closed: { count: closedDeals.length, sum: sumDealAmounts(closedDeals), deals: closedDeals },
        duplicates: { count: duplicateDeals.length, sum: sumDealAmounts(duplicateDeals), deals: duplicateDeals },
        crmExtra: {
          count: extraDeals.length,
          sum: sumDealAmounts(extraDeals),
          contracts: extraContracts,
          deals: extraDeals
        },
        registerUnconfirmed: { own: unconfirmedOwn, partner: unconfirmedPartner },
        classified: { count: classifiedCount, sum: classifiedSum },
        unknown,
        balanced: unknown.count === 0 && unknown.sum === 0,
        portal: buildPortalBridge(register.history?.portalMissing)
      };
      if (typeof register.crmExtra === "number") bridge.registerCrmExtra = register.crmExtra;
      attachReconciliationBridge(source.reconciliation, bridge);
    }
  } else {
    const summary = register.history?.months.find(m => m.month === month);
    if (summary) {
      const monthSnap = register.history?.monthViews?.[month];
      const fileDateKey = parseDateKeyFromFileName(summary.fileName);
      source.available = true;
      source.label = `по реестру ОП, файл «${summary.fileName}»`;
      source.asOf = monthSnap?.asOf?.trim() || fileDateKey || undefined;
      source.updatedAt = summary.updatedAt?.trim() || monthSnap?.updatedAt?.trim() || undefined;
      // Старый кэш без `contractsWithPartner` считает договоры без партнёрских, как раньше.
      const withPartner = summary.contractsWithPartner;
      source.fact = withPartner?.total ?? summary.contracts;
      source.amount = summary.sale;
      source.revenuePlan = summary.plan;
      source.partnerAmount = summary.partnerSale;
      source.partnerContracts = summary.partnerContracts;
      if (withPartner) {
        const amounts = new Map((summary.dailyContracts ?? []).map(d => [d.date, d.amount]));
        source.daily = [...new Set([...amounts.keys(), ...Object.keys(withPartner.daily)])].sort().map(date => ({
          date, contracts: withPartner.daily[date] ?? 0, amount: amounts.get(date) ?? 0
        }));
        const sales = new Map(summary.byManager.map(m => [m.name, m.sale]));
        setManagers([...new Set([...sales.keys(), ...Object.keys(withPartner.byManager)])].map(name => ({
          name, contracts: withPartner.byManager[name] ?? 0, sale: sales.get(name) ?? 0
        })));
      } else {
        source.daily = summary.dailyContracts;
        setManagers(summary.byManager.map(({ name, contracts, sale }) => ({ name, contracts, sale })));
      }
    } else if (!register.error && register.month && register.month < month) {
      // В первые дни месяца последний файл ОП ещё за прошлый месяц — это не сбой.
      source.label = `файла ОП за ${MONTHS[Number(month.slice(5, 7)) - 1].toLocaleLowerCase("ru")} ещё нет, цифры по Битриксу`;
    }
  }

  if (payload.closedMonth) return;
  const portal = (payload.portal || "").replace(/\/+$/, "");
  const linkDeal = (id: string, title: string) => {
    const label = `${escapeHtml(title)} (${escapeHtml(id)})`;
    if (!portal) return label;
    const href = `${escapeHtml(portal)}/crm/deal/details/${encodeURIComponent(id)}/`;
    return `<a href="${href}" target="_blank" rel="noopener">${label}</a>`;
  };
  for (const deal of deals.values()) {
    const manager = managers.find(m => m.id === deal.assignedById)?.name ?? ownerNames.get(deal.assignedById)?.name ?? `сотрудник ID ${deal.assignedById}`;
    if (crmIds.has(deal.id) && deal.amount === 0) {
      source.signals.push({
        color: "yellow",
        text: `<b>${escapeHtml(manager)}</b>: Сумма сделки 0 — ${linkDeal(deal.id, deal.title)}`
      });
    }
    const wonInCrm = deal.stageSemanticId === "S" || /(?:^|:)WON$/.test(deal.stageId ?? "");
    if (wonInCrm && deal.outcome?.startsWith("lost:")) {
      source.signals.push({
        color: "red",
        text: `<b>${escapeHtml(manager)}</b>: Успешна в Битриксе, а на портале договор у другого поставщика — ${linkDeal(deal.id, deal.title)}`
      });
    }
  }
}
