import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const workflowsDir = path.resolve(".github/workflows");

function readWorkflow(name: string): string {
  return fs.readFileSync(path.join(workflowsDir, name), "utf8");
}

describe("GZ GitHub workflow credentials", () => {
  it("passes the Goszakup token into the reusable automation", () => {
    const reusable = readWorkflow("gz-automation-machine.yml");

    expect(reusable).toMatch(/secrets:\s+[\s\S]*GOSZAKUP_TOKEN:\s+required: false/);
    expect(reusable).toContain("GOSZAKUP_TOKEN: ${{ secrets.GOSZAKUP_TOKEN }}");
  });

  it.each(["gz-daily-main.yml", "gz-daily-pk.yml"])(
    "%s forwards the Goszakup token",
    (workflowName) => {
      expect(readWorkflow(workflowName)).toContain(
        "GOSZAKUP_TOKEN: ${{ secrets.GOSZAKUP_TOKEN }}"
      );
    }
  );
});

describe("GZ deal outcome check", () => {
  it("runs after the PK collection even when the collection failed", () => {
    const pk = readWorkflow("gz-daily-pk.yml");
    const job = pk.slice(pk.indexOf("  deal-outcomes:"));

    expect(job).toContain("needs: [guard, pk-plans]");
    expect(job).toContain("if: always() && needs.guard.outputs.should-run == 'true'");
    // dispatch: only when the Worker (or a person) asks for it; schedule backstop keeps it.
    expect(job).toContain("github.event_name != 'workflow_dispatch' || inputs.deal_outcomes");
    // A failed check must not fail the run: the backstop and the watchdog read run conclusions.
    expect(job).toContain("continue-on-error: true");
    expect(job).toContain("npx tsx scripts/check-gz-deal-outcomes.mts --execute");
    expect(job).toContain("BITRIX24_WEBHOOK_URL: ${{ secrets.BITRIX24_WEBHOOK_URL }}");
    expect(job).toContain("GOSZAKUP_TOKEN: ${{ secrets.GOSZAKUP_TOKEN }}");
  });

  it("leaves time for the zakup outcome check and the item sync in one job", () => {
    const pk = readWorkflow("gz-daily-pk.yml");
    const job = pk.slice(pk.indexOf("  deal-outcomes:"));
    const limit = Number(job.match(/timeout-minutes:\s*(\d+)/)?.[1]);

    // On 01.11.2026 the outcome check took 37 min and the item sync 8 min on GitHub runners;
    // with 40 min the job was cut on 31.10 before any outcome was written.
    expect(limit).toBeGreaterThanOrEqual(60);
  });
});

describe("GZ deal outcome dispatch input", () => {
  it("declares a boolean deal_outcomes input that defaults to true for manual runs", () => {
    const pk = readWorkflow("gz-daily-pk.yml");
    const dispatch = pk.slice(pk.indexOf("  workflow_dispatch:"), pk.indexOf("jobs:"));

    expect(dispatch).toContain("deal_outcomes:");
    expect(dispatch).toContain("type: boolean");
    expect(dispatch).toContain("default: true");
  });
});

describe("GZ parallel PK and main collection", () => {
  it("keys the concurrency group by runs-dir so PK and main do not queue behind each other", () => {
    const reusable = readWorkflow("gz-automation.yml");

    expect(reusable).toContain("group: gz-automation-${{ inputs.runs-dir }}");
    expect(reusable).not.toMatch(/group: gz-automation\s*$/m);
    expect(reusable).toContain("cancel-in-progress: false");
  });

  it("uses a different runs-dir and cache scope for PK and main", () => {
    const pk = readWorkflow("gz-daily-pk.yml");
    const main = readWorkflow("gz-daily-main.yml");

    expect(pk).toContain("runs-dir: runs/pk");
    expect(pk).toContain("cache-scope: pk");
    expect(main).toContain("runs-dir: runs");
    expect(main).toContain("cache-scope: main");
  });

  it("keeps the plan cache separate per scope and falls back to the legacy shared key", () => {
    const reusable = readWorkflow("gz-automation-machine.yml");

    expect(reusable).toContain("key: gz-db-${{ inputs.cache-scope }}-${{ github.run_id }}");
    expect(reusable).toContain("gz-db-${{ inputs.cache-scope }}-\n            gz-db-");
  });
});

describe("GZ GitHub workflow browser setup", () => {
  it("installs the Playwright browser without refreshing external apt repositories", () => {
    const reusable = readWorkflow("gz-automation-machine.yml");

    expect(reusable).toContain("npx playwright install chromium");
    expect(reusable).not.toContain("playwright install --with-deps");
  });
});

describe("GZ portal intermediate certificate", () => {
  const certPath = "certs/rapidssl-tls-rsa-ca-g1.crt";
  const envLine = "NODE_EXTRA_CA_CERTS: ${{ github.workspace }}/" + certPath;

  it("ships the PEM certificate the portal does not send", () => {
    const pem = fs.readFileSync(path.resolve(certPath), "utf8");

    expect(pem).toMatch(/^-----BEGIN CERTIFICATE-----/);
    expect(pem.trim()).toMatch(/-----END CERTIFICATE-----$/);
    expect(pem).not.toMatch(/PRIVATE KEY/);
  });

  it("trusts it for the collection and for the deal outcome check", () => {
    expect(readWorkflow("gz-automation-machine.yml")).toContain(envLine);
    const pk = readWorkflow("gz-daily-pk.yml");
    expect(pk.slice(pk.indexOf("  deal-outcomes:"))).toContain(envLine);
  });
});

