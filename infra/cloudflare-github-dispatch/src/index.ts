const GITHUB_OWNER = "timuroviceldar19-source";
const GITHUB_REPOSITORY = "scrape2lead";
const GITHUB_REF = "main";
const GITHUB_API_VERSION = "2026-03-10";
const ERROR_BODY_LIMIT = 1_000;
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
const RETRY_DELAYS_MS = [5_000, 20_000] as const;

// Казахстан живёт в UTC+5 без перехода на летнее время, поэтому смещение постоянное.
//
// Сбор планов и лотов ЭГЗ теперь ведёт Qoder (scripts/gz-qoder-sync.mts), поэтому
// GitHub-сборщики gz-daily-pk.yml, gz-daily-main.yml и gz-watchdog.yml из диспетчера
// убраны — остаются только:
// - 08:40 Алматы (03:40 UTC): gz-deal-outcomes.yml (договоры/статусы/изменения позиций);
// - 09:30 Алматы (04:30 UTC): f3-daily.yml (F3 B2B: Samruk, MITWORK, Tizilim);
// - 09:00–19:00 Алматы каждые 15 мин, пн–пт (04:00–14:00 UTC): sales-pult.yml.
export interface DispatchTarget {
  workflow: string;
  inputs?: Record<string, string>;
}

const DEAL_OUTCOMES_WORKFLOW = "gz-deal-outcomes.yml";
const SALES_PULT_WORKFLOW = "sales-pult.yml";
const F3_WORKFLOW = "f3-daily.yml";

const CRON_MORNING = "40 3 * * *"; // 08:40 Алматы -> gz-deal-outcomes.yml
const CRON_F3_DAILY = "30 4 * * *"; // 09:30 Алматы -> f3-daily.yml
const CRON_SALES_PULT = "*/15 4-14 * * mon-fri"; // 09:00–19:00 Алматы каждые 15 мин, пн–пт (04:00–14:00 UTC); у Cloudflare 1 = воскресенье, поэтому дни словами

export const SCHEDULED_CRONS = [
  CRON_MORNING,
  CRON_F3_DAILY,
  CRON_SALES_PULT,
] as const;

export interface DispatchEnvironment {
  GITHUB_ACTIONS_TOKEN: string;
}

export interface ScheduledControllerLike {
  cron: string;
  scheduledTime: number;
}

export interface DispatchDependencies {
  fetch: typeof fetch;
  log: (entry: Record<string, unknown>) => void;
  sleep?: (milliseconds: number) => Promise<void>;
}

interface GitHubDispatchResponse {
  workflow_run_id?: number;
  run_url?: string;
  html_url?: string;
}

/* v8 ignore next 4 -- exercised by Wrangler's runtime adapter, not Node unit tests */
const DEFAULT_DEPENDENCIES: DispatchDependencies = {
  fetch: globalThis.fetch.bind(globalThis),
  log: (entry) => console.log(JSON.stringify(entry)),
  sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
};

function targetsForSchedule(cron: string, scheduledTime: number): DispatchTarget[] {
  if (cron === CRON_MORNING) {
    return [{ workflow: DEAL_OUTCOMES_WORKFLOW }];
  }
  if (cron === CRON_F3_DAILY) {
    const scheduledHour = new Date(scheduledTime).getUTCHours();
    const scheduledMinute = new Date(scheduledTime).getUTCMinutes();
    if (scheduledHour !== 4 || scheduledMinute !== 30) {
      throw new Error(`Unexpected scheduled time for cron ${cron}: ${scheduledTime}`);
    }
    return [{ workflow: F3_WORKFLOW }];
  }
  if (cron === CRON_SALES_PULT) {
    const scheduledDate = new Date(scheduledTime);
    const scheduledHour = scheduledDate.getUTCHours();
    const scheduledMinute = scheduledDate.getUTCMinutes();
    if (scheduledHour < 4 || scheduledHour > 14 || ![0, 15, 30, 45].includes(scheduledMinute)) {
      throw new Error(`Unexpected scheduled time for cron ${cron}: ${scheduledTime}`);
    }
    if (scheduledHour === 4 && scheduledMinute === 0) {
      return [
        { workflow: SALES_PULT_WORKFLOW, inputs: { mode: "morning" } },
        { workflow: SALES_PULT_WORKFLOW, inputs: { mode: "site" } },
      ];
    }
    if (scheduledHour === 13 && scheduledMinute === 0) {
      return [
        { workflow: SALES_PULT_WORKFLOW, inputs: { mode: "evening" } },
        { workflow: SALES_PULT_WORKFLOW, inputs: { mode: "site" } },
      ];
    }
    return [{ workflow: SALES_PULT_WORKFLOW, inputs: { mode: "site" } }];
  }
  throw new Error(`Unknown cron trigger: ${cron}`);
}

