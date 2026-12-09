import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { getGzPortalProxyUrl, gzPortalFetch } from "../../src/kz/gzPortalProxy.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

describe("getGzPortalProxyUrl", () => {
  it("returns null when unset or invalid and normalizes valid URLs", () => {
    expect(getGzPortalProxyUrl({})).toBeNull();
    expect(getGzPortalProxyUrl({ GZ_PORTAL_PROXY: "invalid" })).toBeNull();
    expect(getGzPortalProxyUrl({ GZ_PORTAL_PROXY: "http://127.0.0.1:41234" })).toBe("http://127.0.0.1:41234");
  });
});

describe("gzPortalFetch", () => {
  it("uses direct fetch when host is not in the portal allowlist even if proxy is configured", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("direct-ok");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => server.close(() => resolve())));
    const { port } = server.address() as AddressInfo;

    const response = await gzPortalFetch(
      `http://127.0.0.1:${port}/test`,
      undefined,
      { GZ_PORTAL_PROXY: "http://127.0.0.1:1" } // unreachable proxy must NOT be used for localhost
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("direct-ok");
  });
});
