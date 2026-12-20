import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { BitrixClient } from "../src/bitrix/client.js";

const LINKED_LOTS_FIELD = "UF_CRM_S2L_LINKED_LOTS";
const LINKED_PLANS_FIELD = "UF_CRM_S2L_LINKED_PLANS";
const OUTCOME_FIELD = "UF_CRM_S2L_GZ_OUTCOME";
const PLAN_ID_FIELD = "UF_CRM_PLAN_ID";
const PLANS_ORIGINATOR = "scrape2lead-gz-plans";
const LOTS_ORIGINATOR = "scrape2lead-gz-lots";
const BACKUP_DIR = resolve("runs", "f3");
const CANARY_WAIT_MS = 10_000;
const PAGE_SIZE = 50;

const FORBIDDEN_UPDATE_FIELDS = new Set([
  "STAGE_ID",
  "CATEGORY_ID",
  "CLOSED",
  "ASSIGNED_BY_ID"
]);

const PLAN_CATEGORIES = [9, 41, 29] as const;
const SKIPPED_CATEGORY_ID = 43;

interface MultiLangLabel {
  ru: string;
  en: string;
}

interface CrmUserFieldSpec {
  FIELD_NAME: string;
  USER_TYPE_ID: "crm";
  XML_ID: string;
  MULTIPLE: "Y";
  SETTINGS: { DEAL: "Y" };
  EDIT_FORM_LABEL: MultiLangLabel;
  LIST_COLUMN_LABEL: MultiLangLabel;
  LIST_FILTER_LABEL: MultiLangLabel;
  SHOW_IN_LIST: "Y";
  EDIT_IN_LIST: "Y";
  IS_SEARCHABLE: "Y";
  SORT: number;
}

interface UserFieldRecord {
  ID?: string | number;
  FIELD_NAME?: string;
  USER_TYPE_ID?: string;
  XML_ID?: string;
  MULTIPLE?: string;
  SETTINGS?: Record<string, unknown>;
}

interface DealDetailsElement {
  name: string;
  optionFlags?: string;
  options?: Record<string, unknown>;
  [key: string]: unknown;
}

interface DealDetailsSection {
  name: string;
  title?: string;
  type?: string;
  elements?: DealDetailsElement[];
  [key: string]: unknown;
}

interface DealSnapshot {
  id: string;
  categoryId: string;
  stageId: string;
  closed: string;
  assignedById: string;
  outcome: unknown;
  dateModify: string;
  targetField: string;
  targetValue: unknown;
}

interface CanarySelection {
  categoryId: number;
  originatorId: string;
  targetField: string;
  deal: Record<string, unknown>;
  linkedTargetDealId: string;
  matchedByPrefix: boolean;
}

interface FormatProbeOutcome {
  label: "plain" | "prefixed";
  sent: string[];
  getRaw: unknown;
  listRaw: unknown;
  accepted: boolean;
}

const USER_FIELD_SPECS: readonly CrmUserFieldSpec[] = [
  {
    FIELD_NAME: LINKED_LOTS_FIELD,
    USER_TYPE_ID: "crm",
    XML_ID: "S2L_LINKED_LOTS",
    MULTIPLE: "Y",
    SETTINGS: { DEAL: "Y" },
    EDIT_FORM_LABEL: { ru: "Связанные лоты (ЭГЗ)", en: "Linked GZ lots" },
    LIST_COLUMN_LABEL: { ru: "Связанные лоты (ЭГЗ)", en: "Linked GZ lots" },
    LIST_FILTER_LABEL: { ru: "Связанные лоты (ЭГЗ)", en: "Linked GZ lots" },
    SHOW_IN_LIST: "Y",
    EDIT_IN_LIST: "Y",
    IS_SEARCHABLE: "Y",
    SORT: 550
  },
  {
    FIELD_NAME: LINKED_PLANS_FIELD,
    USER_TYPE_ID: "crm",
    XML_ID: "S2L_LINKED_PLANS",
    MULTIPLE: "Y",
    SETTINGS: { DEAL: "Y" },
    EDIT_FORM_LABEL: { ru: "Связанные планы (ЭГЗ)", en: "Linked GZ plans" },
    LIST_COLUMN_LABEL: { ru: "Связанные планы (ЭГЗ)", en: "Linked GZ plans" },
    LIST_FILTER_LABEL: { ru: "Связанные планы (ЭГЗ)", en: "Linked GZ plans" },
    SHOW_IN_LIST: "Y",
    EDIT_IN_LIST: "Y",
    IS_SEARCHABLE: "Y",
    SORT: 560
  }
];

