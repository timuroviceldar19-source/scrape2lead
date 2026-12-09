import crypto from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { GZ_PORTAL_PINNED_SPKI } from "./gzPortalTls.js";

export type ProxyProtocol = "http" | "https" | "socks5";

export interface ProxyEndpoint {
  readonly url: string;
  readonly protocol: ProxyProtocol;
  readonly host: string;
  readonly port: number;
  readonly username?: string;
  readonly password?: string;
}

export interface ProxyFeed {
  readonly name: string;
  readonly url: string;
  readonly parse: (body: string) => readonly ProxyEndpoint[];
}

export interface ProxyProbeResult {
  readonly proxy: ProxyEndpoint;
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly statusLine?: string;
  readonly reason?: string;
}

const VALID_PROTOCOLS = new Set<string>(["http:", "https:", "socks5:"]);

export function parseProxyUrl(raw: string): ProxyEndpoint | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!VALID_PROTOCOLS.has(parsed.protocol)) return null;
  if (!parsed.hostname) return null;
  const port = parsed.port
    ? Number.parseInt(parsed.port, 10)
    : parsed.protocol === "https:" ? 443 : parsed.protocol === "socks5:" ? 1080 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const protocol = parsed.protocol.slice(0, -1) as ProxyProtocol;
  const username = parsed.username ? decodeURIComponent(parsed.username) : undefined;
  const password = parsed.password ? decodeURIComponent(parsed.password) : undefined;
  const auth = username !== undefined
    ? `${encodeURIComponent(username)}${password !== undefined ? `:${encodeURIComponent(password)}` : ""}@`
    : "";
  return {
    url: `${protocol}://${auth}${parsed.hostname}:${port}`,
    protocol,
    host: parsed.hostname,
    port,
    username,
    password
  };
}

export function parseConfiguredProxyUrls(raw: string | undefined): ProxyEndpoint[] {
  if (!raw?.trim()) return [];
  const seen = new Set<string>();
  const result: ProxyEndpoint[] = [];
  for (const token of raw.split(/[\s,;]+/)) {
    const parsed = parseProxyUrl(token);
    if (!parsed || seen.has(parsed.url)) continue;
    seen.add(parsed.url);
    result.push(parsed);
  }
  return result;
}

function parsePlainProtocolLines(body: string): ProxyEndpoint[] {
  const result: ProxyEndpoint[] = [];
  for (const line of body.split(/\r?\n/)) {
    const match = line.trim().match(/^(https?|socks5):\/\/(\d+\.\d+\.\d+\.\d+:\d+)$/i);
    if (!match) continue;
    const endpoint = parseProxyUrl(`${match[1].toLowerCase()}://${match[2]}`);
    if (endpoint) result.push(endpoint);
  }
  return result;
}

function parseGeonodeJson(body: string): ProxyEndpoint[] {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return [];
  }
  const rows = (payload as { data?: unknown })?.data;
  if (!Array.isArray(rows)) return [];
  const result: ProxyEndpoint[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const item = row as { ip?: unknown; port?: unknown; protocols?: unknown };
    const ip = typeof item.ip === "string" ? item.ip.trim() : "";
    const port = typeof item.port === "string" || typeof item.port === "number" ? String(item.port).trim() : "";
    const protoRaw = Array.isArray(item.protocols) && typeof item.protocols[0] === "string"
      ? item.protocols[0].toLowerCase()
      : "http";
    if (!ip || !port) continue;
    const endpoint = parseProxyUrl(`${protoRaw}://${ip}:${port}`);
    if (endpoint) result.push(endpoint);
  }
  return result;
}

function parseVakhovKzJson(body: string): ProxyEndpoint[] {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return [];
  }
  if (!Array.isArray(payload)) return [];
  const result: ProxyEndpoint[] = [];
  for (const row of payload) {
    if (!row || typeof row !== "object") continue;
    const item = row as { ip?: unknown; port?: unknown; country_code?: unknown; socks5?: unknown; ssl?: unknown; http?: unknown };
    if (String(item.country_code ?? "").toUpperCase() !== "KZ") continue;
    const ip = typeof item.ip === "string" ? item.ip.trim() : "";
    const port = typeof item.port === "string" || typeof item.port === "number" ? String(item.port).trim() : "";
    if (!ip || !port) continue;
    const protos: ProxyProtocol[] = [];
    if (String(item.socks5 ?? "0") === "1") protos.push("socks5");
    if (String(item.ssl ?? "0") === "1" || String(item.http ?? "0") === "1") protos.push("http");
    for (const proto of protos) {
      const endpoint = parseProxyUrl(`${proto}://${ip}:${port}`);
      if (endpoint) result.push(endpoint);
    }
  }
  return result;
}

