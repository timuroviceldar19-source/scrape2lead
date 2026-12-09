import fs from "node:fs";
import path from "node:path";
import {
  discoverFreeFallbackProxies,
  discoverWorkingProxies,
  parseConfiguredProxyUrls,
  type ProxyEndpoint
} from "../src/kz/gzProxyPool.js";
import { startGzProxyBridge } from "../src/kz/gzProxyBridge.js";

function parseArgs(argv: string[]): { readyFile: string | null } {
  let readyFile: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--ready-file") readyFile = argv[++i] ?? null;
  }
  return { readyFile };
}

async function main(): Promise<void> {
  const { readyFile } = parseArgs(process.argv.slice(2));
  const configured = parseConfiguredProxyUrls(process.env.GZ_PROXY_URL);
  const allowFree = process.env.GZ_FREE_PROXY_FALLBACK === "1";

  let workingConfigured: ProxyEndpoint[] = [];
  if (configured.length > 0) {
    const probed = await discoverWorkingProxies({ candidates: configured, concurrency: 5, maxWorking: configured.length });
    workingConfigured = probed.map((item) => item.proxy);
    console.log(`portal proxy bridge: configured proxies working=${workingConfigured.length}/${configured.length}`);
  }

  let workingFree: ProxyEndpoint[] = [];
  if (allowFree && workingConfigured.length === 0) {
    const discovery = await discoverFreeFallbackProxies({ maxWorking: 6 });
    workingFree = discovery.working.map((item) => item.proxy);
    console.log(
      `portal proxy bridge: free proxies working=${workingFree.length}/${discovery.tested} (kz=${discovery.kzCount}, regional=${discovery.regionalCount}, global=${discovery.globalCount})` +
      (discovery.working.length > 0 ? ` (fastest ${discovery.working[0].latencyMs}ms via ${discovery.working[0].proxy.protocol}://${discovery.working[0].proxy.host}:${discovery.working[0].proxy.port})` : "")
    );
  }

  if (workingConfigured.length === 0 && workingFree.length === 0) {
    console.error("portal proxy bridge: no working KZ proxies found");
    process.exit(77);
  }

  const bridge = await startGzProxyBridge({
    configuredProxies: workingConfigured,
    initialFreeProxies: workingFree,
    allowFreeRefresh: allowFree,
    log: (msg) => console.log(msg)
  });

  if (readyFile) {
    fs.mkdirSync(path.dirname(readyFile), { recursive: true });
    fs.writeFileSync(readyFile, `${bridge.url}\n`, "utf8");
  }
  console.log(`portal proxy bridge: listening on ${bridge.url} (configured=${workingConfigured.length}, free=${workingFree.length})`);

  const shutdown = async (): Promise<void> => {
    const s = bridge.getStats();
    console.log(`portal proxy bridge: stopping (proxied=${s.proxiedConnections}, direct=${s.directConnections}, rotations=${s.rotations}, refreshes=${s.refreshes})`);
    await bridge.close();
    process.exit(0);
  };

  process.on("SIGTERM", () => { void shutdown(); });
  process.on("SIGINT", () => { void shutdown(); });
}

main().catch((error) => {
  console.error(`portal proxy bridge: fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
