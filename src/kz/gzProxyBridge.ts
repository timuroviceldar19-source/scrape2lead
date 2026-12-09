import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import {
  dialThroughProxy,
  discoverFreeFallbackProxies,
  type ProxyEndpoint
} from "./gzProxyPool.js";

/**
 * Only public government procurement portal hosts are ever routed through
 * upstream proxies. Bitrix24 webhooks, OWS API (carrying GOSZAKUP_TOKEN),
 * zakup.gov.kz, and AI APIs stay strictly direct so secrets never touch a proxy.
 */
const PROXIED_PORTAL_HOSTS = new Set<string>([
  "procurement.gov.kz",
  "www.procurement.gov.kz",
  "goszakup.gov.kz",
  "www.goszakup.gov.kz",
  "old.goszakup.gov.kz"
]);

export function isGzProxiedHost(hostname: string): boolean {
  return PROXIED_PORTAL_HOSTS.has(hostname.trim().toLowerCase().replace(/\.$/, ""));
}

interface ProxyHealth {
  readonly endpoint: ProxyEndpoint;
  readonly priority: number;
  readonly failures: number;
  readonly cooldownUntil: number;
}

export interface SelectorOptions {
  configured?: readonly ProxyEndpoint[];
  free?: readonly ProxyEndpoint[];
  now?: () => number;
  baseCooldownMs?: number;
  maxCooldownMs?: number;
}

export class RotatingProxySelector {
  private entries: readonly ProxyHealth[];
  private readonly cursorByPriority = new Map<number, number>();
  private readonly now: () => number;
  private readonly baseCooldownMs: number;
  private readonly maxCooldownMs: number;

  constructor(options: SelectorOptions = {}) {
    this.now = options.now ?? Date.now;
    this.baseCooldownMs = options.baseCooldownMs ?? 60_000;
    this.maxCooldownMs = options.maxCooldownMs ?? 300_000;
    this.entries = mergeEntries([], options.configured ?? [], options.free ?? []);
  }

  replaceFree(free: readonly ProxyEndpoint[]): void {
    const configured = this.entries.filter((e) => e.priority === 0).map((e) => e.endpoint);
    this.entries = mergeEntries(this.entries, configured, free);
    this.cursorByPriority.set(1, 0);
  }

  activeCount(): number {
    const t = this.now();
    return this.entries.filter((e) => e.cooldownUntil <= t).length;
  }

  totalCount(): number {
    return this.entries.length;
  }

  pick(exclude: ReadonlySet<string> = new Set()): ProxyEndpoint | null {
    const t = this.now();
    const eligible = this.entries.filter((e) => !exclude.has(e.endpoint.url) && e.cooldownUntil <= t);
    if (eligible.length === 0) return null;

    const minPriority = Math.min(...eligible.map((e) => e.priority));
    const tier = eligible.filter((e) => e.priority === minPriority);
    const cursor = this.cursorByPriority.get(minPriority) ?? 0;
    const selected = tier[cursor % tier.length];
    this.cursorByPriority.set(minPriority, (cursor + 1) % 1_000_000);
    return selected.endpoint;
  }

  markSuccess(url: string): void {
    this.entries = this.entries.map((entry) =>
      entry.endpoint.url === url
        ? { ...entry, failures: 0, cooldownUntil: 0 }
        : entry
    );
  }

  markFailure(url: string): void {
    const t = this.now();
    this.entries = this.entries.map((entry) => {
      if (entry.endpoint.url !== url) return entry;
      const failures = entry.failures + 1;
      const cooldown = Math.min(this.maxCooldownMs, this.baseCooldownMs * Math.pow(2, failures - 1));
      return { ...entry, failures, cooldownUntil: t + cooldown };
    });
  }
}