function parseHideIpKzSocks5(body: string): ProxyEndpoint[] {
  const result: ProxyEndpoint[] = [];
  for (const line of body.split(/\r?\n/)) {
    const parts = line.trim().split(":");
    if (parts.length < 3) continue;
    if (!/kazakhstan|^kz$/i.test(parts[2].trim())) continue;
    const endpoint = parseProxyUrl(`socks5://${parts[0]}:${parts[1]}`);
    if (endpoint) result.push(endpoint);
  }
  return result;
}

export const DEFAULT_KZ_PROXY_FEEDS: readonly ProxyFeed[] = [
  {
    name: "geonode-kz",
    url: "https://proxylist.geonode.com/api/proxy-list?country=KZ&limit=100&page=1&sort_by=lastChecked&sort_type=desc",
    parse: parseGeonodeJson
  },
  {
    name: "proxifly-kz",
    url: "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/countries/KZ/data.txt",
    parse: parsePlainProtocolLines
  },
  {
    name: "proxyscrape-kz",
    url: "https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&country=kz&proxy_format=protocolipport&format=text&timeout=10000",
    parse: parsePlainProtocolLines
  },
  {
    name: "vakhov-kz",
    url: "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/proxylist.json",
    parse: parseVakhovKzJson
  },
  {
    name: "hideip-kz",
    url: "https://raw.githubusercontent.com/zloi-user/hideip.me/master/socks5.txt",
    parse: parseHideIpKzSocks5
  }
];

export interface FetchFeedsOptions {
  feeds?: readonly ProxyFeed[];
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

export async function fetchFreeKzProxies(options: FetchFeedsOptions = {}): Promise<ProxyEndpoint[]> {
  const feeds = options.feeds ?? DEFAULT_KZ_PROXY_FEEDS;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const seen = new Set<string>();
  const endpoints: ProxyEndpoint[] = [];

  await Promise.all(feeds.map(async (feed) => {
    try {
      const response = await fetchImpl(feed.url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) return;
      const body = await response.text();
      for (const item of feed.parse(body)) {
        if (seen.has(item.url)) continue;
        seen.add(item.url);
        endpoints.push(item);
      }
    } catch {
      // One unavailable feed must not prevent using the other public lists.
    }
  }));

  return endpoints;
}

export function dialThroughProxy(
  proxy: ProxyEndpoint,
  targetHost: string,
  targetPort: number,
  timeoutMs = 8_000
): Promise<net.Socket> {
  return proxy.protocol === "socks5"
    ? dialViaSocks5(proxy, targetHost, targetPort, timeoutMs)
    : dialViaHttpConnect(proxy, targetHost, targetPort, timeoutMs);
}

function proxyNetworkError(message: string, code: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

function dialViaHttpConnect(
  proxy: ProxyEndpoint,
  targetHost: string,
  targetPort: number,
  timeoutMs: number
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    let settled = false;
    let buffer = Buffer.alloc(0);

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error);
    };

    const timer = setTimeout(() => fail(proxyNetworkError(`proxy CONNECT timeout (${timeoutMs}ms)`, "ETIMEDOUT")), timeoutMs);
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };
    const onError = (error: Error): void => { cleanup(); fail(error); };
    const onClose = (): void => { cleanup(); fail(proxyNetworkError("proxy closed before CONNECT completed", "ECONNRESET")); };

    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (buffer.length > 16_384) { cleanup(); fail(proxyNetworkError("proxy CONNECT header too large", "ECONNRESET")); }
        return;
      }
      const header = buffer.subarray(0, headerEnd).toString("latin1");
      const statusLine = header.split("\r\n")[0] ?? "";
      if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) {
        cleanup();
        fail(proxyNetworkError(`proxy CONNECT rejected: ${statusLine || "empty response"}`, "ECONNRESET"));
        return;
      }
      const leftover = buffer.subarray(headerEnd + 4);
      cleanup();
      settled = true;
      if (leftover.length > 0) socket.unshift(leftover);
      resolve(socket);
    };

    socket.on("error", onError);
    socket.on("close", onClose);
    socket.on("data", onData);
    socket.on("connect", () => {
      const headers = [`CONNECT ${targetHost}:${targetPort} HTTP/1.1`, `Host: ${targetHost}:${targetPort}`];
      if (proxy.username !== undefined) {
        const creds = Buffer.from(`${proxy.username}:${proxy.password ?? ""}`).toString("base64");
        headers.push(`Proxy-Authorization: Basic ${creds}`);
      }
      socket.write(`${headers.join("\r\n")}\r\n\r\n`);
    });
  });
}

