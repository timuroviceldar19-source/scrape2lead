import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  fetchOwsLotsBatch,
  isPlanLotLinkEnabled,
  listDealsCursor,
  PLAN_LOT_LINK_ENABLED_ENV,
  safeMergeAndVerifyDealLink,
  syncOpenLotDeals,
  syncPlanLotLinks,
  withPlanLotLinkLock,
  type PlanLotBitrixClient
} from "../src/bitrix/gzLotSync.js";
import {
  FORBIDDEN_DEAL_UPDATE_FIELDS,
  LINKED_LOTS_FIELD,
  LINKED_PLANS_FIELD,
  PLAN_LOT_COMMENT_PREFIX,
  type PlanLinkDeal
} from "../src/bitrix/gzPlanLotLink.js";
import type { GzItemFamilies } from "../src/bitrix/gzDealOutcome.js";

const FAMILIES: GzItemFamilies = {
  groups: [
    ["262030.100.000021", "262030.100.000043", "279020"],
    ["262011", "262013", "262040.000.000267", "265152.790.000067"]
  ],
  wildcards: ["329959.900.000019", "329953.000"]
};

interface MockDealRecord extends Record<string, unknown> {
  ID: string;
}

interface MockTimelineComment {
  ID: string;
  ENTITY_ID: number;
  ENTITY_TYPE: string;
  COMMENT: string;
}

class MockBitrixStore implements PlanLotBitrixClient {
  readonly deals = new Map<string, MockDealRecord>();
  readonly comments: MockTimelineComment[] = [];
  readonly updates: Array<{ id: string; fields: Record<string, unknown>; params?: unknown }> = [];
  readonly commentAdds: Array<{ ENTITY_ID: number; ENTITY_TYPE: string; COMMENT: string }> = [];
  readonly listCalls: Array<Record<string, unknown>> = [];
  onAfterUpdate?: (id: string, fields: Record<string, unknown>, store: MockBitrixStore) => void;
  private nextCommentId = 1;

  constructor(deals: MockDealRecord[] = [], comments: MockTimelineComment[] = []) {
    for (const d of deals) this.deals.set(String(d.ID), { ...d });
    for (const c of comments) this.comments.push({ ...c });
  }

  async call(method: string, body: unknown = {}): Promise<unknown> {
    const params = (body ?? {}) as Record<string, unknown>;
    if (method === "crm.deal.get") {
      const id = String(params.id);
      const found = this.deals.get(id);
      return found ? { ...found } : null;
    }
    if (method === "crm.deal.update") {
      const id = String(params.id);
      const fields = (params.fields ?? {}) as Record<string, unknown>;
      for (const forbidden of FORBIDDEN_DEAL_UPDATE_FIELDS) {
        if (forbidden in fields) {
          throw new Error(`Forbidden field ${forbidden} sent to crm.deal.update`);
        }
      }
      this.updates.push({ id, fields: { ...fields }, params: params.params });
      const current = this.deals.get(id) ?? { ID: id };
      this.deals.set(id, { ...current, ...fields });
      this.onAfterUpdate?.(id, fields, this);
      return true;
    }
    if (method === "crm.deal.list") {
      this.listCalls.push(params);
      const filter = (params.filter ?? {}) as Record<string, unknown>;
      const gtId = Number(filter[">ID"] ?? 0);
      const originator = filter.ORIGINATOR_ID;
      const rows = [...this.deals.values()]
        .filter((d) => Number(d.ID) > gtId)
        .filter((d) => !originator || d.ORIGINATOR_ID === originator)
        .sort((a, b) => Number(a.ID) - Number(b.ID))
        .slice(0, 50)
        .map((d) => ({ ...d }));
      return rows;
    }
    if (method === "crm.timeline.comment.list") {
      const filter = (params.filter ?? {}) as Record<string, unknown>;
      const entityId = Number(filter.ENTITY_ID);
      const start = Number(params.start ?? 0);
      return this.comments
        .filter((c) => c.ENTITY_ID === entityId && c.ENTITY_TYPE === "deal")
        .sort((a, b) => Number(b.ID) - Number(a.ID))
        .slice(start, start + 50)
        .map((c) => ({ ID: c.ID, COMMENT: c.COMMENT }));
    }
    if (method === "crm.timeline.comment.add") {
      const fields = (params.fields ?? {}) as { ENTITY_ID: number; ENTITY_TYPE: string; COMMENT: string };
      this.commentAdds.push({ ...fields });
      this.comments.push({
        ID: String(this.nextCommentId++),
        ENTITY_ID: Number(fields.ENTITY_ID),
        ENTITY_TYPE: fields.ENTITY_TYPE,
        COMMENT: fields.COMMENT
      });
      return this.nextCommentId - 1;
    }
    throw new Error(`Unexpected Bitrix method: ${method}`);
  }
}