function sleep(ms: number): Promise<void> {
  return new Promise((resolveFn) => setTimeout(resolveFn, ms));
}

function fileTimestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function assertSafeUpdateFields(fields: Record<string, unknown>): void {
  for (const key of Object.keys(fields)) {
    if (FORBIDDEN_UPDATE_FIELDS.has(key.toUpperCase())) {
      throw new Error(`Refusing to pass forbidden field "${key}" in crm.deal.update`);
    }
  }
}

async function safeDealUpdate(
  client: BitrixClient,
  id: string,
  fields: Record<string, unknown>
): Promise<void> {
  assertSafeUpdateFields(fields);
  await client.call("crm.deal.update", {
    id,
    fields,
    params: { REGISTER_SONET_EVENT: "N" }
  });
}

async function getDeal(client: BitrixClient, id: string): Promise<Record<string, unknown>> {
  const result = await client.call("crm.deal.get", { id });
  if (!result || typeof result !== "object") {
    throw new Error(`crm.deal.get returned empty response for deal #${id}`);
  }
  return result as Record<string, unknown>;
}

async function listDealsCursor(
  client: BitrixClient,
  filter: Record<string, unknown>,
  select: string[],
  maxPages: number
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let lastId = 0;

  for (let page = 0; page < maxPages; page++) {
    const result = await client.call("crm.deal.list", {
      filter: { ...filter, ">ID": lastId },
      order: { ID: "ASC" },
      select,
      start: -1
    });
    const batch = Array.isArray(result) ? result as Record<string, unknown>[] : [];
    if (batch.length === 0) break;
    rows.push(...batch);
    const nextLastId = Number(batch[batch.length - 1]?.ID ?? 0);
    if (!Number.isFinite(nextLastId) || nextLastId <= lastId) break;
    lastId = nextLastId;
    if (batch.length < PAGE_SIZE) break;
  }

  return rows;
}

function normalizeText(value: unknown): string {
  return String(value ?? "").trim();
}

function extractLotPrefix(title: unknown): string | null {
  const match = normalizeText(title).match(/(\d{6,})-/);
  return match ? match[1] : null;
}

function verifyUserFieldRecord(spec: CrmUserFieldSpec, record: UserFieldRecord): {
  ok: boolean;
  issues: string[];
} {
  const issues: string[] = [];
  if (record.USER_TYPE_ID !== "crm") {
    issues.push(`USER_TYPE_ID=${String(record.USER_TYPE_ID)} (expected "crm")`);
  }
  if (record.MULTIPLE !== "Y") {
    issues.push(`MULTIPLE=${String(record.MULTIPLE)} (expected "Y")`);
  }
  const settings = record.SETTINGS ?? {};
  if (settings.DEAL !== "Y") {
    issues.push(`SETTINGS.DEAL=${String(settings.DEAL)} (expected "Y")`);
  }
  return { ok: issues.length === 0, issues };
}

async function findExistingUserField(
  client: BitrixClient,
  fieldName: string
): Promise<UserFieldRecord | null> {
  const result = await client.call("crm.deal.userfield.list", {
    filter: { FIELD_NAME: fieldName }
  });
  const list = Array.isArray(result) ? result as UserFieldRecord[] : [];
  return list.find((item) => item.FIELD_NAME === fieldName) ?? null;
}

