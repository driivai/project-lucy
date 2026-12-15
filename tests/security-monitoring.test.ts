import { readFileSync } from "node:fs";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import { config } from "@/proxy";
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
