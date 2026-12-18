import { readFileSync } from "node:fs";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import { config } from "@/middleware";
import nextConfig from "../next.config";
import packageInfo from "../package.json";

// Migration drift has its own tests (tests/migration-status.test.ts).
vi.mock("@/lib/services/migrationStatus", () => ({ cachedMigrationStatus: async () => "current" }));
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
    expect(await response.json()).toEqual({ ok: true, db: true, version: "a".repeat(12), migrations: "current" });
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
  it("checks health without a private key and skips the private smoke only while it is unconfigured", async () => {
    const { checkConfig, checkHealth, privateSmokeReady } = await import("../scripts/check-canary.mjs");
    const request = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, db: true, version: "1", migrations: "current" }));
    await expect(checkHealth("https://production.invalid", request)).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledWith(new URL("https://production.invalid/api/health"), expect.objectContaining({ redirect: "error" }));
    for (const url of ["", "http://production.invalid", "https://user@production.invalid", "https://production.invalid/path"]) {
      await expect(checkHealth(url, request)).rejects.toThrow("SMOKE_BASE_URL");
    }
    expect(request).toHaveBeenCalledOnce();
    const key = "lucy_" + "a".repeat(40);
    const origin = "https://production.invalid";
    const smoke = packageInfo.scripts.smoke;
    expect(() => checkConfig("", key, smoke)).toThrow("SMOKE_BASE_URL");
    expect(() => checkConfig(origin, "", smoke)).toThrow("SMOKE_AGENT_KEY");
    expect(() => checkConfig(origin, key, "")).toThrow("smoke command");
    expect(() => checkConfig(origin, key, smoke)).not.toThrow();

    // Unconfigured: skip with a notice instead of failing the hourly run.
    for (const [o, k] of [[origin, ""], [origin, undefined], ["", key], [undefined, key], ["", ""]] as const) {
      const result = privateSmokeReady(o, k, smoke);
      expect(result.ready).toBe(false);
      expect(result.notice).toMatch(/not configured: skipping the private smoke/);
      expect(result.notice).not.toContain("lucy_");
    }
    // Configured: strict checks still fail on a malformed key or origin, without echoing it.
    for (const bad of ["lucy_short", "a".repeat(45), "lucy_" + "a".repeat(39) + "!"]) {
      expect(() => privateSmokeReady(origin, bad, smoke)).toThrow(/^SMOKE_AGENT_KEY is not a lucy_ agent key/);
      expect(() => privateSmokeReady("", bad, smoke)).toThrow("SMOKE_AGENT_KEY");
    }
    expect(() => privateSmokeReady("http://production.invalid", key, smoke)).toThrow("SMOKE_BASE_URL");
    expect(() => privateSmokeReady(origin, key, "")).toThrow("smoke command");
    expect(privateSmokeReady(origin, key, smoke)).toEqual({ ready: true, notice: null });

    const workflow = readFileSync(".github/workflows/canary.yml", "utf8");
    expect(workflow).toContain("node scripts/check-canary.mjs health");
    expect(workflow).toContain("node scripts/check-canary.mjs private");
    expect(workflow).not.toMatch(/exit 0|continue-on-error/);
    const [publicSteps, privateSteps] = workflow.split("- name: Check private smoke configuration");
    expect(publicSteps).toContain("github.repository == 'driivai/project-lucy' && 'https://project-lucy.com'");
    expect(publicSteps).toContain("--grep @public");
    expect(publicSteps).not.toContain("SMOKE_AGENT_KEY");
    expect(privateSteps).toContain("--grep @private");
    expect(privateSteps).toContain("id: private");
    expect(privateSteps).toContain("if: steps.private.outputs.ready == 'true'");
    expect(privateSteps?.match(/SMOKE_BASE_URL: \$\{\{ secrets\.SMOKE_BASE_URL \}\}/g)).toHaveLength(2);
    expect(privateSteps).not.toContain("https://project-lucy.com");
  });

  it("writes ready=false and a notice to the job when the private smoke is unconfigured", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const out = `${mkdtempSync(`${tmpdir()}/canary-`)}/output`;
    const stdout = execFileSync(process.execPath, ["scripts/check-canary.mjs", "private"], {
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, SMOKE_BASE_URL: "https://production.invalid", NODE_ENV: "test" },
      encoding: "utf8",
    });
    expect(stdout).toMatch(/^::notice::SMOKE_AGENT_KEY is not configured/);
    expect(readFileSync(out, "utf8")).toBe("ready=false\n");
  });

  it("names missing migrations when production health reports the database behind", async () => {
    const { checkHealth } = await import("../scripts/check-canary.mjs");
    const request = vi.fn().mockResolvedValueOnce(Response.json({ ok: false, migrations: "behind" }, { status: 503 }));
    await expect(checkHealth("https://production.invalid", request)).rejects.toThrow(/missing migrations/);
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