async function ensureFields(client: BitrixClient, execute: boolean): Promise<unknown[]> {
  const results: unknown[] = [];

  for (const spec of USER_FIELD_SPECS) {
    const existing = await findExistingUserField(client, spec.FIELD_NAME);
    if (existing?.ID !== undefined) {
      const detail = await client.call("crm.deal.userfield.get", { id: existing.ID }) as UserFieldRecord;
      const check = verifyUserFieldRecord(spec, detail);
      results.push({
        field: spec.FIELD_NAME,
        action: "exists",
        id: detail.ID ?? existing.ID,
        xmlId: detail.XML_ID ?? existing.XML_ID ?? null,
        userTypeId: detail.USER_TYPE_ID ?? null,
        multiple: detail.MULTIPLE ?? null,
        settings: detail.SETTINGS ?? null,
        verified: check.ok,
        issues: check.issues
      });
      if (!check.ok) {
        throw new Error(`Userfield ${spec.FIELD_NAME} verification failed: ${check.issues.join("; ")}`);
      }
      continue;
    }

    if (!execute) {
      results.push({
        field: spec.FIELD_NAME,
        action: "would-create",
        spec: {
          FIELD_NAME: spec.FIELD_NAME,
          USER_TYPE_ID: spec.USER_TYPE_ID,
          XML_ID: spec.XML_ID,
          MULTIPLE: spec.MULTIPLE,
          SETTINGS: spec.SETTINGS,
          EDIT_FORM_LABEL: spec.EDIT_FORM_LABEL
        }
      });
      continue;
    }

    const createdId = await client.call("crm.deal.userfield.add", { fields: spec });
    const detail = await client.call("crm.deal.userfield.get", { id: createdId }) as UserFieldRecord;
    const check = verifyUserFieldRecord(spec, detail);
    results.push({
      field: spec.FIELD_NAME,
      action: "created",
      id: detail.ID ?? createdId,
      xmlId: detail.XML_ID ?? null,
      userTypeId: detail.USER_TYPE_ID ?? null,
      multiple: detail.MULTIPLE ?? null,
      settings: detail.SETTINGS ?? null,
      verified: check.ok,
      issues: check.issues
    });
    if (!check.ok) {
      throw new Error(`Created userfield ${spec.FIELD_NAME} verification failed: ${check.issues.join("; ")}`);
    }
  }

  return results;
}

function findTargetSectionIndex(sections: DealDetailsSection[], categoryId: number): number {
  if (categoryId === 9 || categoryId === 41) {
    return sections.findIndex((section) => section.name === "s2l_purchase");
  }
  if (categoryId === 29) {
    const byName = sections.findIndex((section) => section.name === "additional");
    if (byName >= 0) return byName;
    return sections.findIndex((section) =>
      normalizeText(section.title).toUpperCase().includes("ГОС ЗАКУП")
    );
  }
  return -1;
}

function collectElementNames(sections: DealDetailsSection[]): string[] {
  return sections.flatMap((section) =>
    (section.elements ?? []).map((el) => el.name).filter((name): name is string => typeof name === "string")
  );
}

function appendFieldToSection(
  sections: DealDetailsSection[],
  sectionIndex: number,
  fieldName: string
): DealDetailsSection[] {
  return sections.map((section, idx) => {
    if (idx !== sectionIndex) {
      return { ...section, elements: [...(section.elements ?? [])] };
    }
    const existingElements = section.elements ?? [];
    return {
      ...section,
      elements: [...existingElements, { name: fieldName, optionFlags: "0" }]
    };
  });
}

