import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";

import {
  dispatchScheduled,
  SCHEDULED_CRONS,
  type DispatchDependencies,
} from "../../infra/cloudflare-github-dispatch/src/index.js";

const TOKEN = "test-token-do-not-use";
const CRON_MORNING = "40 3 * * *";
const CRON_F3_DAILY = "30 4 * * *";
const CRON_SALES_PULT = "*/15 4-14 * * mon-fri";

// Cloudflare Cron Triggers number weekdays 1 = Sunday ... 7 = Saturday, unlike Unix cron.
const CLOUDFLARE_WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function cloudflareWeekdays(field: string): string[] {
  if (field === "*") return [...CLOUDFLARE_WEEKDAYS];
  const index = (token: string): number => {
    const byName = CLOUDFLARE_WEEKDAYS.indexOf(token.toLowerCase());
    return byName !== -1 ? byName : Number(token) - 1;
  };
  return field.split(",").flatMap((part) => {
    const [from, to = from] = part.split("-");
    return CLOUDFLARE_WEEKDAYS.slice(index(from), index(to) + 1);
  });
}

function at(utcTime: string): number {
  return Date.parse(`2026-07-26T${utcTime}:00Z`);
}

function dependencies(...responses: Response[]) {
  const queue = [...responses];
  const fetch = vi.fn<DispatchDependencies["fetch"]>().mockImplementation(async () => {
    const response = queue.shift();
    if (!response) {
      throw new Error("test fetch response queue exhausted");
    }
    return response;
  });
  const log = vi.fn<DispatchDependencies["log"]>();
  const sleep = vi.fn<NonNullable<DispatchDependencies["sleep"]>>().mockResolvedValue();
  return { fetch, log, sleep };
}

function accepted(count: number): Response[] {
  return Array.from({ length: count }, () => new Response(null, { status: 204 }));
}

interface SentDispatch {
  workflow: string;
  body: { ref: string; inputs?: Record<string, string> };
}

function sent(deps: ReturnType<typeof dependencies>): SentDispatch[] {
  return deps.fetch.mock.calls.map(([url, init]) => ({
    workflow: String(url).split("/workflows/")[1]?.split("/")[0] ?? "",
    body: JSON.parse(String((init as RequestInit).body)),
  }));
}

const DEAL_OUTCOMES: SentDispatch = { workflow: "gz-deal-outcomes.yml", body: { ref: "main" } };
const F3: SentDispatch = { workflow: "f3-daily.yml", body: { ref: "main" } };
const SALES_PULT_MORNING: SentDispatch = {
  workflow: "sales-pult.yml",
  body: { ref: "main", inputs: { mode: "morning" } },
};
const SALES_PULT_EVENING: SentDispatch = {
  workflow: "sales-pult.yml",
  body: { ref: "main", inputs: { mode: "evening" } },
};
const SALES_PULT_SITE: SentDispatch = {
  workflow: "sales-pult.yml",
  body: { ref: "main", inputs: { mode: "site" } },
};