function makePlanDeal(overrides: Partial<PlanLinkDeal> & { ID: string }): MockDealRecord {
  return {
    ORIGINATOR_ID: "scrape2lead-gz-plans",
    CATEGORY_ID: "9",
    STAGE_ID: "C9:NEW",
    STAGE_SEMANTIC_ID: "P",
    CLOSED: "N",
    COMPANY_ID: "50",
    OPPORTUNITY: "1000000",
    UF_CRM_6A436D5A19612: "262013.000.000011",
    UF_CRM_6627AEBD54B8D: "Компьютер",
    ...overrides
  };
}

function makeLotDeal(overrides: MockDealRecord & { ORIGIN_ID: string }): MockDealRecord {
  return {
    ORIGINATOR_ID: "scrape2lead-gz-lots",
    CATEGORY_ID: "43",
    STAGE_ID: "C43:NEW",
    STAGE_SEMANTIC_ID: "P",
    CLOSED: "N",
    COMPANY_ID: "50",
    OPPORTUNITY: "1000000",
    UF_CRM_6627AEBD54B8D: "Компьютер",
    UF_CRM_6627AEBD85B4D: "Опубликован",
    DATE_CREATE: "2026-12-18T10:00:00+05:00",
    CLOSEDATE: "2026-12-25",
    ...overrides
  };
}

describe("safeMergeAndVerifyDealLink (dual-writer concurrency)", () => {
  it("re-merges when a concurrent writer adds '300' while writer A merges '200' onto ['100']", async () => {
    const store = new MockBitrixStore([
      { ID: "42481", [LINKED_LOTS_FIELD]: ["100"] }
    ]);

    // Simulate concurrent Writer B overwriting after Writer A's first update and before A's verify read-back.
    let simulatedRace = false;
    store.onAfterUpdate = (id, _fields, s) => {
      if (id === "42481" && !simulatedRace) {
        simulatedRace = true;
        s.deals.set(id, { ...s.deals.get(id)!, [LINKED_LOTS_FIELD]: ["100", "300"] });
      }
    };

    const result = await safeMergeAndVerifyDealLink(store, "42481", ["200"], {
      targetField: LINKED_LOTS_FIELD,
      isLot: false
    });

    expect(result.action).toBe("updated");
    expect(result.retried).toBe(true);
    expect(result.finalIds).toEqual(["100", "200", "300"]);
    expect(store.deals.get("42481")?.[LINKED_LOTS_FIELD]).toEqual(["100", "200", "300"]);
    for (const u of store.updates) {
      expect(u.params).toEqual({ REGISTER_SONET_EVENT: "N" });
      for (const f of FORBIDDEN_DEAL_UPDATE_FIELDS) expect(u.fields).not.toHaveProperty(f);
    }
  });

  it("skips update when all IDs already exist (idempotent)", async () => {
    const store = new MockBitrixStore([
      { ID: "42481", [LINKED_LOTS_FIELD]: ["100", "200"] }
    ]);
    const result = await safeMergeAndVerifyDealLink(store, "42481", ["D_200"], {
      targetField: LINKED_LOTS_FIELD,
      isLot: false
    });
    expect(result.action).toBe("skipped");
    expect(store.updates).toHaveLength(0);
  });
});