function dialViaSocks5(
  proxy: ProxyEndpoint,
  targetHost: string,
  targetPort: number,
  timeoutMs: number
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    let settled = false;
    let stage: "greeting" | "auth" | "connect" = "greeting";
    let buffer = Buffer.alloc(0);

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error);
    };

    const timer = setTimeout(() => fail(proxyNetworkError(`SOCKS5 timeout (${timeoutMs}ms)`, "ETIMEDOUT")), timeoutMs);
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };
    const onError = (error: Error): void => { cleanup(); fail(error); };
    const onClose = (): void => { cleanup(); fail(proxyNetworkError("SOCKS5 proxy closed before connect", "ECONNRESET")); };

    const sendConnect = (): void => {
      stage = "connect";
      const domain = Buffer.from(targetHost, "utf8");
      if (domain.length > 255) {
        cleanup();
        fail(new Error("SOCKS5 target hostname exceeds 255 bytes"));
        return;
      }
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(targetPort, 0);
      socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, domain.length]), domain, portBuf]));
    };

    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length > 0) {
        if (stage === "greeting") {
          if (buffer.length < 2) return;
          const ver = buffer[0];
          const method = buffer[1];
          buffer = buffer.subarray(2);
          if (ver !== 0x05) { cleanup(); fail(new Error(`invalid SOCKS5 version ${ver}`)); return; }
          if (method === 0x00) { sendConnect(); continue; }
          if (method === 0x02 && proxy.username !== undefined) {
            stage = "auth";
            const u = Buffer.from(proxy.username, "utf8");
            const p = Buffer.from(proxy.password ?? "", "utf8");
            socket.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
            continue;
          }
          cleanup();
          fail(new Error(`SOCKS5 unsupported auth method ${method}`));
          return;
        }
        if (stage === "auth") {
          if (buffer.length < 2) return;
          const status = buffer[1];
          buffer = buffer.subarray(2);
          if (status !== 0x00) { cleanup(); fail(new Error(`SOCKS5 auth failed (${status})`)); return; }
          sendConnect();
          continue;
        }
        if (stage === "connect") {
          if (buffer.length < 4) return;
          const ver = buffer[0];
          const rep = buffer[1];
          const atyp = buffer[3];
          let headerLen = 0;
          if (atyp === 0x01) headerLen = 4 + 4 + 2;
          else if (atyp === 0x04) headerLen = 4 + 16 + 2;
          else if (atyp === 0x03) {
            if (buffer.length < 5) return;
            headerLen = 4 + 1 + buffer[4] + 2;
          } else {
            cleanup();
            fail(new Error(`SOCKS5 unknown ATYP ${atyp}`));
            return;
          }
          if (buffer.length < headerLen) return;
          const leftover = buffer.subarray(headerLen);
          buffer = Buffer.alloc(0);
          if (ver !== 0x05 || rep !== 0x00) {
            cleanup();
            fail(new Error(`SOCKS5 connect failed (rep=${rep})`));
            return;
          }
          cleanup();
          settled = true;
          if (leftover.length > 0) socket.unshift(leftover);
          resolve(socket);
          return;
        }
      }
    };

    socket.on("error", onError);
    socket.on("close", onClose);
    socket.on("data", onData);
    socket.on("connect", () => {
      const methods = proxy.username !== undefined ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00];
      socket.write(Buffer.from(methods));
    });
  });
}