async function ensureLayouts(client: BitrixClient, execute: boolean): Promise<unknown[]> {
  const results: unknown[] = [];
  const ts = fileTimestamp();

  for (const categoryId of PLAN_CATEGORIES) {
    const rawConfig = await client.call("crm.deal.details.configuration.get", {
      scope: "C",
      extras: { dealCategoryId: categoryId }
    });

    if (!Array.isArray(rawConfig)) {
      results.push({
        categoryId,
        action: "skipped-empty-config",
        reason: `scope="C" returned non-array (${rawConfig === null ? "null" : typeof rawConfig})`
      });
      continue;
    }

    const sections = rawConfig as DealDetailsSection[];
    const sectionSummaries = sections.map((s) => ({
      name: s.name,
      title: s.title ?? null,
      elementCount: (s.elements ?? []).length
    }));
    const beforeFields = collectElementNames(sections);

    let backupPath: string | null = null;
    if (execute) {
      mkdirSync(BACKUP_DIR, { recursive: true });
      backupPath = resolve(BACKUP_DIR, `layout-backup-cat${categoryId}-${ts}.json`);
      writeFileSync(backupPath, `${JSON.stringify(rawConfig, null, 2)}\n`, "utf8");
    }

    if (beforeFields.includes(LINKED_LOTS_FIELD)) {
      results.push({
        categoryId,
        action: "already-present",
        field: LINKED_LOTS_FIELD,
        backupPath,
        sections: sectionSummaries
      });
      continue;
    }

    const targetIdx = findTargetSectionIndex(sections, categoryId);
    if (targetIdx < 0) {
      results.push({
        categoryId,
        action: "target-section-not-found",
        backupPath,
        sections: sectionSummaries
      });
      throw new Error(
        `Target section not found for cat=${categoryId}. Available: ${sections.map((s) => `${s.name}(${s.title ?? ""})`).join(", ")}`
      );
    }

    const targetSection = sections[targetIdx];
    const updatedSections = appendFieldToSection(sections, targetIdx, LINKED_LOTS_FIELD);

    if (!execute) {
      results.push({
        categoryId,
        action: "would-append",
        field: LINKED_LOTS_FIELD,
        targetSection: { name: targetSection.name, title: targetSection.title ?? null },
        fieldCountBefore: beforeFields.length,
        fieldCountAfter: beforeFields.length + 1,
        sections: sectionSummaries
      });
      continue;
    }

    await client.call("crm.deal.details.configuration.set", {
      scope: "C",
      extras: { dealCategoryId: categoryId },
      data: updatedSections
    });

    const readBack = await client.call("crm.deal.details.configuration.get", {
      scope: "C",
      extras: { dealCategoryId: categoryId }
    });
    const afterSections = Array.isArray(readBack) ? readBack as DealDetailsSection[] : [];
    const afterFields = collectElementNames(afterSections);
    const missingPrevious = beforeFields.filter((name) => !afterFields.includes(name));
    const hasNewField = afterFields.includes(LINKED_LOTS_FIELD);

    results.push({
      categoryId,
      action: "updated",
      field: LINKED_LOTS_FIELD,
      targetSection: { name: targetSection.name, title: targetSection.title ?? null },
      backupPath,
      hasNewField,
      fieldCountBefore: beforeFields.length,
      fieldCountAfter: afterFields.length,
      missingPreviousFields: missingPrevious
    });

    if (!hasNewField || missingPrevious.length > 0) {
      throw new Error(
        `Layout read-back verification failed for cat=${categoryId}: hasNewField=${hasNewField}, missingPrevious=${missingPrevious.join(",")}`
      );
    }
  }

  results.push({
    categoryId: SKIPPED_CATEGORY_ID,
    action: "skipped",
    reason: 'scope="C" is empty/None; skipped to avoid hiding native fields'
  });

  return results;
}

function buildSnapshot(deal: Record<string, unknown>, targetField: string): DealSnapshot {
  return {
    id: normalizeText(deal.ID),
    categoryId: normalizeText(deal.CATEGORY_ID),
    stageId: normalizeText(deal.STAGE_ID),
    closed: normalizeText(deal.CLOSED),
    assignedById: normalizeText(deal.ASSIGNED_BY_ID),
    outcome: deal[OUTCOME_FIELD] ?? null,
    dateModify: normalizeText(deal.DATE_MODIFY),
    targetField,
    targetValue: deal[targetField] ?? null
  };
}

function isEmptyCrmValue(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === "") return true;
  if (Array.isArray(value)) return value.length === 0 || value.every((v) => v === "" || v === null);
  return false;
}

function normalizeCrmIdArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => normalizeText(item)).filter(Boolean);
}

function formatCrmValue(dealId: string, format: "plain" | "prefixed"): string[] {
  return [format === "prefixed" ? `D_${dealId}` : dealId];
}

function valueContainsDealId(value: unknown, dealId: string): boolean {
  const items = normalizeCrmIdArray(value);
  return items.some((item) => item === dealId || item === `D_${dealId}`);
}

async function clearCrmField(
  client: BitrixClient,
  dealId: string,
  fieldName: string
): Promise<{ ok: boolean; method: string; readBack: unknown }> {
  const attempts: Array<{ label: string; payload: unknown }> = [
    { label: "empty-array", payload: [] },
    { label: "false", payload: false },
    { label: "empty-string", payload: "" }
  ];

  for (const attempt of attempts) {
    await safeDealUpdate(client, dealId, { [fieldName]: attempt.payload });
    const after = await getDeal(client, dealId);
    const val = after[fieldName];
    if (isEmptyCrmValue(val)) {
      return { ok: true, method: attempt.label, readBack: val ?? null };
    }
  }

  const finalDeal = await getDeal(client, dealId);
  return { ok: false, method: "exhausted", readBack: finalDeal[fieldName] ?? null };
}

