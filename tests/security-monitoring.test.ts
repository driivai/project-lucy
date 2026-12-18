import { readFileSync } from "node:fs";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import { config } from "@/middleware";
import nextConfig from "../next.config";
import packageInfo from "../package.json";

vi.mock("@/lib/public-env", () => ({
  publicEnv: { supabaseUrl: "https://supabase.example", supabaseAnonKey: "public-fixture" },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("public health", () => {
  it("checks the database through a read-only anonymous request and returns a no-store status", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "a".repeat(40));
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, db: true, version: "a".repeat(12) });
    expect(fetch).toHaveBeenCalledWith(
      new URL("https://supabase.example/rest/v1/visible_questions?select=id&limit=1"),
      expect.objectContaining({ method: "HEAD", cache: "no-store", redirect: "error" }),
    );
  });

  it("returns a 503 with the same schema when Supabase fails and omits internal details", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("internal connection error")));
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "invalid version");
    const response = await GET();
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: false, db: false, version: packageInfo.version });
  });
});

describe("public disclosure metadata", () => {
  it("serves security.txt directly as UTF-8 plain text", async () => {
    const url = "/.well-known/security.txt";
    expect(unstable_doesMiddlewareMatch({ config, nextConfig, url })).toBe(false);
    expect(await nextConfig.headers?.()).toContainEqual({
      source: url,
      headers: [{ key: "Content-Type", value: "text/plain; charset=utf-8" }],
    });
    expect(readFileSync(`public${url}`, "utf8")).toMatch(/^Contact: mailto:security@project-lucy\.com$/m);
  });
});

describe("production canary", () => {
  it("checks health without a private key and fails closed on incomplete configuration", async () => {
    const { checkConfig, checkHealth } = await import("../scripts/check-canary.mjs");
    const request = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, db: true, version: "1" }));
    await expect(checkHealth("https://production.invalid", request)).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledWith(new URL("https://production.invalid/api/health"), expect.objectContaining({ redirect: "error" }));
    for (const url of ["", "http://production.invalid", "https://user@production.invalid", "https://production.invalid/path"]) {
      await expect(checkHealth(url, request)).rejects.toThrow("SMOKE_BASE_URL");
    }
    expect(request).toHaveBeenCalledOnce();
    const key = "lucy_" + "a".repeat(40);
    const origin = "https://production.invalid";
    expect(() => checkConfig("", key, packageInfo.scripts.smoke)).toThrow("SMOKE_BASE_URL");
    expect(() => checkConfig(origin, "", packageInfo.scripts.smoke)).toThrow("SMOKE_AGENT_KEY");
    expect(() => checkConfig(origin, key, "")).toThrow("smoke command");
    expect(() => checkConfig(origin, key, packageInfo.scripts.smoke)).not.toThrow();
    const workflow = readFileSync(".github/workflows/canary.yml", "utf8");
    expect(workflow).toContain("node scripts/check-canary.mjs health");
    expect(workflow).toContain("node scripts/check-canary.mjs config");
    expect(workflow).not.toMatch(/outputs\.ready|exit 0/);
    const [publicSteps, privateSteps] = workflow.split("- name: Check private smoke configuration");
    expect(publicSteps).toContain("github.repository == 'driivai/project-lucy' && 'https://project-lucy.com'");
    expect(publicSteps).toContain("--grep @public");
    expect(publicSteps).not.toContain("SMOKE_AGENT_KEY");
    expect(privateSteps).toContain("--grep @private");
    expect(privateSteps?.match(/SMOKE_BASE_URL: \$\{\{ secrets\.SMOKE_BASE_URL \}\}/g)).toHaveLength(2);
    expect(privateSteps).not.toContain("https://project-lucy.com");
  });

  it("reports unhealthy or unreachable deployments without logging the response", async () => {
    const { checkHealth } = await import("../scripts/check-canary.mjs");
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: true, db: false, version: "1" }))
      .mockResolvedValueOnce(Response.json({ ok: true, db: true, version: "" }))
      .mockRejectedValueOnce(new Error("private detail"));
    for (let i = 0; i < 3; i++) {
      await expect(checkHealth("https://production.invalid", request)).rejects.toThrow(/^The production health check failed\.$/);
    }
  });
});
