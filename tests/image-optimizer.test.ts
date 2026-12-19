import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it, vi } from "vitest";
import nextConfig from "../next.config";

vi.mock("@/lib/public-env", () => ({
  publicEnv: { supabaseUrl: "https://supabase.example", supabaseAnonKey: "public-fixture" },
}));

const { config, proxy } = await import("@/proxy");

// The image optimizer is unused attack surface. Next's own optimizer is off in next.config, but on
// Vercel the platform still resizes images at /_next/image, so the proxy refuses that path too.
// tests/security-e2e and the public smoke (hourly production canary) check a running server.
describe("image optimizer", () => {
  it("is disabled in next.config, and no image source is allowed", () => {
    expect(nextConfig.images?.unoptimized).toBe(true);
    // Vercel's image service ignores `unoptimized` but enforces these: nothing in /public matches.
    expect(nextConfig.images?.remotePatterns).toEqual([]);
    expect(nextConfig.images?.localPatterns).toEqual([{ pathname: "/__image-optimizer-disabled__", search: "" }]);
    expect(fs.existsSync(path.join("public", "__image-optimizer-disabled__"))).toBe(false);
  });

  it("is not needed: nothing imports next/image or links to /_next/image", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(tsx?|jsx?|mjs)$/.test(entry.name) && full !== path.join("src", "proxy.ts")) {
          const text = fs.readFileSync(full, "utf8");
          if (/["']next\/(legacy\/)?image["']/.test(text) || text.includes("_next/image")) hits.push(full);
        }
      }
    };
    walk("src");
    expect(hits).toEqual([]);
  });

  it.each([
    "/_next/image?url=%2Fearth-blue-marble-1280.jpg&w=96&q=75",
    "/_next/image?url=https%3A%2F%2Fexample.com%2Fa.png&w=64&q=75",
    "/_next/image",
  ])("the proxy runs for %s, prefetches included", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig, url })).toBe(true);
    expect(unstable_doesMiddlewareMatch({ config, nextConfig, url, headers: { "next-router-prefetch": "1" } })).toBe(true);
  });

  it("the proxy answers 404 with no body and no redirect", async () => {
    for (const method of ["GET", "HEAD", "POST"]) {
      const res = await proxy(new NextRequest(`https://lucy.example/_next/image?url=%2Fearth-blue-marble-1280.jpg&w=96&q=75`, { method }));
      expect(res.status, method).toBe(404);
      expect(res.headers.get("location"), method).toBeNull();
      expect(res.headers.get("x-middleware-next"), method).toBeNull();
      expect(res.headers.get("x-middleware-rewrite"), method).toBeNull();
      expect(await res.text(), method).toBe("");
    }
  });

  it("leaves files from /public to the static file server", () => {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig, url: "/earth-blue-marble-1280.jpg" })).toBe(false);
  });
});