async function readFieldViaList(
  client: BitrixClient,
  dealId: string,
  fieldName: string
): Promise<unknown> {
  const rows = await client.call("crm.deal.list", {
    filter: { ID: dealId },
    select: ["ID", fieldName],
    start: -1
  });
  const list = Array.isArray(rows) ? rows as Record<string, unknown>[] : [];
  return list[0]?.[fieldName] ?? null;
}

async function probeCrmFieldFormat(
  client: BitrixClient,
  dealId: string,
  fieldName: string,
  targetDealId: string
): Promise<{ chosen: "plain" | "prefixed"; outcomes: FormatProbeOutcome[] }> {
  const outcomes: FormatProbeOutcome[] = [];

  for (const label of ["plain", "prefixed"] as const) {
    const sent = formatCrmValue(targetDealId, label);
    await safeDealUpdate(client, dealId, { [fieldName]: sent });
    const getDealData = await getDeal(client, dealId);
    const getRaw = getDealData[fieldName] ?? null;
    const listRaw = await readFieldViaList(client, dealId, fieldName);
    const accepted = valueContainsDealId(getRaw, targetDealId) && valueContainsDealId(listRaw, targetDealId);
    outcomes.push({ label, sent, getRaw, listRaw, accepted });
    await clearCrmField(client, dealId, fieldName);
  }

  const prefixedOk = outcomes.find((o) => o.label === "prefixed")?.accepted ?? false;
  const plainOk = outcomes.find((o) => o.label === "plain")?.accepted ?? false;
  if (!prefixedOk && !plainOk) {
    throw new Error(`Neither "plain" nor "prefixed" format round-tripped on deal #${dealId}: ${JSON.stringify(outcomes)}`);
  }

  return { chosen: prefixedOk ? "prefixed" : "plain", outcomes };
}

function pickPreferredPlanDeal(
  plans: Record<string, unknown>[],
  categoryId: number,
  lotPrefixSet: Set<string>,
  lotByPrefix: Map<string, string>
): { deal: Record<string, unknown>; targetLotId: string; matched: boolean } {
  const stagePriority = (deal: Record<string, unknown>): number => {
    if (categoryId !== 29) return 0;
    const stage = normalizeText(deal.STAGE_ID);
    if (stage === "C29:PREPARATION") return 0;
    if (stage === "C29:NEW") return 1;
    return 2;
  };

  const sorted = [...plans].sort((a, b) => stagePriority(a) - stagePriority(b));

  for (const plan of sorted) {
    const planId = normalizeText(plan[PLAN_ID_FIELD]);
    const originId = normalizeText(plan.ORIGIN_ID);
    const matchKey = lotPrefixSet.has(planId) ? planId : lotPrefixSet.has(originId) ? originId : null;
    if (matchKey) {
      return { deal: plan, targetLotId: lotByPrefix.get(matchKey)!, matched: true };
    }
  }

  if (sorted.length === 0) {
    throw new Error(`No ${PLANS_ORIGINATOR} deals found in category ${categoryId}`);
  }
  const fallbackLotId = lotByPrefix.values().next().value;
  if (!fallbackLotId) {
    throw new Error("No lot deals found in category 43");
  }
  return { deal: sorted[0], targetLotId: fallbackLotId, matched: false };
}