function mergeEntries(
  previous: readonly ProxyHealth[],
  configured: readonly ProxyEndpoint[],
  free: readonly ProxyEndpoint[]
): ProxyHealth[] {
  const prevByUrl = new Map(previous.map((item) => [item.endpoint.url, item]));
  const seen = new Set<string>();
  const merged: ProxyHealth[] = [];
  const add = (list: readonly ProxyEndpoint[], priority: number): void => {
    for (const endpoint of list) {
      if (seen.has(endpoint.url)) continue;
      seen.add(endpoint.url);
      const old = prevByUrl.get(endpoint.url);
      merged.push({
        endpoint,
        priority,
        failures: old?.failures ?? 0,
        cooldownUntil: old?.cooldownUntil ?? 0
      });
    }
  };
  add(configured, 0);
  add(free, 1);
  return merged;
}

export interface GzProxyBridgeOptions {
  configuredProxies?: readonly ProxyEndpoint[];
  initialFreeProxies?: readonly ProxyEndpoint[];
  allowFreeRefresh?: boolean;
  refreshFreeProxies?: () => Promise<ProxyEndpoint[]>;
  dialProxy?: typeof dialThroughProxy;
  dialDirect?: (host: string, port: number) => net.Socket;
  dialTimeoutMs?: number;
  maxDialAttempts?: number;
  refreshIntervalMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

export interface GzProxyBridgeStats {
  proxiedConnections: number;
  directConnections: number;
  rotations: number;
  refreshes: number;
  activeProxies: number;
  totalProxies: number;
}

export interface GzProxyBridgeHandle {
  readonly url: string;
  readonly port: number;
  getStats: () => GzProxyBridgeStats;
  close: () => Promise<void>;
}

export async function startGzProxyBridge(options: GzProxyBridgeOptions = {}): Promise<GzProxyBridgeHandle> {
  const now = options.now ?? Date.now;
  const selector = new RotatingProxySelector({
    configured: options.configuredProxies ?? [],
    free: options.initialFreeProxies ?? [],
    now
  });
  const dialProxy = options.dialProxy ?? dialThroughProxy;
  const dialDirect = options.dialDirect ?? ((host: string, port: number) => net.connect({ host, port }));
  const dialTimeoutMs = options.dialTimeoutMs ?? 8_000;
  const maxDialAttempts = Math.max(1, options.maxDialAttempts ?? 3);
  const refreshIntervalMs = options.refreshIntervalMs ?? 120_000;
  const allowFreeRefresh = options.allowFreeRefresh ?? false;
  const log = options.log ?? (() => {});
  const refreshFn = options.refreshFreeProxies ?? (async () => {
    const result = await discoverFreeFallbackProxies({ maxWorking: 6 });
    return result.working.map((item) => item.proxy);
  });

  const stats = { proxiedConnections: 0, directConnections: 0, rotations: 0, refreshes: 0 };
  let lastRefreshAt = now();
  let refreshing: Promise<void> | null = null;

  const maybeRefresh = async (): Promise<void> => {
    if (!allowFreeRefresh) return;
    if (selector.activeCount() > 0) return;
    if (now() - lastRefreshAt < refreshIntervalMs) return;
    if (refreshing) { await refreshing; return; }
    lastRefreshAt = now();
    refreshing = (async () => {
      try {
        const fresh = await refreshFn();
        stats.refreshes += 1;
        selector.replaceFree(fresh);
        log(`proxy bridge: refreshed free KZ pool (${fresh.length} working)`);
      } catch (error) {
        log(`proxy bridge: refresh failed (${error instanceof Error ? error.message : String(error)})`);
      } finally {
        refreshing = null;
      }
    })();
    await refreshing;
  };

  const dialPortalWithRotation = async (host: string, port: number): Promise<net.Socket> => {
    const tried = new Set<string>();
    let lastError: Error = new Error("no active KZ proxies available");

    for (let attempt = 1; attempt <= maxDialAttempts; attempt++) {
      let proxy = selector.pick(tried);
      if (!proxy) {
        await maybeRefresh();
        proxy = selector.pick(tried);
      }
      if (!proxy) break;

      tried.add(proxy.url);
      if (attempt > 1) stats.rotations += 1;
      try {
        const upstream = await dialProxy(proxy, host, port, dialTimeoutMs);
        selector.markSuccess(proxy.url);
        stats.proxiedConnections += 1;
        return upstream;
      } catch (error) {
        selector.markFailure(proxy.url);
        lastError = error instanceof Error ? error : new Error(String(error));
        log(`proxy bridge: ${proxy.protocol}://${proxy.host}:${proxy.port} failed for ${host}:${port}: ${lastError.message}`);
      }
    }
    throw lastError;
  };

  const server = http.createServer((req, res) => {
    handlePlainHttpProxy(req, res, dialPortalWithRotation, dialDirect, stats).catch((error) => {
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "text/plain" });
        res.end(`Bad Gateway: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  });

  server.on("connect", (req, clientSocket, head) => {
    const { host, port } = parseAuthority(req.url ?? "");
    if (!host || !port) {
      clientSocket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }

    const connectPromise = isGzProxiedHost(host)
      ? dialPortalWithRotation(host, port)
      : connectDirectSocket(dialDirect, host, port, dialTimeoutMs).then((s) => {
        stats.directConnections += 1;
        return s;
      });

    connectPromise.then((upstream) => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
      const tearDown = (): void => { upstream.destroy(); clientSocket.destroy(); };
      upstream.on("error", tearDown);
      clientSocket.on("error", tearDown);
    }).catch((error) => {
      const msg = error instanceof Error ? error.message : String(error);
      clientSocket.end(`HTTP/1.1 502 Bad Gateway\r\n\r\n${msg}`);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    getStats: () => ({
      ...stats,
      activeProxies: selector.activeCount(),
      totalProxies: selector.totalCount()
    }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

function parseAuthority(authority: string): { host: string; port: number } {
  const idx = authority.lastIndexOf(":");
  if (idx <= 0) return { host: "", port: 0 };
  const host = authority.slice(0, idx).replace(/^\[|\]$/g, "");
  const port = Number.parseInt(authority.slice(idx + 1), 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { host: "", port: 0 };
  return { host, port };
}

function connectDirectSocket(
  dialDirect: (host: string, port: number) => net.Socket,
  host: string,
  port: number,
  timeoutMs: number
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = dialDirect(host, port);
    const timer = setTimeout(() => { socket.destroy(); reject(new Error(`direct connect timeout (${timeoutMs}ms)`)); }, timeoutMs);
    socket.once("connect", () => { clearTimeout(timer); resolve(socket); });
    socket.once("error", (error) => { clearTimeout(timer); reject(error); });
  });
}

async function handlePlainHttpProxy(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  dialPortal: (host: string, port: number) => Promise<net.Socket>,
  dialDirect: (host: string, port: number) => net.Socket,
  stats: { directConnections: number }
): Promise<void> {
  if (!req.url || !/^https?:\/\//i.test(req.url)) {
    res.writeHead(400, { "content-type": "text/plain" });
    res.end("Expected absolute proxy URL");
    return;
  }
  const target = new URL(req.url);
  const port = target.port ? Number.parseInt(target.port, 10) : target.protocol === "https:" ? 443 : 80;
  const socket = isGzProxiedHost(target.hostname)
    ? await dialPortal(target.hostname, port)
    : await connectDirectSocket(dialDirect, target.hostname, port, 10_000).then((s) => {
      stats.directConnections += 1;
      return s;
    });

  const headers = { ...req.headers };
  delete headers["proxy-connection"];
  delete headers["proxy-authorization"];
  headers.host = target.host;

  const forward = http.request({
    method: req.method,
    host: target.hostname,
    port,
    path: `${target.pathname}${target.search}`,
    headers,
    createConnection: () => socket
  }, (upstreamRes) => {
    res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
    upstreamRes.pipe(res);
  });

  forward.on("error", (error) => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
    res.end(error.message);
  });
  req.pipe(forward);
}
