import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LATEST_MIGRATION } from "@/generated/migrations";
import { latestMigrationVersion, renderModule } from "../scripts/gen-migration-version.mjs";

// /api/health compares the newest migration the build knows with the newest one applied to
// the database. PR #50 shipped code that called a function its unapplied migration created;
// this check is what makes that state return 503 (and the hourly canary open an incident).

const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => ({ rpc: (fn: string) => ({ abortSignal: () => rpc(fn) }) }),
}));
vi.mock("@/lib/public-env", () => ({
  publicEnv: { supabaseUrl: "https://db.invalid", supabaseAnonKey: "anon", siteUrl: "http://localhost:3000" },
}));

const bump = (version: string, by: number) => String(BigInt(version) + BigInt(by));

describe("build-time migration version", () => {
  const dir = () => mkdtempSync(path.join(tmpdir(), "lucy-migrations-"));

  it("matches the newest file in supabase/migrations", () => {
    const newest = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).sort().at(-1)!;
    expect(LATEST_MIGRATION).toBe(newest.slice(0, 14));
    expect(latestMigrationVersion("supabase/migrations")).toBe(LATEST_MIGRATION);
    expect(renderModule("20260101000000")).toContain('export const LATEST_MIGRATION = "20260101000000";');
  });

  it("fails the build for a missing or empty folder, or a misnamed migration", () => {
    expect(() => latestMigrationVersion(path.join(dir(), "absent"))).toThrow(/No migrations folder/);
    const empty = dir();
    writeFileSync(path.join(empty, "README.md"), "");
    expect(() => latestMigrationVersion(empty)).toThrow(/no migration files/);
    const odd = dir();
    writeFileSync(path.join(odd, "20260101000000_ok.sql"), "");
    writeFileSync(path.join(odd, "2026_short.sql"), "");
    expect(() => latestMigrationVersion(odd)).toThrow(/2026_short\.sql/);
    const ok = dir();
    for (const f of ["20260101000002_b.sql", "20260301000000_c.sql", "20260101000001_a.sql"]) writeFileSync(path.join(ok, f), "");
    expect(latestMigrationVersion(ok)).toBe("20260301000000");
  });
});

describe("migration status", () => {
  beforeEach(async () => {
    rpc.mockReset();
    (await import("@/lib/services/migrationStatus")).resetMigrationStatusCache();
  });

  it("compares versions: equal or ahead is current, older or missing is behind", async () => {
    const { checkMigrations } = await import("@/lib/services/migrationStatus");
    const reply = (data: unknown, error: { code?: string } | null = null) => () => Promise.resolve({ data, error });
    const expected = "20261215000001";
    expect(await checkMigrations(reply(expected), expected)).toBe("current");
    expect(await checkMigrations(reply(bump(expected, 1)), expected)).toBe("current");
    expect(await checkMigrations(reply("20261214000005"), expected)).toBe("behind");
    expect(await checkMigrations(reply(null), expected)).toBe("behind");
    expect(await checkMigrations(reply(null, { code: "PGRST202" }), expected)).toBe("behind");
    expect(await checkMigrations(reply(null, { code: "42883" }), expected)).toBe("behind");
    expect(await checkMigrations(reply(null, { code: "42501" }), expected)).toBe("unknown");
    expect(await checkMigrations(() => Promise.reject(new Error("network")), expected)).toBe("unknown");
  });

  it("remembers a result for 60 seconds, but not a failed check", async () => {
    const { cachedMigrationStatus } = await import("@/lib/services/migrationStatus");
    let t = 1_000;
    const now = () => t;
    const latest = vi.fn().mockResolvedValue({ data: "19990101000000", error: null });
    expect(await cachedMigrationStatus(latest, now)).toBe("behind");
    t += 59_999;
    latest.mockResolvedValue({ data: LATEST_MIGRATION, error: null });
    expect(await cachedMigrationStatus(latest, now)).toBe("behind");
    expect(latest).toHaveBeenCalledOnce();
    t += 1;
    expect(await cachedMigrationStatus(latest, now)).toBe("current");
    expect(latest).toHaveBeenCalledTimes(2);

    const failing = vi.fn().mockRejectedValue(new Error("down"));
    t += 60_000;
    expect(await cachedMigrationStatus(failing, now)).toBe("unknown");
    expect(await cachedMigrationStatus(failing, now)).toBe("unknown");
    expect(failing).toHaveBeenCalledTimes(2);
  });
});

describe("GET /api/health", () => {
  beforeEach(async () => {
    rpc.mockReset();
    (await import("@/lib/services/migrationStatus")).resetMigrationStatusCache();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
  });
  afterEach(() => vi.unstubAllGlobals());

  const health = async () => {
    const { GET } = await import("@/app/api/health/route");
    const response = await GET();
    return { status: response.status, cache: response.headers.get("cache-control"), body: await response.json() };
  };

  it("is healthy when the database has every migration in the build", async () => {
    rpc.mockResolvedValue({ data: LATEST_MIGRATION, error: null });
    const { status, cache, body } = await health();
    expect(status).toBe(200);
    expect(cache).toBe("no-store");
    expect(body).toEqual({ ok: true, db: true, version: expect.stringMatching(/\S/), migrations: "current" });
    expect(rpc).toHaveBeenCalledWith("latest_applied_migration");
  });

  it("returns 503 with no versions when the database is behind the build", async () => {
    rpc.mockResolvedValue({ data: "20261214000003", error: null });
    const { status, cache, body } = await health();
    expect(status).toBe(503);
    expect(cache).toBe("no-store");
    expect(body).toEqual({ ok: false, migrations: "behind" });
    expect(JSON.stringify(body)).not.toMatch(/\d{14}/);
  });

  it("treats a missing latest_applied_migration() as behind", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function public.latest_applied_migration" } });
    const { status, body } = await health();
    expect(status).toBe(503);
    expect(body).toEqual({ ok: false, migrations: "behind" });
  });

  it("still reports an unreachable database as before, without querying migrations", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    const { status, body } = await health();
    expect(status).toBe(503);
    expect(body).toEqual({ ok: false, db: false, version: expect.any(String) });
    expect(rpc).not.toHaveBeenCalled();
  });
});