async function findCanarySelections(client: BitrixClient): Promise<CanarySelection[]> {
  const lotSelect = ["ID", "CATEGORY_ID", "STAGE_ID", "TITLE", "ORIGIN_ID", "ASSIGNED_BY_ID"];
  const planSelect = ["ID", "CATEGORY_ID", "STAGE_ID", "TITLE", "ORIGIN_ID", PLAN_ID_FIELD, "ASSIGNED_BY_ID"];

  const lots = await listDealsCursor(
    client,
    { CATEGORY_ID: "43", ORIGINATOR_ID: LOTS_ORIGINATOR },
    lotSelect,
    6
  );
  if (lots.length === 0) {
    throw new Error(`No ${LOTS_ORIGINATOR} deals found in category 43`);
  }

  const lotByPrefix = new Map<string, string>();
  const lotByPrefixDeal = new Map<string, Record<string, unknown>>();
  for (const lot of lots) {
    const prefix = extractLotPrefix(lot.TITLE);
    if (prefix && !lotByPrefix.has(prefix)) {
      lotByPrefix.set(prefix, normalizeText(lot.ID));
      lotByPrefixDeal.set(prefix, lot);
    }
  }
  const lotPrefixSet = new Set(lotByPrefix.keys());

  const selections: CanarySelection[] = [];
  let matchedLotPair: { lot: Record<string, unknown>; planId: string } | null = null;

  for (const categoryId of PLAN_CATEGORIES) {
    const plans = await listDealsCursor(
      client,
      { CATEGORY_ID: String(categoryId), ORIGINATOR_ID: PLANS_ORIGINATOR },
      planSelect,
      8
    );
    const picked = pickPreferredPlanDeal(plans, categoryId, lotPrefixSet, lotByPrefix);
    selections.push({
      categoryId,
      originatorId: PLANS_ORIGINATOR,
      targetField: LINKED_LOTS_FIELD,
      deal: picked.deal,
      linkedTargetDealId: picked.targetLotId,
      matchedByPrefix: picked.matched
    });
    if (!matchedLotPair && picked.matched) {
      const planIdVal = normalizeText(picked.deal[PLAN_ID_FIELD]);
      const originVal = normalizeText(picked.deal.ORIGIN_ID);
      const key = lotByPrefixDeal.has(planIdVal) ? planIdVal : originVal;
      const lotDeal = lotByPrefixDeal.get(key);
      if (lotDeal) {
        matchedLotPair = { lot: lotDeal, planId: normalizeText(picked.deal.ID) };
      }
    }
  }

  const preferredNewLot = lots.find((l) => normalizeText(l.STAGE_ID) === "C43:NEW");
  const canaryLot = matchedLotPair?.lot ?? preferredNewLot ?? lots[0];
  const canaryLotTargetPlanId = matchedLotPair?.planId ?? normalizeText(selections[0].deal.ID);

  selections.push({
    categoryId: 43,
    originatorId: LOTS_ORIGINATOR,
    targetField: LINKED_PLANS_FIELD,
    deal: canaryLot,
    linkedTargetDealId: canaryLotTargetPlanId,
    matchedByPrefix: matchedLotPair !== null
  });

  return selections;
}

function assertSnapshotUnchanged(before: DealSnapshot, after: DealSnapshot): string[] {
  const diffs: string[] = [];
  if (before.stageId !== after.stageId) {
    diffs.push(`STAGE_ID changed: "${before.stageId}" -> "${after.stageId}"`);
  }
  if (before.closed !== after.closed) {
    diffs.push(`CLOSED changed: "${before.closed}" -> "${after.closed}"`);
  }
  if (before.assignedById !== after.assignedById) {
    diffs.push(`ASSIGNED_BY_ID changed: "${before.assignedById}" -> "${after.assignedById}"`);
  }
  if (JSON.stringify(before.outcome) !== JSON.stringify(after.outcome)) {
    diffs.push(`UF_CRM_S2L_GZ_OUTCOME changed: ${JSON.stringify(before.outcome)} -> ${JSON.stringify(after.outcome)}`);
  }
  return diffs;
}