describe("syncPlanLotLinks", () => {
  it("writes zero timeline comments by default (silent backfill --no-comments)", async () => {
    const store = new MockBitrixStore([
      makePlanDeal({
        ID: "501",
        UF_CRM_PLAN_ID: "89541760",
        UF_CRM_PLAN_LINK: "https://zakup.gov.kz/plan/89541760",
        CLOSED: "N"
      }),
      makeLotDeal({
        ID: "901",
        ORIGIN_ID: "gz-lot:89541760-ЗЦП1"
      })
    ]);

    const report = await syncPlanLotLinks(store, {
      execute: true,
      itemFamilies: FAMILIES
    });

    expect(report.totals.tier1).toBe(1);
    expect(report.totals.lotsUpdated).toBe(1);
    expect(report.totals.plansUpdated).toBe(1);
    expect(report.totals.scalarPlanFieldsWritten).toBe(1);
    expect(report.totals.commentsPosted).toBe(0);
    expect(store.commentAdds).toHaveLength(0);

    expect(store.deals.get("901")?.[LINKED_PLANS_FIELD]).toEqual(["501"]);
    expect(store.deals.get("901")?.UF_CRM_PLAN_ID).toBe("89541760");
    expect(store.deals.get("901")?.UF_CRM_PLAN_LINK).toBe("https://zakup.gov.kz/plan/89541760");
    expect(store.deals.get("501")?.[LINKED_LOTS_FIELD]).toEqual(["901"]);
  });

  it("posts 1 comment for newly linked open plan, skips closed plan, skips duplicate on second run", async () => {
    const store = new MockBitrixStore([
      makePlanDeal({ ID: "601", UF_CRM_PLAN_ID: "11111111", CLOSED: "N", STAGE_SEMANTIC_ID: "P" }),
      makePlanDeal({ ID: "602", UF_CRM_PLAN_ID: "22222222", CLOSED: "Y", STAGE_SEMANTIC_ID: "S" }),
      makeLotDeal({ ID: "911", ORIGIN_ID: "gz-lot:11111111-ЗЦП1" }),
      makeLotDeal({ ID: "912", ORIGIN_ID: "gz-lot:22222222-ЗЦП1" })
    ]);

    const first = await syncPlanLotLinks(store, {
      execute: true,
      withComments: true,
      itemFamilies: FAMILIES
    });

    expect(first.totals.commentsPosted).toBe(1);
    expect(first.totals.commentsSkippedClosed).toBe(1);
    expect(store.commentAdds).toHaveLength(1);
    expect(store.commentAdds[0].ENTITY_ID).toBe(601);
    expect(store.commentAdds[0].COMMENT).toContain(PLAN_LOT_COMMENT_PREFIX);
    expect(store.commentAdds[0].COMMENT).toContain("11111111-ЗЦП1");

    // Second run with the same store: link already exists -> 0 new comments.
    const second = await syncPlanLotLinks(store, {
      execute: true,
      withComments: true,
      itemFamilies: FAMILIES
    });
    expect(second.totals.commentsPosted).toBe(0);
    expect(store.commentAdds).toHaveLength(1);

    // Even if link field were cleared while timeline comment remains, hasExistingLotComment deduplicates it.
    store.deals.set("601", { ...store.deals.get("601")!, [LINKED_LOTS_FIELD]: [] });
    const third = await syncPlanLotLinks(store, {
      execute: true,
      withComments: true,
      itemFamilies: FAMILIES
    });
    expect(third.totals.commentsPosted).toBe(0);
    expect(third.totals.commentsSkippedDuplicate).toBe(1);
    expect(store.commentAdds).toHaveLength(1);
  });

  it("handles consolidated -ОЛ- lot (N:1): skips scalar plan fields, writes plain array to both plans", async () => {
    const store = new MockBitrixStore([
      makePlanDeal({ ID: "59353", UF_CRM_PLAN_ID: "89191155" }),
      makePlanDeal({ ID: "59495", UF_CRM_PLAN_ID: "89191356" }),
      makeLotDeal({
        ID: "77001",
        ORIGIN_ID: "gz-lot:44097736-ОЛ-ОИ2",
        UF_CRM_6627AEBD85B4D: "Опубликован"
      })
    ]);

    const report = await syncPlanLotLinks(store, {
      execute: true,
      itemFamilies: FAMILIES,
      fetchOwsLots: async (lotNumbers) => {
        expect(lotNumbers).toEqual(["44097736-ОЛ-ОИ2"]);
        return [{ lotNumber: "44097736-ОЛ-ОИ2", pointList: [89191155, 89191356], status: "Закупка состоялась" }];
      }
    });

    expect(report.totals.tier2).toBe(1);
    expect(report.totals.scalarPlanFieldsWritten).toBe(0);
    expect(report.totals.statusDriftCount).toBe(1);
    expect(report.statusDrift[0]).toEqual({
      lotId: "77001",
      lotNumber: "44097736-ОЛ-ОИ2",
      bitrixStatus: "Опубликован",
      owsStatus: "Закупка состоялась"
    });

    const lotAfter = store.deals.get("77001")!;
    expect(lotAfter[LINKED_PLANS_FIELD]).toEqual(["59353", "59495"]);
    expect(lotAfter.UF_CRM_PLAN_ID).toBeUndefined();
    expect(lotAfter.UF_CRM_PLAN_LINK).toBeUndefined();
    // Status drift MUST NOT mutate lot status!
    expect(lotAfter.UF_CRM_6627AEBD85B4D).toBe("Опубликован");
    expect(store.deals.get("59353")?.[LINKED_LOTS_FIELD]).toEqual(["77001"]);
    expect(store.deals.get("59495")?.[LINKED_LOTS_FIELD]).toEqual(["77001"]);
  });

  it("enforces single-writer guard when S2L_PLAN_LOT_LINK_ENABLED !== '1'", async () => {
    const store = new MockBitrixStore([
      makePlanDeal({ ID: "501", UF_CRM_PLAN_ID: "89541760" }),
      makeLotDeal({ ID: "901", ORIGIN_ID: "gz-lot:89541760-ЗЦП1" })
    ]);

    expect(isPlanLotLinkEnabled({}, false)).toBe(false);
    expect(isPlanLotLinkEnabled({ [PLAN_LOT_LINK_ENABLED_ENV]: "0" }, false)).toBe(false);
    expect(isPlanLotLinkEnabled({ [PLAN_LOT_LINK_ENABLED_ENV]: "1" }, false)).toBe(true);
    expect(isPlanLotLinkEnabled({}, true)).toBe(true);

    const skipped = await syncPlanLotLinks(store, {
      execute: true,
      requireEnabledEnv: true,
      env: { [PLAN_LOT_LINK_ENABLED_ENV]: "0" },
      itemFamilies: FAMILIES
    });
    expect(skipped.totals.lotsProcessed).toBe(0);
    expect(store.updates).toHaveLength(0);

    const ran = await syncPlanLotLinks(store, {
      execute: true,
      requireEnabledEnv: true,
      env: { [PLAN_LOT_LINK_ENABLED_ENV]: "1" },
      itemFamilies: FAMILIES
    });
    expect(ran.totals.lotsUpdated).toBe(1);
    expect(store.deals.get("901")?.[LINKED_PLANS_FIELD]).toEqual(["501"]);
  });
});

