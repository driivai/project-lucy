import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { bearerMatches, MIGRATIONS_CHECK_LIMIT } from "@/lib/services/appliedMigrations";
import { supabaseAvailable } from "./helpers";

// GET /api/internal/migrations: CI's migrations-applied check reads production's applied
// migration versions here. Closed (404) unless MIGRATIONS_CHECK_TOKEN is set and sent as a
// bearer token; rate-limited; never cached; never logs the token.

const TOKEN = randomBytes(32).toString("hex");

describe("bearerMatches", () => {
  it("accepts exactly `Bearer <token>`", () => {
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
  });

  it("refuses a missing, wrong, prefixed, padded or differently cased header", () => {
    for (const header of [null, "", TOKEN, `bearer ${TOKEN}`, `Bearer ${TOKEN} `, `Bearer  ${TOKEN}`, `Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(0, -1)}`, `Basic ${TOKEN}`, "Bearer "]) {
      expect(bearerMatches(header, TOKEN), String(header)).toBe(false);
    }
  });

  it("treats an unset or short token setting as closed, even for a matching header", () => {
    expect(bearerMatches("Bearer ", "")).toBe(false);
    expect(bearerMatches("Bearer short", "short")).toBe(false);
    expect(bearerMatches(`Bearer ${"x".repeat(31)}`, "x".repeat(31))).toBe(false);
    expect(bearerMatches(`Bearer ${"x".repeat(32)}`, "x".repeat(32))).toBe(true);
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("GET /api/internal/migrations (integration, needs local Supabase)", () => {
  let GET: (req: Request) => Promise<Response>;
  const logs: string[] = [];

  beforeAll(async () => {
    ({ GET } = await import("@/app/api/internal/migrations/route"));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** A request from its own IP, so each test has a fresh rate-limit window. */
  const call = (authorization?: string, ip = `203.0.113.${Math.floor(Math.random() * 250) + 1}-${randomBytes(4).toString("hex")}`) => {
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(" ")));
    }
    return GET(
      new Request("http://localhost:3000/api/internal/migrations", {
        headers: { "x-forwarded-for": ip, ...(authorization === undefined ? {} : { authorization }) },
      }),
    );
  };
  const expectClosed = async (res: Response) => {
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
  };

  it("is a 404 when MIGRATIONS_CHECK_TOKEN is missing or too short, whatever is sent", async () => {
    vi.stubEnv("MIGRATIONS_CHECK_TOKEN", "");
    await expectClosed(await call(`Bearer ${TOKEN}`));
    await expectClosed(await call("Bearer "));
    await expectClosed(await call());
    vi.stubEnv("MIGRATIONS_CHECK_TOKEN", "too-short");
    await expectClosed(await call("Bearer too-short"));
  });

  it("is a 404 for a missing or wrong token: the same answer as no route at all", async () => {
    vi.stubEnv("MIGRATIONS_CHECK_TOKEN", TOKEN);
    await expectClosed(await call());
    await expectClosed(await call(""));
    await expectClosed(await call(`Bearer ${randomBytes(32).toString("hex")}`));
    await expectClosed(await call(`Bearer ${TOKEN.slice(0, -1)}`));
    await expectClosed(await call(TOKEN));
  });

  it("returns every applied version for the right token, uncached", async () => {
    vi.stubEnv("MIGRATIONS_CHECK_TOKEN", TOKEN);
    const res = await call(`Bearer ${TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { versions: string[] };
    expect(Object.keys(body)).toEqual(["versions"]);
    // The local stack has applied every migration in the repository, oldest first.
    const files = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).map((f) => f.slice(0, 14)).sort();
    expect(body.versions).toEqual(files);
  });

  it("rate-limits by caller before comparing the token (429 with Retry-After, uncached)", async () => {
    vi.stubEnv("MIGRATIONS_CHECK_TOKEN", TOKEN);
    const ip = `198.51.100.7-${randomBytes(4).toString("hex")}`;
    for (let i = 0; i < MIGRATIONS_CHECK_LIMIT.max; i++) expect((await call(`Bearer wrong-${i}`, ip)).status).toBe(404);
    const limited = await call(`Bearer ${TOKEN}`, ip);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(limited.headers.get("cache-control")).toBe("no-store");
    // Another caller is unaffected.
    expect((await call(`Bearer ${TOKEN}`)).status).toBe(200);
  });

  it("never logs the token or the Authorization header", async () => {
    vi.stubEnv("MIGRATIONS_CHECK_TOKEN", TOKEN);
    await call(`Bearer ${TOKEN}`);
    await call(`Bearer ${TOKEN}0`);
    expect(logs.join("\n")).not.toContain(TOKEN);
  });
});