async function runCanary(client: BitrixClient, execute: boolean): Promise<Record<string, unknown>> {
  const selections = await findCanarySelections(client);
  const beforeSnapshots: DealSnapshot[] = [];

  for (const sel of selections) {
    const dealId = normalizeText(sel.deal.ID);
    const fullDeal = await getDeal(client, dealId);
    beforeSnapshots.push(buildSnapshot(fullDeal, sel.targetField));
  }

  if (!execute) {
    return {
      mode: "dry-run",
      selections: selections.map((sel, i) => ({
        categoryId: sel.categoryId,
        dealId: beforeSnapshots[i].id,
        stageId: beforeSnapshots[i].stageId,
        targetField: sel.targetField,
        linkedTargetDealId: sel.linkedTargetDealId,
        matchedByPrefix: sel.matchedByPrefix,
        currentValue: beforeSnapshots[i].targetValue
      }))
    };
  }

  const probeTarget = selections[0];
  const probeDealId = beforeSnapshots[0].id;
  const formatProbe = await probeCrmFieldFormat(
    client,
    probeDealId,
    probeTarget.targetField,
    probeTarget.linkedTargetDealId
  );

  for (let i = 0; i < selections.length; i++) {
    const sel = selections[i];
    const dealId = beforeSnapshots[i].id;
    const payload = formatCrmValue(sel.linkedTargetDealId, formatProbe.chosen);
    await safeDealUpdate(client, dealId, { [sel.targetField]: payload });
  }

  const immediateValues: unknown[] = [];
  for (let i = 0; i < selections.length; i++) {
    const dealId = beforeSnapshots[i].id;
    const afterWrite = await getDeal(client, dealId);
    const listVal = await readFieldViaList(client, dealId, selections[i].targetField);
    immediateValues.push({
      categoryId: selections[i].categoryId,
      dealId,
      getVal: afterWrite[selections[i].targetField] ?? null,
      listVal
    });
  }

  await sleep(CANARY_WAIT_MS);

  const checks: unknown[] = [];
  let hasSideEffect = false;
  for (let i = 0; i < selections.length; i++) {
    const sel = selections[i];
    const before = beforeSnapshots[i];
    const afterWaitDeal = await getDeal(client, before.id);
    const after = buildSnapshot(afterWaitDeal, sel.targetField);
    const diffs = assertSnapshotUnchanged(before, after);
    if (diffs.length > 0) hasSideEffect = true;

    const restoreResult = isEmptyCrmValue(before.targetValue)
      ? await clearCrmField(client, before.id, sel.targetField)
      : await (async () => {
        await safeDealUpdate(client, before.id, { [sel.targetField]: before.targetValue });
        const check = await getDeal(client, before.id);
        return { ok: true, method: "restored-original", readBack: check[sel.targetField] ?? null };
      })();

    checks.push({
      categoryId: sel.categoryId,
      dealId: before.id,
      targetField: sel.targetField,
      linkedTargetDealId: sel.linkedTargetDealId,
      matchedByPrefix: sel.matchedByPrefix,
      before: {
        stageId: before.stageId,
        closed: before.closed,
        assignedById: before.assignedById,
        outcome: before.outcome,
        dateModify: before.dateModify,
        value: before.targetValue
      },
      after10s: {
        stageId: after.stageId,
        closed: after.closed,
        assignedById: after.assignedById,
        outcome: after.outcome,
        dateModify: after.dateModify,
        value: after.targetValue
      },
      sideEffectDiffs: diffs,
      unchanged: diffs.length === 0,
      restored: restoreResult
    });
  }

  return {
    mode: "execute",
    chosenFormat: formatProbe.chosen,
    formatProbe: formatProbe.outcomes,
    immediateValues,
    waitedMs: CANARY_WAIT_MS,
    allUnchanged: !hasSideEffect,
    checks
  };
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const execute = args.has("--execute");
  const doFields = args.has("--ensure-fields");
  const doLayout = args.has("--ensure-layout");
  const doCanary = args.has("--canary");

  if (!doFields && !doLayout && !doCanary) {
    throw new Error("Specify at least one action flag: --ensure-fields, --ensure-layout, --canary");
  }

  const webhook = (process.env.BITRIX24_WEBHOOK_URL ?? process.env.BITRIX_WEBHOOK_URL ?? "").trim();
  if (!webhook) {
    throw new Error("BITRIX24_WEBHOOK_URL is required");
  }

  const client = new BitrixClient(webhook);
  const report: Record<string, unknown> = {
    mode: execute ? "execute" : "dry-run",
    timestamp: new Date().toISOString()
  };

  if (doFields) {
    report.fields = await ensureFields(client, execute);
  }
  if (doLayout) {
    report.layouts = await ensureLayouts(client, execute);
  }
  if (doCanary) {
    report.canary = await runCanary(client, execute);
  }

  console.log(JSON.stringify(report, null, 2));

  if (report.canary && typeof report.canary === "object") {
    const canary = report.canary as { allUnchanged?: boolean };
    if (canary.allUnchanged === false) {
      process.exitCode = 1;
    }
  }
}

await main();
