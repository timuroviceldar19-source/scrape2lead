import { ReadOnlyBitrixClient } from "../../reporting/readOnlyClient.js";
import { LINKED_PLANS_FIELD } from "../../gzPlanLotLink.js";
import { enrichManagerNames } from "../managerNames.js";
import { formatSafeErrorStatus } from "../safeLog.js";
import { buildRadarView, emptyRadarGroup, type RadarRawDeal } from "./aggregate.js";
import type { RadarPlanOrigin, RadarView } from "./types.js";
import type { NormalizedPlanDeal } from "../plans/types.js";

export const RADAR_LOT_SELECT_FIELDS = [
  "ID",
  "TITLE",
  "STAGE_ID",
  "STAGE_SEMANTIC_ID",
  "CLOSED",
  "ASSIGNED_BY_ID",
  "COMPANY_ID",
  "DATE_CREATE",
  "BEGINDATE",
  "CLOSEDATE",
  "OPPORTUNITY",
  "ORIGIN_ID",
  "COMMENTS",
  "UF_CRM_PLAN_ID",
  "UF_CRM_PLAN_LINK",
  "UF_CRM_6627AEBD4503E",
  "UF_CRM_6627AEBD54B8D",
  "UF_CRM_6627AEBD67FFF",
  "UF_CRM_6627AEBD72587",
  "UF_CRM_6627AEBD85B4D",
  LINKED_PLANS_FIELD
] as const;

export interface CollectRadarLotRowsOptions {
  reader: ReadOnlyBitrixClient;
  userProfiles?: ReadonlyMap<string, { name: string }>;
  groups?: Array<{ managers: Array<{ id: string; name: string }> }>;
}

export interface CollectRadarLotRowsResult {
  lotRows: RadarRawDeal[];
  managerNames: Map<string, string>;
}

export async function collectRadarLotRows(
  options: CollectRadarLotRowsOptions
): Promise<CollectRadarLotRowsResult> {
  const lotRows = await options.reader.listAllBatched<Record<string, unknown>>("crm.deal.list", {
    filter: { CATEGORY_ID: 43, ORIGINATOR_ID: "scrape2lead-gz-lots" },
    select: [...RADAR_LOT_SELECT_FIELDS],
    order: { ID: "ASC" }
  });

  const names = new Map<string, string>();
  for (const g of options.groups || []) {
    for (const m of g.managers) names.set(String(m.id), m.name);
  }
  for (const [id, p] of options.userProfiles || []) {
    names.set(String(id), p.name);
  }

  const managerIdsToEnrich = lotRows
    .map(r => String(r.ASSIGNED_BY_ID || ""))
    .filter(id => Boolean(id) && !names.has(id));

  if (managerIdsToEnrich.length > 0) {
    const loadedNames = new Map([...(options.userProfiles || [])].map(([id, profile]) => [id, profile.name]));
    await enrichManagerNames(options.reader, managerIdsToEnrich, loadedNames);
    for (const [id, name] of loadedNames) {
      if (!names.has(id) || name !== `сотрудник ID ${id}`) names.set(id, name);
    }
  }

  return {
    lotRows: lotRows as unknown as RadarRawDeal[],
    managerNames: names
  };
}

export interface CollectRadarOptions extends CollectRadarLotRowsOptions {
  asOfDate: string;
  asOfTime?: string;
  portal?: string;
  planDeals?: NormalizedPlanDeal[];
  rawLots?: RadarRawDeal[];
  managerNames?: ReadonlyMap<string, string>;
  lotLinkedPlansById?: ReadonlyMap<string, readonly RadarPlanOrigin[]>;
  lotLinkedPlansByNumber?: ReadonlyMap<string, readonly RadarPlanOrigin[]>;
}

export async function collectRadarView(options: CollectRadarOptions): Promise<RadarView> {
  const started = performance.now();
  try {
    const fetched = options.rawLots
      ? { lotRows: options.rawLots, managerNames: new Map(options.managerNames) }
      : await collectRadarLotRows({
          reader: options.reader,
          userProfiles: options.userProfiles,
          groups: options.groups
        });

    const view = buildRadarView({
      lotDeals: fetched.lotRows,
      planDeals: options.planDeals,
      asOfDate: options.asOfDate,
      asOfTime: options.asOfTime,
      portal: options.portal,
      managerNames: fetched.managerNames,
      lotLinkedPlansById: options.lotLinkedPlansById,
      lotLinkedPlansByNumber: options.lotLinkedPlansByNumber
    });

    console.log(
      `[Радар] лотов воронки 43: ${fetched.lotRows.length}, ИП (подать: ${view.ip.submitToday.length}, обсуждение: ${view.ip.discussion.length}, 2й шанс: ${view.ip.secondChance.length}, пропущено: ${view.ip.missed.length}), КТ (подать: ${view.kt.submitToday.length}, пропущено: ${view.kt.missed.length}) (${Math.round(performance.now() - started)} мс)`
    );

    return view;
  } catch (err) {
    console.warn(`[Радар] ошибка сбора (${formatSafeErrorStatus(err)})`);
    return {
      asOf: options.asOfDate,
      error: "Не удалось загрузить данные Радара из Битрикс24.",
      ip: emptyRadarGroup("ИП"),
      kt: emptyRadarGroup("КТ")
    };
  }
}
