import { describe, expect, it } from "vitest";
import { API_CSP, buildCsp, newNonce } from "@/lib/csp";
import nextConfig from "../next.config";

const parse = (csp: string) =>
  Object.fromEntries(csp.split(";").map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k!, v]));

describe("page Content-Security-Policy", () => {
  const csp = parse(buildCsp({ nonce: "abc123==", supabaseUrl: "https://xyz.supabase.co" }));

  it("allows scripts only by nonce (+ strict-dynamic), never unsafe-inline or unsafe-eval", () => {
    expect(csp["script-src"]).toContain("'nonce-abc123=='");
    expect(csp["script-src"]).toContain("'strict-dynamic'");
    expect(csp["script-src"]).not.toContain("'unsafe-inline'");
    expect(csp["script-src"]).not.toContain("'unsafe-eval'");
  });

  it("allows Supabase REST/Auth and Realtime websockets, and Turnstile", () => {
    expect(csp["connect-src"]).toEqual(expect.arrayContaining(["'self'", "https://xyz.supabase.co", "wss://xyz.supabase.co"]));
    expect(csp["script-src"]).toContain("https://challenges.cloudflare.com");
    expect(csp["frame-src"]).toEqual(["https://challenges.cloudflare.com"]);
  });

  it("locks down framing, base, forms, objects and images", () => {
    expect(csp["frame-ancestors"]).toEqual(["'none'"]);
    expect(csp["base-uri"]).toEqual(["'self'"]);
    expect(csp["form-action"]).toEqual(["'self'"]);
    expect(csp["object-src"]).toEqual(["'none'"]);
    expect(csp["img-src"]).toEqual(["'self'", "data:", "blob:", "https://challenges.cloudflare.com"]);
    expect(csp["default-src"]).toEqual(["'self'"]);
    expect(csp["upgrade-insecure-requests"]).toEqual([]);
  });

  it("uses ws:// for a local http Supabase and only adds unsafe-eval in dev", () => {
    const dev = parse(buildCsp({ nonce: "n", supabaseUrl: "http://127.0.0.1:54321", dev: true }));
    expect(dev["connect-src"]).toEqual(expect.arrayContaining(["http://127.0.0.1:54321", "ws://127.0.0.1:54321"]));
    expect(dev["script-src"]).toContain("'unsafe-eval'");
    expect(dev["upgrade-insecure-requests"]).toBeUndefined();
    const plainHttp = parse(buildCsp({ nonce: "n", supabaseUrl: "http://127.0.0.1:54321", https: false }));
    expect(plainHttp["upgrade-insecure-requests"]).toBeUndefined();
  });

  it("generates unique base64 nonces", () => {
    const a = newNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(newNonce()).not.toBe(a);
  });
});

describe("static security headers (next.config.ts)", () => {
  it("sets Permissions-Policy, COOP, nosniff and frame denial site-wide, and a strict CSP on /api", async () => {
    const rules = await nextConfig.headers!();
    const all = rules.find((r) => r.source === "/:path*")!.headers;
    const get = (k: string) => all.find((h) => h.key === k)?.value;
    // Microphone for this origin only (voice input in the ask form); everything else stays off.
    expect(get("Permissions-Policy")).toBe("camera=(), microphone=(self), geolocation=(), payment=()");
    const policy = Object.fromEntries(get("Permissions-Policy")!.split(",").map((d) => d.trim().split("=") as [string, string]));
    expect(policy).toEqual({ camera: "()", microphone: "(self)", geolocation: "()", payment: "()" });
    expect(get("Permissions-Policy")).not.toMatch(/microphone=\*|microphone=\([^)]*https?:/);
    expect(get("Cross-Origin-Opener-Policy")).toBe("same-origin");
    expect(get("X-Content-Type-Options")).toBe("nosniff");
    expect(get("X-Frame-Options")).toBe("DENY");
    const api = rules.find((r) => r.source === "/api/:path*")!.headers;
    expect(api).toEqual([{ key: "Content-Security-Policy", value: API_CSP }]);
    expect(API_CSP).toContain("default-src 'none'");
  });
});