describe("lockfile, cursor pagination, OWS batch, and syncOpenLotDeals", () => {
  it("protects concurrent runs with lockfile, recovers stale lock, and releases in finally", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "s2l-lock-"));
    const lockPath = path.join(tmpDir, "plan-lot-link.lock");
    try {
      const now = new Date("2026-12-20T12:00:00Z");
      await withPlanLotLinkLock(async () => {
        await expect(
          withPlanLotLinkLock(async () => "nope", { lockPath, now, runId: "second", staleMinutes: 60 })
        ).rejects.toThrow(/already running/);
      }, { lockPath, now, runId: "first", staleMinutes: 60 });
      expect(fs.existsSync(lockPath)).toBe(false);

      // Write stale lock (> 60 min old) and confirm recovery.
      const stale = { runId: "dead-proc", acquiredAt: new Date(now.getTime() - 90 * 60_000).toISOString() };
      fs.writeFileSync(lockPath, JSON.stringify(stale), "utf8");
      const val = await withPlanLotLinkLock(async () => "ok", { lockPath, now, runId: "recovered", staleMinutes: 60 });
      expect(val).toBe("ok");
      expect(fs.existsSync(lockPath)).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("uses cursor pagination (>ID, order ASC, start: -1) in listDealsCursor", async () => {
    const deals: MockDealRecord[] = Array.from({ length: 65 }, (_, i) => ({
      ID: String(i + 1),
      ORIGINATOR_ID: "scrape2lead-gz-plans"
    }));
    const store = new MockBitrixStore(deals);
    const rows = await listDealsCursor(store, { ORIGINATOR_ID: "scrape2lead-gz-plans" }, ["ID"]);
    expect(rows).toHaveLength(65);
    expect(store.listCalls.length).toBe(2);
    expect(store.listCalls[0]).toMatchObject({ filter: { ORIGINATOR_ID: "scrape2lead-gz-plans", ">ID": 0 }, order: { ID: "ASC" }, start: -1 });
    expect(store.listCalls[1]).toMatchObject({ filter: { ORIGINATOR_ID: "scrape2lead-gz-plans", ">ID": 50 }, order: { ID: "ASC" }, start: -1 });
  });

  it("batches OWS Lots via aliases and handles chunk failures gracefully without leaking token", async () => {
    const warnings: string[] = [];
    const secretToken = "super-secret-ows-token-xyz";
    const mockFetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      data: {
        l0: [{ lotNumber: "44097736-ОЛ-ОИ2", pointList: [1, 2], RefLotsStatus: { nameRu: "Закупка состоялась" } }]
      },
      errors: [{ message: "partial hiccup" }]
    }), { status: 200 }));

    const rows = await fetchOwsLotsBatch(["44097736-ОЛ-ОИ2"], {
      token: secretToken,
      fetchFn: mockFetch as unknown as typeof fetch,
      onWarn: (msg) => warnings.push(msg)
    });

    expect(rows).toEqual([
      { lotNumber: "44097736-ОЛ-ОИ2", pointList: [1, 2], status: "Закупка состоялась" }
    ]);
    expect(warnings.some((w) => w.includes("partial"))).toBe(true);
    expect(warnings.join("\n")).not.toContain(secretToken);
  });

  it("does not skip closeDay > todayAlmaty in syncOpenLotDeals when linkPlans is true", async () => {
    const client = {
      listAllBatched: vi.fn().mockResolvedValue([
        {
          ID: "999",
          ORIGIN_ID: "gz-lot:89541760-ЗЦП1",
          COMPANY_ID: "50",
          STAGE_SEMANTIC_ID: "P",
          CLOSED: "N",
          DATE_CREATE: "2026-12-19T10:00:00+05:00",
          BEGINDATE: "2026-12-19",
          CLOSEDATE: "2026-12-30",
          COMMENTS: "GZ лот: 89541760-ЗЦП1",
          UF_CRM_6627AEBD85B4D: "Опубликован"
        }
      ])
    };
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify([]), { status: 200 })) as unknown as typeof fetch;
    try {
      const statsDefault = await syncOpenLotDeals(client, {
        todayAlmaty: "2026-12-20",
        knownLotNumbers: new Set(["89541760-ЗЦП1"])
      });
      expect(statsDefault.checked).toBe(0);

      const statsWithLink = await syncOpenLotDeals(client, {
        todayAlmaty: "2026-12-20",
        knownLotNumbers: new Set(["89541760-ЗЦП1"]),
        linkPlans: true
      });
      expect(statsWithLink.checked).toBe(1);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