describe("Cloudflare GitHub workflow dispatcher", () => {
  it.each([
    [CRON_MORNING, "03:40", [DEAL_OUTCOMES]],
    [CRON_F3_DAILY, "04:30", [F3]],
    [CRON_SALES_PULT, "04:00", [SALES_PULT_MORNING, SALES_PULT_SITE]],
    [CRON_SALES_PULT, "04:15", [SALES_PULT_SITE]],
    [CRON_SALES_PULT, "04:30", [SALES_PULT_SITE]],
    [CRON_SALES_PULT, "09:00", [SALES_PULT_SITE]],
    [CRON_SALES_PULT, "13:00", [SALES_PULT_EVENING, SALES_PULT_SITE]],
    [CRON_SALES_PULT, "13:45", [SALES_PULT_SITE]],
    [CRON_SALES_PULT, "14:00", [SALES_PULT_SITE]],
    [CRON_SALES_PULT, "14:45", [SALES_PULT_SITE]],
  ])("maps %s at %s UTC to the expected authenticated dispatches", async (cron, utcTime, expected) => {
    const deps = dependencies(...accepted(expected.length));

    await dispatchScheduled(
      { cron, scheduledTime: at(utcTime) },
      { GITHUB_ACTIONS_TOKEN: TOKEN },
      deps,
    );

    expect(sent(deps)).toEqual(expected);
    for (const [url, init] of deps.fetch.mock.calls) {
      expect(String(url)).toMatch(
        /^https:\/\/api\.github\.com\/repos\/timuroviceldar19-source\/scrape2lead\/actions\/workflows\/[\w.-]+\/dispatches$/,
      );
      expect(init).toMatchObject({
        method: "POST",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${TOKEN}`,
          "Content-Type": "application/json",
          "User-Agent": "scrape2lead-cloudflare-dispatch/1.0",
          "X-GitHub-Api-Version": "2026-03-10",
        },
      });
    }
  });

  it("logs the run identifiers returned by a 200 response without logging the token", async () => {
    const deps = dependencies(
      Response.json({
        workflow_run_id: 42,
        run_url: "https://api.github.com/repos/example/actions/runs/42",
        html_url: "https://github.com/example/actions/runs/42",
      }),
    );

    await dispatchScheduled(
      { cron: CRON_MORNING, scheduledTime: at("03:40") },
      { GITHUB_ACTIONS_TOKEN: TOKEN },
      deps,
    );

    expect(deps.log).toHaveBeenCalledWith({
      event: "github_workflow_dispatch",
      cron: CRON_MORNING,
      workflow: "gz-deal-outcomes.yml",
      scheduledTime: "2026-07-26T03:40:00.000Z",
      status: 200,
      workflowRunId: 42,
      runUrl: "https://api.github.com/repos/example/actions/runs/42",
      htmlUrl: "https://github.com/example/actions/runs/42",
    });
    expect(JSON.stringify(deps.log.mock.calls)).not.toContain(TOKEN);
  });

  it("accepts a 2xx response whose body is not JSON", async () => {
    const deps = dependencies(new Response("accepted", { status: 202 }));

    await dispatchScheduled(
      { cron: CRON_F3_DAILY, scheduledTime: at("04:30") },
      { GITHUB_ACTIONS_TOKEN: TOKEN },
      deps,
    );

    expect(deps.log).toHaveBeenCalledWith({
      event: "github_workflow_dispatch",
      cron: CRON_F3_DAILY,
      workflow: "f3-daily.yml",
      scheduledTime: "2026-07-26T04:30:00.000Z",
      status: 202,
    });
  });

  it("rejects a missing secret before contacting GitHub", async () => {
    const deps = dependencies(...accepted(1));

    await expect(
      dispatchScheduled(
        { cron: CRON_MORNING, scheduledTime: at("03:40") },
        { GITHUB_ACTIONS_TOKEN: "" },
        deps,
      ),
    ).rejects.toThrow("GITHUB_ACTIONS_TOKEN is not configured");

    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it.each([400, 401, 403, 404, 422])(
    "does not retry permanent GitHub HTTP %s responses and redacts the token",
    async (status) => {
      const deps = dependencies(new Response(`request rejected for ${TOKEN}`, { status }));

      const error = await dispatchScheduled(
        { cron: CRON_MORNING, scheduledTime: at("03:40") },
        { GITHUB_ACTIONS_TOKEN: TOKEN },
        deps,
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain(`HTTP ${status}`);
      expect((error as Error).message).toContain("gz-deal-outcomes.yml");
      expect((error as Error).message).toContain("[REDACTED]");
      expect((error as Error).message).not.toContain(TOKEN);
      expect(deps.fetch).toHaveBeenCalledTimes(1);
      expect(deps.sleep).not.toHaveBeenCalled();
      expect(JSON.stringify(deps.log.mock.calls)).not.toContain(TOKEN);
    },
  );

  it("retries transient GitHub responses with bounded backoff and then succeeds", async () => {
    const deps = dependencies(
      new Response("temporary failure", { status: 503 }),
      new Response("still unavailable", { status: 502 }),
      new Response(null, { status: 204 }),
    );

    await dispatchScheduled(
      { cron: CRON_MORNING, scheduledTime: at("03:40") },
      { GITHUB_ACTIONS_TOKEN: TOKEN },
      deps,
    );

    expect(deps.fetch).toHaveBeenCalledTimes(3);
    expect(deps.sleep).toHaveBeenNthCalledWith(1, 5_000);
    expect(deps.sleep).toHaveBeenNthCalledWith(2, 20_000);
    expect(deps.log).toHaveBeenLastCalledWith({
      event: "github_workflow_dispatch",
      cron: CRON_MORNING,
      workflow: "gz-deal-outcomes.yml",
      scheduledTime: "2026-07-26T03:40:00.000Z",
      status: 204,
    });
  });

  it("rejects an unknown cron without contacting GitHub", async () => {
    const deps = dependencies(...accepted(1));

    await expect(
      dispatchScheduled(
        { cron: "1 2 3 4 5", scheduledTime: at("03:40") },
        { GITHUB_ACTIONS_TOKEN: TOKEN },
        deps,
      ),
    ).rejects.toThrow("Unknown cron trigger: 1 2 3 4 5");

    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it.each(["03:30", "04:00", "05:30"])(
    "rejects an unexpected time %s UTC emitted for the F3 daily cron",
    async (utcTime) => {
      const deps = dependencies(...accepted(1));

      await expect(
        dispatchScheduled(
          { cron: CRON_F3_DAILY, scheduledTime: at(utcTime) },
          { GITHUB_ACTIONS_TOKEN: TOKEN },
          deps,
        ),
      ).rejects.toThrow("Unexpected scheduled time");

      expect(deps.fetch).not.toHaveBeenCalled();
    },
  );

  it.each(["03:00", "04:07", "15:00", "23:00"])(
    "rejects an unexpected time %s UTC emitted for the sales pult cron",
    async (utcTime) => {
      const deps = dependencies(...accepted(1));

      await expect(
        dispatchScheduled(
          { cron: CRON_SALES_PULT, scheduledTime: at(utcTime) },
          { GITHUB_ACTIONS_TOKEN: TOKEN },
          deps,
        ),
      ).rejects.toThrow("Unexpected scheduled time");

      expect(deps.fetch).not.toHaveBeenCalled();
    },
  );
});

describe("Cloudflare cron wiring", () => {
  const wranglerCrons: string[] = JSON.parse(
    fs.readFileSync("infra/cloudflare-github-dispatch/wrangler.jsonc", "utf8")
      .replace(/^\s*\/\/.*$/gm, ""),
  ).triggers.crons;

  it("keeps wrangler.jsonc and SCHEDULED_CRONS in sync in both directions", () => {
    expect([...wranglerCrons].sort()).toEqual([...SCHEDULED_CRONS].sort());
  });

  it("stays within the Cloudflare Free limit of five cron triggers", () => {
    expect(wranglerCrons.length).toBeLessThanOrEqual(5);
  });

  it("no longer dispatches duplicate GZ collectors or watchdogs", async () => {
    for (const [cron, utcTime] of [
      [CRON_MORNING, "03:40"],
      [CRON_F3_DAILY, "04:30"],
    ] as const) {
      const deps = dependencies(...accepted(2));
      await dispatchScheduled({ cron, scheduledTime: at(utcTime) }, { GITHUB_ACTIONS_TOKEN: TOKEN }, deps);
      const workflows = sent(deps).map((d) => d.workflow);
      expect(workflows).not.toContain("gz-daily-pk.yml");
      expect(workflows).not.toContain("gz-daily-main.yml");
      expect(workflows).not.toContain("gz-watchdog.yml");
    }
  });

  it("runs the sales pult Monday to Friday in Cloudflare weekday numbering (1 = Sunday)", () => {
    const salesPultCron = wranglerCrons.find((cron) => cron.startsWith("*/15 "));
    expect(salesPultCron).toBeDefined();
    expect(cloudflareWeekdays(salesPultCron!.split(" ")[4])).toEqual(["mon", "tue", "wed", "thu", "fri"]);
  });

  it("wires standalone gz-deal-outcomes.yml and f3-daily.yml workflows", () => {
    expect(fs.existsSync(".github/workflows/gz-deal-outcomes.yml")).toBe(true);
    expect(fs.existsSync(".github/workflows/f3-daily.yml")).toBe(true);
    expect(fs.existsSync(".github/workflows/f3-automation.yml")).toBe(true);
  });
});
