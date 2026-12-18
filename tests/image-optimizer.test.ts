import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

// The image optimizer is unused attack surface. tests/security-e2e checks the running server too.
describe("image optimizer", () => {
  it("is disabled in next.config", () => {
    expect(nextConfig.images?.unoptimized).toBe(true);
  });

  it("is not needed: nothing imports next/image", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(tsx?|jsx?|mjs)$/.test(entry.name) && /from\s+["']next\/(legacy\/)?image["']/.test(fs.readFileSync(full, "utf8"))) hits.push(full);
      }
    };
    walk("src");
    expect(hits).toEqual([]);
  });
});
