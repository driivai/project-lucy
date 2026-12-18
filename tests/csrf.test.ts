import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { isCrossSiteRequest } from "@/lib/sameOrigin";

// Exercise CSRF independently of whether a local flags database is running.
vi.mock("@/lib/siteFlags", async (original) => ({
  ...(await original<typeof import("@/lib/siteFlags")>()),
  fetchSiteFlags: async () => ({ read_only_mode: false }),
}));

const req = (headers: Record<string, string>, url = "https://lucy.example/api/questions") => new Request(url, { method: "POST", headers });

describe("isCrossSiteRequest (BB-06)", () => {
  it("allows same-origin browser requests and header-less clients", () => {
    expect(isCrossSiteRequest(req({ origin: "https://lucy.example" }))).toBe(false);
    expect(isCrossSiteRequest(req({ "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(isCrossSiteRequest(req({ "sec-fetch-site": "none" }))).toBe(false);
    expect(isCrossSiteRequest(req({}))).toBe(false);
    // the configured public site URL also counts (e.g. behind a proxy)
    expect(isCrossSiteRequest(req({ origin: "https://www.lucy.example" }, "http://internal:3000/api/x"), "https://www.lucy.example")).toBe(false);
  });

  it("rejects cross-site and opaque origins", () => {
    expect(isCrossSiteRequest(req({ origin: "https://evil.example" }))).toBe(true);
    expect(isCrossSiteRequest(req({ origin: "null" }))).toBe(true);
    expect(isCrossSiteRequest(req({ "sec-fetch-site": "cross-site" }))).toBe(true);
    expect(isCrossSiteRequest(req({ "sec-fetch-site": "same-site", origin: "https://lucy.example" }))).toBe(true);
    expect(isCrossSiteRequest(req({ origin: "https://lucy.example.evil.example" }))).toBe(true);
  });
});

describe("middleware CSRF gate", async () => {
  const { proxy: middleware } = await import("@/proxy");
  const call = (path: string, headers: Record<string, string>, method = "POST") =>
    middleware(new NextRequest(`http://localhost:3000${path}`, { method, headers: { "content-type": "application/json", ...headers } }));

  it("blocks cross-site cookie-authenticated writes with 403", async () => {
    for (const path of ["/api/questions", "/api/answers/x/vote", "/api/questions/x/manage", "/api/profile/handle"]) {
      const res = await call(path, { origin: "https://evil.example" });
      expect(res.status, path).toBe(403);
      expect((await res.json()).error.code).toBe("cross_site_request");
    }
    expect((await call("/api/answers/x/vote", { "sec-fetch-site": "cross-site" }, "DELETE")).status).toBe(403);
  });

  it("lets same-origin writes, reads, the bearer-key agent API and internal jobs through", async () => {
    expect((await call("/api/questions", { origin: "http://localhost:3000" })).status).toBe(200);
    expect((await call("/api/feed", { origin: "https://evil.example" }, "GET")).status).toBe(200);
    expect((await call("/api/v1/questions/x/answers", { origin: "https://evil.example" })).status).toBe(200);
    expect((await call("/api/internal/sweep", { origin: "https://evil.example" })).status).toBe(200);
  });
});