export function isTrustedPortalTlsSocket(
  tlsSocket: tls.TLSSocket,
  pins: readonly string[] = GZ_PORTAL_PINNED_SPKI
): boolean {
  if (tlsSocket.authorized) return true;
  if (pins.length === 0) return false;
  const cert = tlsSocket.getPeerCertificate(true);
  if (!cert || !cert.raw) return false;
  try {
    const x509 = new crypto.X509Certificate(cert.raw);
    const spkiDer = x509.publicKey.export({ type: "spki", format: "der" });
    const hash = crypto.createHash("sha256").update(spkiDer).digest("base64");
    return pins.includes(hash);
  } catch {
    return false;
  }
}

export interface ProbeProxyOptions {
  targetHost?: string;
  targetPort?: number;
  timeoutMs?: number;
  pinnedSpki?: readonly string[];
  dial?: typeof dialThroughProxy;
}

export async function probeProxyEndpoint(
  proxy: ProxyEndpoint,
  options: ProbeProxyOptions = {}
): Promise<ProxyProbeResult> {
  const targetHost = options.targetHost ?? "procurement.gov.kz";
  const targetPort = options.targetPort ?? 443;
  const timeoutMs = options.timeoutMs ?? 9_000;
  const pinnedSpki = options.pinnedSpki ?? GZ_PORTAL_PINNED_SPKI;
  const dial = options.dial ?? dialThroughProxy;
  const started = Date.now();

  let rawSocket: net.Socket | null = null;
  try {
    rawSocket = await dial(proxy, targetHost, targetPort, timeoutMs);
  } catch (error) {
    return {
      proxy,
      ok: false,
      latencyMs: Date.now() - started,
      reason: error instanceof Error ? error.message : String(error)
    };
  }

  return new Promise((resolve) => {
    const remaining = Math.max(1_000, timeoutMs - (Date.now() - started));
    let settled = false;
    let buf = "";

    const tlsSocket = tls.connect({
      socket: rawSocket!,
      servername: targetHost,
      rejectUnauthorized: false
    });

    const finish = (ok: boolean, detail: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      tlsSocket.destroy();
      rawSocket?.destroy();
      resolve({
        proxy,
        ok,
        latencyMs: Date.now() - started,
        ...(ok ? { statusLine: detail } : { reason: detail })
      });
    };

    const timer = setTimeout(() => finish(false, "TLS/HTTP probe timeout"), remaining);
    tlsSocket.on("error", (error) => finish(false, `TLS error: ${error.message}`));
    tlsSocket.on("close", () => finish(false, "TLS socket closed without HTTP response"));
    tlsSocket.on("secureConnect", () => {
      if (!isTrustedPortalTlsSocket(tlsSocket, pinnedSpki)) {
        finish(false, `untrusted certificate: ${String(tlsSocket.authorizationError ?? "SPKI mismatch")}`);
        return;
      }
      tlsSocket.write(`HEAD / HTTP/1.1\r\nHost: ${targetHost}\r\nUser-Agent: Mozilla/5.0\r\nConnection: close\r\n\r\n`);
    });
    tlsSocket.on("data", (chunk) => {
      buf += chunk.toString("latin1");
      const nl = buf.indexOf("\r\n");
      if (nl === -1) return;
      const statusLine = buf.slice(0, nl).trim();
      if (/^HTTP\/1\.[01]\s+[234]\d\d\b/i.test(statusLine) && !/\b429\b/.test(statusLine)) {
        finish(true, statusLine);
      } else {
        finish(false, `unexpected status: ${statusLine}`);
      }
    });
  });
}

export interface DiscoverProxiesOptions extends ProbeProxyOptions {
  candidates: readonly ProxyEndpoint[];
  concurrency?: number;
  maxWorking?: number;
  probe?: (proxy: ProxyEndpoint) => Promise<ProxyProbeResult>;
}

const REGIONAL_FALLBACK_COUNTRIES = ["KG", "UZ", "RU", "BY", "AM", "GE"] as const;

export const DEFAULT_REGIONAL_PROXY_FEEDS: readonly ProxyFeed[] = REGIONAL_FALLBACK_COUNTRIES.map((country) => ({
  name: `proxifly-${country.toLowerCase()}`,
  url: `https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/countries/${country}/data.txt`,
  parse: parsePlainProtocolLines
}));

export const DEFAULT_GLOBAL_PROXY_FEEDS: readonly ProxyFeed[] = [
  {
    name: "proxifly-global-socks5",
    url: "https://cdn.jsdelivr.net/gh/proxifly/free-proxy-list@main/proxies/protocols/socks5/data.txt",
    parse: parsePlainProtocolLines
  }
];