describe("GZ run summary", () => {
  it("writes the run summary to the job page even when the run failed", () => {
    const reusable = readWorkflow("gz-automation-machine.yml");
    const step = reusable.slice(reusable.indexOf("      - name: Run summary"));
    const block = step.slice(0, step.indexOf("      - name: Save plan cache"));

    expect(block).toContain("if: always()");
    expect(block).toContain("continue-on-error: true");
    expect(block).toContain("scripts/gz-run-summary.mts '${{ inputs.runs-dir }}'");
    expect(block).toContain('>> "$GITHUB_STEP_SUMMARY"');
  });
});

describe("CI workflow", () => {
  const ci = readWorkflow("ci.yml");

  it("runs on pull requests and on pushes to main", () => {
    expect(ci).toMatch(/on:\s+pull_request:\s+push:\s+branches: \[main\]/);
  });

  it("checks types and runs the whole test suite", () => {
    expect(ci).toContain("npm run lint");
    expect(ci).toContain("npm test");
  });

  it("provides what the KGD tests need: Python with reportlab and Chromium", () => {
    expect(ci).toContain("actions/setup-python@v5");
    expect(ci).toContain("pip install reportlab");
    expect(ci).toContain("npx playwright install chromium");
  });

  it("never gets secrets or write access", () => {
    expect(ci).not.toContain("secrets.");
    expect(ci).toMatch(/permissions:\s+contents: read/);
  });
});

describe("GZ portal outage retry", () => {
  it("runs the automation through the retry wrapper", () => {
    const reusable = readWorkflow("gz-automation-machine.yml");

    expect(reusable).toContain("sh scripts/run-automation-with-retry.sh '${{ inputs.config }}' '${{ inputs.log-path }}'");
    expect(reusable).not.toContain("sh scripts/run-automation.sh");
  });
});


describe("GZ machine handoff chain", () => {
  it("chains three reusable attempts only on explicit handoff and fails closed", () => {
    const chain = readWorkflow("gz-automation.yml");
    expect(chain.match(/uses: .\/.github\/workflows\/gz-automation-machine.yml/g)).toHaveLength(3);
    for (const n of [2, 3]) {
      expect(chain).toContain(`needs: machine-${n - 1}`);
      expect(chain).toContain(`if: needs.machine-${n - 1}.result == 'success' && needs.machine-${n - 1}.outputs.handoff == 'true'`);
    }
    const final = chain.slice(chain.indexOf("  collection-result:"));
    expect(final).toContain("needs: [machine-1, machine-2, machine-3]");
    expect(final).toContain("if: always()");
    for (const n of [1, 2, 3]) expect(final).toContain(`needs.machine-${n}.outputs.collected == 'true'`);
    expect(final).toContain(`test "$COLLECTED" = 'true'`);
  });
  it("exports nested outputs, passes secrets and protects cache and artifacts", () => {
    const machine = readWorkflow("gz-automation-machine.yml");
    expect(machine).toContain("value: ${{ jobs.run.outputs.collected }}");
    expect(machine).toContain("value: ${{ jobs.run.outputs.handoff }}");
    expect(machine).toContain("collected: ${{ steps.collect.outputs.collected }}");
    expect(machine).toContain("handoff: ${{ steps.collect.outputs.handoff }}");
    expect(machine).toContain("GZ_PORTAL_HANDOFF: ${{ inputs.machine < 3 && '1' || '0' }}");
    expect(machine).toContain("if: always() && steps.collect.outputs.handoff != 'true'");
    expect(machine).toContain("format('-machine-{0}', inputs.machine)");
    expect(machine).toContain("${{ inputs.log-path }}.portal-probe-state");
    expect(machine).toContain('if [ "$code" -eq 0 ]; then\n            echo "collected=true"');
    expect(machine).toContain('elif [ "$code" -eq 76 ]; then');
    expect(machine).toContain("BITRIX24_WEBHOOK_URL: ${{ secrets.BITRIX24_WEBHOOK_URL }}");
    expect(machine).not.toContain("concurrency:");
    expect(readWorkflow("gz-automation.yml").match(/BITRIX24_WEBHOOK_URL: \$\{\{ secrets.BITRIX24_WEBHOOK_URL \}\}/g)).toHaveLength(3);
  });
  it.each(["gz-daily-main.yml", "gz-daily-pk.yml"])("%s exposes explicit simulation", name => {
    const daily = readWorkflow(name);
    expect(daily).toContain("options: ['0', '1', '2', '3']");
    expect(daily).toContain("default: '0'");
    expect(daily).toContain("fromJSON(inputs.simulate_portal_block || '0')");
    expect(readWorkflow("gz-automation-machine.yml")).toContain("inputs.machine <= inputs.simulate-portal-block");
  });
  it("enables free KZ proxy fallback on machine 3 and forwards optional GZ_PROXY_URL", () => {
    const machine = readWorkflow("gz-automation-machine.yml");
    expect(machine).toContain("GZ_FREE_PROXY_FALLBACK: ${{ inputs.machine == 3 && '1' || '0' }}");
    expect(machine).toContain("GZ_PROXY_URL: ${{ secrets.GZ_PROXY_URL }}");
    expect(readWorkflow("gz-automation.yml")).toContain("GZ_PROXY_URL: ${{ secrets.GZ_PROXY_URL }}");
    expect(readWorkflow("gz-daily-main.yml")).toContain("GZ_PROXY_URL: ${{ secrets.GZ_PROXY_URL }}");
    expect(readWorkflow("gz-daily-pk.yml")).toContain("GZ_PROXY_URL: ${{ secrets.GZ_PROXY_URL }}");
  });
});
