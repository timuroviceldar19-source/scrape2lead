import net from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  isGzProxiedHost,
  RotatingProxySelector,
  startGzProxyBridge
} from "../../src/kz/gzProxyBridge.js";
import { dialThroughProxy, parseProxyUrl, type ProxyEndpoint } from "../../src/kz/gzProxyPool.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function startEchoServer(tag: string): Promise<{ port: number }> {
  const server = net.createServer((sock) => {
    sock.once("data", (data) => sock.end(Buffer.concat([Buffer.from(`${tag}:`), data])));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise((resolve) => server.close(() => resolve())));
  return { port: (server.address() as AddressInfo).port };
}

describe("isGzProxiedHost allowlist", () => {
  it("matches only public government procurement portal hosts", () => {
    expect(isGzProxiedHost("procurement.gov.kz")).toBe(true);
    expect(isGzProxiedHost("www.procurement.gov.kz")).toBe(true);
    expect(isGzProxiedHost("old.goszakup.gov.kz")).toBe(true);
    expect(isGzProxiedHost("goszakup.gov.kz")).toBe(true);
  });

  it("never proxies Bitrix24, OWS token API, zakup.gov.kz, or external APIs", () => {
    expect(isGzProxiedHost("ft3.bitrix24.kz")).toBe(false);
    expect(isGzProxiedHost("ows.goszakup.gov.kz")).toBe(false);
    expect(isGzProxiedHost("zakup.gov.kz")).toBe(false);
    expect(isGzProxiedHost("api.anthropic.com")).toBe(false);
    expect(isGzProxiedHost("evil-procurement.gov.kz")).toBe(false);
  });
});

describe("RotatingProxySelector", () => {
  it("prefers configured proxies over free proxies and rotates round-robin", () => {
    let now = 1_000;
    const selector = new RotatingProxySelector({
      configured: [parseProxyUrl("http://10.0.0.1:8080")!],
      free: [parseProxyUrl("socks5://1.1.1.1:1080")!, parseProxyUrl("socks5://2.2.2.2:1080")!],
      now: () => now,
      baseCooldownMs: 60_000
    });

    expect(selector.pick()?.host).toBe("10.0.0.1");
    selector.markFailure("http://10.0.0.1:8080");
    // Falls back to free tier while configured proxy is in cooldown
    expect(selector.pick()?.host).toBe("1.1.1.1");
    expect(selector.pick()?.host).toBe("2.2.2.2");
    // After cooldown expires, configured proxy returns to priority
    now += 61_000;
    expect(selector.pick()?.host).toBe("10.0.0.1");
  });
});

describe("startGzProxyBridge", () => {
  it("rotates past a failing proxy for portal hosts and connects non-portal hosts directly", async () => {
    const portalTarget = await startEchoServer("PROXIED");
    const directTarget = await startEchoServer("DIRECT");

    const deadProxy = parseProxyUrl("socks5://192.0.2.1:1080")!;
    const liveProxy = parseProxyUrl("socks5://192.0.2.2:1080")!;
    const dialedVia: string[] = [];

    const bridge = await startGzProxyBridge({
      initialFreeProxies: [deadProxy, liveProxy],
      dialProxy: async (proxy: ProxyEndpoint) => {
        dialedVia.push(proxy.host);
        if (proxy.host === "192.0.2.1") throw new Error("proxy down");
        return net.connect({ host: "127.0.0.1", port: portalTarget.port });
      },
      dialDirect: () => net.connect({ host: "127.0.0.1", port: directTarget.port })
    });
    closers.push(() => bridge.close());

    const bridgeEndpoint = parseProxyUrl(bridge.url)!;

    // 1. Portal host -> rotates from deadProxy to liveProxy
    const portalSock = await dialThroughProxy(bridgeEndpoint, "procurement.gov.kz", 443, 5_000);
    const portalReply = await new Promise<string>((resolve, reject) => {
      let out = "";
      portalSock.on("data", (c) => { out += c.toString("utf8"); });
      portalSock.on("end", () => resolve(out));
      portalSock.on("error", reject);
      portalSock.write("ok");
    });
    expect(portalReply).toBe("PROXIED:ok");
    expect(dialedVia).toEqual(["192.0.2.1", "192.0.2.2"]);

    // 2. Non-portal host (Bitrix / OWS) -> strictly direct, never touches dialProxy
    const directSock = await dialThroughProxy(bridgeEndpoint, "ows.goszakup.gov.kz", 443, 5_000);
    const directReply = await new Promise<string>((resolve, reject) => {
      let out = "";
      directSock.on("data", (c) => { out += c.toString("utf8"); });
      directSock.on("end", () => resolve(out));
      directSock.on("error", reject);
      directSock.write("secret");
    });
    expect(directReply).toBe("DIRECT:secret");
    expect(dialedVia).toHaveLength(2);

    const stats = bridge.getStats();
    expect(stats.proxiedConnections).toBe(1);
    expect(stats.directConnections).toBe(1);
    expect(stats.rotations).toBe(1);
  });

  it("refreshes the free proxy pool when all initial proxies fail", async () => {
    const portalTarget = await startEchoServer("REFRESHED");
    let now = 100_000;
    const deadProxy = parseProxyUrl("socks5://192.0.2.10:1080")!;
    const freshProxy = parseProxyUrl("socks5://192.0.2.20:1080")!;

    const bridge = await startGzProxyBridge({
      initialFreeProxies: [deadProxy],
      allowFreeRefresh: true,
      refreshIntervalMs: 1_000,
      now: () => now,
      refreshFreeProxies: async () => [freshProxy],
      dialProxy: async (proxy) => {
        if (proxy.host === "192.0.2.10") {
          now += 2_000;
          throw new Error("expired");
        }
        return net.connect({ host: "127.0.0.1", port: portalTarget.port });
      }
    });
    closers.push(() => bridge.close());

    const sock = await dialThroughProxy(parseProxyUrl(bridge.url)!, "procurement.gov.kz", 443, 5_000);
    const reply = await new Promise<string>((resolve, reject) => {
      let out = "";
      sock.on("data", (c) => { out += c.toString("utf8"); });
      sock.on("end", () => resolve(out));
      sock.on("error", reject);
      sock.write("hi");
    });

    expect(reply).toBe("REFRESHED:hi");
    expect(bridge.getStats().refreshes).toBe(1);
  });
});
