import fs from "node:fs";
import path from "node:path";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it, vi } from "vitest";
import nextConfig from "../next.config";

vi.mock("@/lib/public-env", () => ({
  publicEnv: { supabaseUrl: "https://supabase.example", supabaseAnonKey: "public-fixture" },
}));

const { config } = await import("@/proxy");

// The image optimizer is unused attack surface. `unoptimized` turns off Next's own optimizer
// (next start answers 404). Vercel's image service ignores it and runs before the proxy, but it
// enforces localPatterns/remotePatterns, which allow nothing. tests/security-e2e and the public
// smoke (hourly production canary) check a running server.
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
        // src/proxy.ts names /_next/image only to keep it out of the proxy matcher.
        else if (/\.(tsx?|jsx?|mjs)$/.test(entry.name) && full !== path.join("src", "proxy.ts")) {
          const text = fs.readFileSync(full, "utf8");
          if (/["']next\/(legacy\/)?image["']/.test(text) || text.includes("_next/image")) hits.push(full);
        }
      }
    };
    walk("src");
    expect(hits).toEqual([]);
  });

  it("leaves files from /public to the static file server, outside the proxy", () => {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig, url: "/earth-blue-marble-1280.jpg" })).toBe(false);
  });
});
