import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_KZ_PROXY_FEEDS,
  dialThroughProxy,
  discoverWorkingProxies,
  fetchFreeKzProxies,
  parseConfiguredProxyUrls,
  parseProxyUrl,
  type ProxyEndpoint
} from "../../src/kz/gzProxyPool.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function startEchoServer(): Promise<{ port: number }> {
  const server = net.createServer((sock) => {
    sock.once("data", (data) => sock.end(Buffer.concat([Buffer.from("ECHO:"), data])));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise((resolve) => server.close(() => resolve())));
  return { port: (server.address() as AddressInfo).port };
}

describe("parseProxyUrl and parseConfiguredProxyUrls", () => {
  it("parses valid http, https and socks5 URLs including credentials", () => {
    expect(parseProxyUrl("socks5://31.169.30.214:1080")).toEqual({
      url: "socks5://31.169.30.214:1080",
      protocol: "socks5",
      host: "31.169.30.214",
      port: 1080,
      username: undefined,
      password: undefined
    });
    expect(parseProxyUrl("http://user:pass@10.0.0.1:8080")).toEqual({
      url: "http://user:pass@10.0.0.1:8080",
      protocol: "http",
      host: "10.0.0.1",
      port: 8080,
      username: "user",
      password: "pass"
    });
  });

  it("rejects unsupported protocols or malformed URLs", () => {
    expect(parseProxyUrl("")).toBeNull();
    expect(parseProxyUrl("ftp://1.2.3.4:21")).toBeNull();
    expect(parseProxyUrl("socks4://1.2.3.4:1080")).toBeNull();
    expect(parseProxyUrl("not a url")).toBeNull();
  });

  it("parses and deduplicates multiple configured proxy URLs", () => {
    const parsed = parseConfiguredProxyUrls("http://1.2.3.4:8080, socks5://5.6.7.8:1080\nhttp://1.2.3.4:8080 invalid");
    expect(parsed.map((p) => p.url)).toEqual(["http://1.2.3.4:8080", "socks5://5.6.7.8:1080"]);
  });
});

describe("fetchFreeKzProxies", () => {
  it("merges and deduplicates feeds and ignores failing feeds", async () => {
    const fakeFetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("geonode")) {
        return new Response(JSON.stringify({
          data: [
            { ip: "188.0.153.235", port: "1080", protocols: ["socks5"] },
            { ip: "31.169.30.214", port: 1080, protocols: ["socks5"] }
          ]
        }), { status: 200 });
      }
      if (url.includes("proxifly")) {
        return new Response("socks5://188.0.153.235:1080\nhttp://94.247.128.156:3129\nsocks4://88.204.134.234:1080\n", { status: 200 });
      }
      if (url.includes("vakhov")) {
        return new Response(JSON.stringify([
          { ip: "95.56.242.36", port: "1080", country_code: "KZ", socks5: "1", http: "0", ssl: "0" },
          { ip: "8.8.8.8", port: "1080", country_code: "US", socks5: "1" }
        ]), { status: 200 });
      }
      if (url.includes("hideip.me")) {
        return new Response("46.235.83.76:1080:Kazakhstan\n1.2.3.4:1080:Germany\n", { status: 200 });
      }
      throw new Error("network down");
    };

    const list = await fetchFreeKzProxies({ feeds: DEFAULT_KZ_PROXY_FEEDS, fetch: fakeFetch });
    expect(list.map((p) => p.url)).toEqual([
      "socks5://188.0.153.235:1080",
      "socks5://31.169.30.214:1080",
      "http://94.247.128.156:3129",
      "socks5://95.56.242.36:1080",
      "socks5://46.235.83.76:1080"
    ]);
  });
});

describe("dialThroughProxy", () => {
  it("tunnels through an HTTP CONNECT proxy with Basic Auth", async () => {
    const echo = await startEchoServer();
    let observedAuth = "";
    const proxyServer = http.createServer();
    proxyServer.on("connect", (req, clientSock) => {
      observedAuth = String(req.headers["proxy-authorization"] ?? "");
      const [host, portStr] = (req.url ?? "").split(":");
      const upstream = net.connect({ host, port: Number(portStr) }, () => {
        clientSock.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.pipe(clientSock);
        clientSock.pipe(upstream);
      });
    });
    await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => proxyServer.close(() => resolve())));
    const proxyPort = (proxyServer.address() as AddressInfo).port;

    const proxy = parseProxyUrl(`http://alice:secret@127.0.0.1:${proxyPort}`)!;
    const sock = await dialThroughProxy(proxy, "127.0.0.1", echo.port, 5_000);
    const reply = await new Promise<string>((resolve, reject) => {
      let data = "";
      sock.on("data", (c) => { data += c.toString("utf8"); });
      sock.on("end", () => resolve(data));
      sock.on("error", reject);
      sock.write("ping");
    });

    expect(observedAuth).toBe(`Basic ${Buffer.from("alice:secret").toString("base64")}`);
    expect(reply).toBe("ECHO:ping");
  });

  it("tunnels through a SOCKS5 proxy without auth", async () => {
    const echo = await startEchoServer();
    const socksServer = net.createServer((client) => {
      let step = 0;
      client.on("data", (chunk) => {
        if (step === 0) {
          step = 1;
          client.write(Buffer.from([0x05, 0x00]));
          return;
        }
        if (step === 1) {
          step = 2;
          const domainLen = chunk[4];
          const host = chunk.subarray(5, 5 + domainLen).toString("utf8");
          const port = chunk.readUInt16BE(5 + domainLen);
          const upstream = net.connect({ host, port }, () => {
            client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
            upstream.pipe(client);
            client.pipe(upstream);
          });
        }
      });
    });
    await new Promise<void>((resolve) => socksServer.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => socksServer.close(() => resolve())));
    const proxyPort = (socksServer.address() as AddressInfo).port;

    const proxy = parseProxyUrl(`socks5://127.0.0.1:${proxyPort}`)!;
    const sock = await dialThroughProxy(proxy, "127.0.0.1", echo.port, 5_000);
    const reply = await new Promise<string>((resolve, reject) => {
      let data = "";
      sock.on("data", (c) => { data += c.toString("utf8"); });
      sock.on("end", () => resolve(data));
      sock.on("error", reject);
      sock.write("hello");
    });

    expect(reply).toBe("ECHO:hello");
  });
});

describe("discoverWorkingProxies", () => {
  it("returns only working proxies sorted by latency", async () => {
    const candidates: ProxyEndpoint[] = [
      parseProxyUrl("socks5://1.1.1.1:1080")!,
      parseProxyUrl("socks5://2.2.2.2:1080")!,
      parseProxyUrl("socks5://3.3.3.3:1080")!
    ];
    const working = await discoverWorkingProxies({
      candidates,
      probe: async (proxy) => {
        if (proxy.host === "1.1.1.1") return { proxy, ok: true, latencyMs: 1200, statusLine: "HTTP/1.1 200 OK" };
        if (proxy.host === "2.2.2.2") return { proxy, ok: false, latencyMs: 500, reason: "timeout" };
        return { proxy, ok: true, latencyMs: 300, statusLine: "HTTP/1.1 200 OK" };
      }
    });
    expect(working.map((w) => w.proxy.host)).toEqual(["3.3.3.3", "1.1.1.1"]);
  });
});
