import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import { GZ_PORTAL_PINNED_SPKI } from "./gzPortalTls.js";
import { isGzProxiedHost } from "./gzProxyBridge.js";
import { dialThroughProxy, isTrustedPortalTlsSocket, parseProxyUrl } from "./gzProxyPool.js";

export const GZ_PORTAL_PROXY_BYPASS = "<-loopback>;*.bitrix24.kz;ows.goszakup.gov.kz;zakup.gov.kz;api.anthropic.com";

export function getGzPortalProxyUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.GZ_PORTAL_PROXY?.trim();
  if (!raw) return null;
  const parsed = parseProxyUrl(raw);
  return parsed ? parsed.url : null;
}

/**
 * Drop-in fetch wrapper for public procurement portal requests.
 * Uses globalThis.fetch directly whenever GZ_PORTAL_PROXY is unset or the host
 * is outside the public portal allowlist (Bitrix, OWS, zakup, AI never route
 * through GZ_PORTAL_PROXY).
 */
export async function gzPortalFetch(
  input: string | URL,
  init?: RequestInit,
  env: NodeJS.ProcessEnv = process.env
): Promise<Response> {
  const url = typeof input === "string" ? new URL(input) : input;
  const proxyUrl = getGzPortalProxyUrl(env);
  if (!proxyUrl || !isGzProxiedHost(url.hostname)) {
    return globalThis.fetch(input, init);
  }
  const proxy = parseProxyUrl(proxyUrl);
  if (!proxy) return globalThis.fetch(input, init);

  return fetchThroughProxy(url, proxy, init, 0);
}

async function fetchThroughProxy(
  url: URL,
  proxy: ReturnType<typeof parseProxyUrl> & {},
  init: RequestInit | undefined,
  redirectCount: number
): Promise<Response> {
  const signal = init?.signal;
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException("The operation was aborted.", "AbortError");
  }

  const targetPort = url.port ? Number.parseInt(url.port, 10) : url.protocol === "https:" ? 443 : 80;
  const rawSocket = await dialThroughProxy(proxy, url.hostname, targetPort, 25_000);
  const headers = normalizeHeaders(init?.headers, url.host);
  const method = (init?.method ?? "GET").toUpperCase();

  let tlsSocket: tls.TLSSocket | null = null;
  if (url.protocol === "https:") {
    tlsSocket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const sock = tls.connect({
        socket: rawSocket,
        servername: url.hostname,
        rejectUnauthorized: false
      });
      const onError = (err: Error): void => { sock.destroy(); rawSocket.destroy(); reject(err); };
      sock.once("error", onError);
      sock.once("secureConnect", () => {
        sock.off("error", onError);
        if (!isTrustedPortalTlsSocket(sock, GZ_PORTAL_PINNED_SPKI)) {
          const err = new Error(`TLS certificate verification failed: ${String(sock.authorizationError ?? "SPKI mismatch")}`);
          sock.destroy();
          rawSocket.destroy();
          reject(err);
          return;
        }
        resolve(sock);
      });
    });
  }

  const transport = tlsSocket ?? rawSocket;
  const httpModule = url.protocol === "https:" ? https : http;

  const { status, statusText, responseHeaders, body } = await new Promise<{
    status: number;
    statusText: string;
    responseHeaders: Headers;
    body: Buffer;
  }>((resolve, reject) => {
    const req = httpModule.request({
      method,
      host: url.hostname,
      port: targetPort,
      path: `${url.pathname}${url.search}`,
      headers,
      createConnection: () => transport
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        cleanupAbort();
        const outHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) {
            for (const item of v) outHeaders.append(k, item);
          } else if (v !== undefined) {
            outHeaders.set(k, v);
          }
        }
        resolve({
          status: res.statusCode ?? 502,
          statusText: res.statusMessage ?? "",
          responseHeaders: outHeaders,
          body: Buffer.concat(chunks)
        });
      });
      res.on("error", (err) => { cleanupAbort(); reject(err); });
    });

    const onAbort = (): void => {
      const reason = signal?.reason instanceof Error
        ? signal.reason
        : new DOMException("The operation was aborted.", "AbortError");
      req.destroy(reason);
      transport.destroy();
      reject(reason);
    };
    const cleanupAbort = (): void => { signal?.removeEventListener("abort", onAbort); };
    signal?.addEventListener("abort", onAbort, { once: true });

    req.on("error", (err) => { cleanupAbort(); transport.destroy(); reject(err); });
    if (typeof init?.body === "string" || init?.body instanceof Uint8Array) {
      req.write(init.body);
    }
    req.end();
  });

  if (status >= 300 && status < 400 && redirectCount < 5) {
    const location = responseHeaders.get("location");
    if (location) {
      const nextUrl = new URL(location, url);
      if (isGzProxiedHost(nextUrl.hostname)) {
        return fetchThroughProxy(nextUrl, proxy, { ...init, method: status === 303 ? "GET" : method }, redirectCount + 1);
      }
      return globalThis.fetch(nextUrl, { ...init, method: status === 303 ? "GET" : method });
    }
  }

  return new Response(method === "HEAD" ? null : new Uint8Array(body), {
    status,
    statusText,
    headers: responseHeaders
  });
}

function normalizeHeaders(input: HeadersInit | undefined, host: string): Record<string, string> {
  const out: Record<string, string> = { host, connection: "close" };
  if (!input) return out;
  const h = new Headers(input);
  h.forEach((value, key) => { out[key] = value; });
  return out;
}