function redact(value: string, secret: string): string {
  return value.replaceAll(secret, "[REDACTED]");
}

async function responseData(response: Response): Promise<GitHubDispatchResponse> {
  if (response.status === 204) {
    return {};
  }

  const body = await response.text();
  if (!body) {
    return {};
  }

  try {
    return JSON.parse(body) as GitHubDispatchResponse;
  } catch {
    return {};
  }
}

async function dispatchOne(
  target: DispatchTarget,
  controller: ScheduledControllerLike,
  token: string,
  dependencies: DispatchDependencies,
): Promise<void> {
  const { workflow, inputs } = target;
  const url =
    `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPOSITORY}` +
    `/actions/workflows/${workflow}/dispatches`;
  const request = {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "scrape2lead-cloudflare-dispatch/1.0",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
    },
    body: JSON.stringify(inputs ? { ref: GITHUB_REF, inputs } : { ref: GITHUB_REF }),
  };

  let response: Response | undefined;
  for (let attempt = 1; attempt <= RETRY_DELAYS_MS.length + 1; attempt += 1) {
    response = await dependencies.fetch(url, request);
    const retryDelay = RETRY_DELAYS_MS[attempt - 1];
    if (response.ok || !RETRYABLE_STATUSES.has(response.status) || retryDelay === undefined) {
      break;
    }

    dependencies.log({
      event: "github_workflow_dispatch_retry",
      cron: controller.cron,
      workflow,
      status: response.status,
      attempt,
      nextDelayMs: retryDelay,
    });
    await (dependencies.sleep ?? DEFAULT_DEPENDENCIES.sleep)?.(retryDelay);
  }

  if (!response) {
    throw new Error("GitHub workflow dispatch did not produce a response");
  }

  if (!response.ok) {
    const body = (await response.text()).slice(0, ERROR_BODY_LIMIT);
    const safeBody = redact(body, token);
    const suffix = safeBody ? `: ${safeBody}` : "";
    throw new Error(
      `GitHub workflow dispatch of ${workflow} failed with HTTP ${response.status}${suffix}`,
    );
  }

  const data = await responseData(response);
  const entry: Record<string, unknown> = {
    event: "github_workflow_dispatch",
    cron: controller.cron,
    workflow,
    scheduledTime: new Date(controller.scheduledTime).toISOString(),
    status: response.status,
  };

  if (data.workflow_run_id !== undefined) {
    entry.workflowRunId = data.workflow_run_id;
  }
  if (data.run_url !== undefined) {
    entry.runUrl = data.run_url;
  }
  if (data.html_url !== undefined) {
    entry.htmlUrl = data.html_url;
  }

  dependencies.log(entry);
}

export async function dispatchScheduled(
  controller: ScheduledControllerLike,
  env: DispatchEnvironment,
  dependencies: DispatchDependencies = DEFAULT_DEPENDENCIES,
): Promise<void> {
  const targets = targetsForSchedule(controller.cron, controller.scheduledTime);
  const token = env.GITHUB_ACTIONS_TOKEN;
  if (!token) {
    throw new Error("GITHUB_ACTIONS_TOKEN is not configured");
  }

  const results = await Promise.allSettled(
    targets.map((target) => dispatchOne(target, controller, token, dependencies)),
  );
  const failures = results.flatMap((result) =>
    result.status === "rejected"
      ? [result.reason instanceof Error ? result.reason.message : String(result.reason)]
      : [],
  );
  if (failures.length > 0) {
    throw new Error(failures.join("; "));
  }
}

/* v8 ignore next 8 -- Wrangler dry-run validates the scheduled runtime adapter */
export default {
  async scheduled(
    controller: ScheduledControllerLike,
    env: DispatchEnvironment,
  ): Promise<void> {
    await dispatchScheduled(controller, env);
  },
};
