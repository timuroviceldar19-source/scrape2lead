export type PlanOutcome = "open" | "won" | "lost" | "cancelled" | "published";
export type PlanLifecycleStage =
  | "plan"
  | "published-no-lot"
  | "lot-active"
  | "lot-expired"
  | "lot-closed"
  | "won"
  | "lost"
  | "cancelled";
export interface PlanLotSummary {
  lotNumber: string;
  lotUrl: string;
  status: string;
  endAt: string | null;
  isConsolidated: boolean;
  inRadar: boolean;
  isActive?: boolean;
  isExpired?: boolean;
  /** Приватные поля сделки — для роли `manager` по чужим сделкам исключаются allowlist-фильтром. */
  id?: string;
  dealUrl?: string;
  managerId?: string;
  managerName?: string;
  sum?: number;
  stageId?: string;
}
export interface PlanDealItem {
  id: string;
  dealUrl: string;
  planNumber: string;
  planUrl: string;
  month: string;
  customerName: string;
  customerBin: string;
  itemName: string;
  truCode: string;
  kind: string;
  qty: number;
  price: number;
  sum: number;
  method: string;
  portalStatus: string;
  managerName: string;
  isNewStage: boolean;
  outcomeCategory: PlanOutcome;
  /** Ключи лотов в словаре `PlansGroupView.lotIndex` (первый — главный по `selectPrimaryLot`). */
  lotRefs?: string[];
  lifecycleStage?: PlanLifecycleStage;
}
export interface NormalizedPlanDeal extends PlanDealItem {
  group: "ИП" | "КТ";
  managerId: string;
  dateCreate: string;
  outcomeKey: string;
  isOpen: boolean;
  isWonCrm: boolean;
  isLostCrm: boolean;
  /** Победитель из комментария робота «Итог закупки: выиграл …»; только у проигранных сделок. */
  lostTo?: PlanLostTo;
}
export interface PlanLostTo { name: string; bin: string; contractSum: number | null }
export interface PlanLostDealItem {
  id: string; dealUrl: string; planNumber: string; planUrl: string; month: string;
  customerName: string; customerBin?: string; itemName: string; managerName: string; planSum: number; contractSum: number | null;
}
export interface PlanCompetitorItem {
  bin: string; name: string; count: number; planSum: number;
  /** Сумма известных договоров и число сделок, у которых сумма договора известна. */
  contractSum: number; knownSumCount: number;
  /** Договор меньше суммы плана больше чем на 0,5%. */
  cheaperCount: number;
  deals: PlanLostDealItem[];
}
export interface PlanLostToView {
  lostCount: number; companies: number; unknownCount: number;
  competitors: PlanCompetitorItem[];
}
export interface PlanManagerItem {
  id: string; name: string; sum: number; count: number;
  openCount: number; openSum: number; newCount: number;
  wonCount: number; wonSum: number; lostCount: number; planList: PlanDealItem[];
}
export interface PlanMethodItem { name: string; sum: number; count: number; openCount: number }
export interface PlanKindItem { kind: string; sum: number; count: number; qty: number; avgPrice: number }
export interface PlanStatusItem { status: string; sum: number; count: number }
export interface PlanCustomerItem { bin: string; name: string; sum: number; count: number; openSum: number; openCount: number; planList: PlanDealItem[] }
export interface PlanMonthBarItem { m: string; sum: number; count: number; activeSum: number; wonSum: number; newCount: number }
export interface PlanTotals {
  sum: number; count: number; qty: number; customers: number;
  openSum: number; openCount: number; newSum: number; newCount: number;
  publishedSum: number; publishedCount: number; createdLast7dCount: number; createdLast7dSum: number;
  wonSum: number; wonCount: number; lostSum: number; lostCount: number; cancelledSum: number; cancelledCount: number;
  withLotCount?: number; withLotSum?: number;
  publishedWithoutLotCount?: number; publishedWithoutLotSum?: number;
}
/** Закупки ушедших сотрудников: в таблице менеджеров их строк нет, в итогах страницы они есть. */
export interface PlanFormerManagersItem { people: number; count: number; sum: number; openCount: number; openSum: number }
/** Сумма и количество планов в непересекающейся части разреза. */
export interface PlanShareSlice { sum: number; count: number }
/**
 * Непересекающийся разрез планов: inWork + won + lost + cancelled === total по сумме и количеству.
 * Внутри inWork: inWorkNew + inWorkPublished + inWorkOther === inWork;
 * inWorkWithLot + inWorkWithoutLot === inWorkPublished; cancelledFailed + cancelledOther === cancelled.
 */
export interface PlanCutView {
  inWork: PlanShareSlice;
  won: PlanShareSlice;
  lost: PlanShareSlice;
  cancelled: PlanShareSlice;
  cancelledFailed: PlanShareSlice;
  cancelledOther: PlanShareSlice;
  inWorkNew: PlanShareSlice;
  inWorkPublished: PlanShareSlice;
  inWorkWithLot: PlanShareSlice;
  inWorkWithoutLot: PlanShareSlice;
  inWorkOther: PlanShareSlice;
}
/** Воронка «План → Лот → Победа» без КП и заявок: все планы → вышли в лот → забрали мы. */
export interface PlanFunnelView { plans: PlanShareSlice; lots: PlanShareSlice; won: PlanShareSlice }
export interface PlansGroupSliceView {
  total: PlanTotals;
  cut: PlanCutView;
  funnel: PlanFunnelView;
  managers: PlanManagerItem[];
  /** Есть, только если в срезе есть закупки ушедших сотрудников. */
  formerManagers?: PlanFormerManagersItem;
  methods: PlanMethodItem[];
  kinds: PlanKindItem[];
  statuses: PlanStatusItem[];
  customers: PlanCustomerItem[];
  lostTo: PlanLostToView;
}
export interface PlansGroupView extends PlansGroupSliceView {
  openPlans: Array<PlanDealItem & { managerId: string; isFormerManager?: boolean }>;
  /** История побед по заказчикам, включая сделки вне ограниченных списков для таблиц. */
  wonCustomers?: Array<{ bin: string; name: string }>;
  group: "ИП" | "КТ";
  months: PlanMonthBarItem[];
  monthViews: Record<string, PlansGroupSliceView>;
  /** Нормализованный словарь связанных лотов по `lotNumber` (без дублирования в списках). */
  lotIndex?: Record<string, PlanLotSummary>;
}
export interface PlansMonitorView { asOf: string; error?: string; ip?: PlansGroupView; kt?: PlansGroupView }