function takeTopCandidates<T>(items: readonly T[], limit: number, offset = 0): T[] {
  if (items.length <= limit) return [...items];
  const start = offset % items.length;
  const first = items.slice(start, start + limit);
  if (first.length === limit) return first;
  return [...first, ...items.slice(0, limit - first.length)];
}

let refreshWindowIndex = 0;

export async function discoverFreeFallbackProxies(options: {
  minKzTarget?: number;
  maxWorking?: number;
  regionalSampleLimit?: number;
  globalSampleLimit?: number;
  fetch?: typeof globalThis.fetch;
  probe?: (proxy: ProxyEndpoint) => Promise<ProxyProbeResult>;
} = {}): Promise<{ working: ProxyProbeResult[]; kzCount: number; regionalCount: number; globalCount: number; tested: number }> {
  const minKzTarget = options.minKzTarget ?? 4;
  const maxWorking = options.maxWorking ?? 8;
  const regionalSampleLimit = options.regionalSampleLimit ?? 120;
  const globalSampleLimit = options.globalSampleLimit ?? 250;
  const windowIdx = refreshWindowIndex++;

  const kzCandidates = await fetchFreeKzProxies({ feeds: DEFAULT_KZ_PROXY_FEEDS, fetch: options.fetch });
  const kzWorking = await discoverWorkingProxies({
    candidates: kzCandidates,
    concurrency: 25,
    maxWorking,
    timeoutMs: 6_000,
    probe: options.probe
  });
  let tested = kzCandidates.length;

  if (kzWorking.length >= minKzTarget) {
    return { working: kzWorking, kzCount: kzWorking.length, regionalCount: 0, globalCount: 0, tested };
  }

  const seen = new Set(kzCandidates.map((p) => p.url));
  const regionalAll = await fetchFreeKzProxies({ feeds: DEFAULT_REGIONAL_PROXY_FEEDS, fetch: options.fetch });
  const regionalSample = takeTopCandidates(
    regionalAll.filter((p) => !seen.has(p.url)),
    regionalSampleLimit,
    windowIdx * regionalSampleLimit
  );
  for (const p of regionalSample) seen.add(p.url);
  const regionalWorking = await discoverWorkingProxies({
    candidates: regionalSample,
    concurrency: 35,
    maxWorking: Math.max(1, maxWorking - kzWorking.length),
    timeoutMs: 5_500,
    probe: options.probe
  });
  tested += regionalSample.length;

  const combinedSoFar = [...kzWorking, ...regionalWorking];
  let globalWorking: ProxyProbeResult[] = [];
  if (combinedSoFar.length < minKzTarget) {
    const globalAll = await fetchFreeKzProxies({ feeds: DEFAULT_GLOBAL_PROXY_FEEDS, fetch: options.fetch });
    const globalSample = takeTopCandidates(
      globalAll.filter((p) => !seen.has(p.url)),
      globalSampleLimit,
      windowIdx * globalSampleLimit
    );
    globalWorking = await discoverWorkingProxies({
      candidates: globalSample,
      concurrency: 40,
      maxWorking: Math.max(1, maxWorking - combinedSoFar.length),
      timeoutMs: 5_000,
      probe: options.probe
    });
    tested += globalSample.length;
  }

  return {
    working: [...combinedSoFar, ...globalWorking].sort((a, b) => a.latencyMs - b.latencyMs),
    kzCount: kzWorking.length,
    regionalCount: regionalWorking.length,
    globalCount: globalWorking.length,
    tested
  };
}

export async function discoverWorkingProxies(options: DiscoverProxiesOptions): Promise<ProxyProbeResult[]> {
  const concurrency = Math.max(1, options.concurrency ?? 20);
  const maxWorking = options.maxWorking ?? 8;
  const probe = options.probe ?? ((proxy) => probeProxyEndpoint(proxy, options));
  const queue = [...options.candidates];
  const working: ProxyProbeResult[] = [];

  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length > 0 && working.length < maxWorking) {
      const next = queue.shift();
      if (!next) break;
      const result = await probe(next);
      if (result.ok) working.push(result);
    }
  });

  await Promise.all(workers);
  return working.sort((a, b) => a.latencyMs - b.latencyMs);
}
