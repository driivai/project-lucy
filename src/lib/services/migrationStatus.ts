import "server-only";
import { LATEST_MIGRATION } from "@/generated/migrations";
import { adminClient } from "@/lib/supabase/admin";

/**
 * Whether the database has every migration this build was compiled against.
 * - current: the newest applied migration is at least the build's newest migration
 *   (the database may be ahead: migrations are applied before their PR merges).
 * - behind: an older database, or one without latest_applied_migration() at all
 *   (that function's own migration was never applied).
 * - unknown: the check itself failed (network, timeout, unexpected error).
 */
export type MigrationStatus = "current" | "behind" | "unknown";

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };
export type LatestAppliedMigration = () => PromiseLike<RpcResult>;

const VERSION = /^\d{14}$/;
// Postgres undefined_function, and PostgREST "function not found in the schema cache".
const MISSING_FUNCTION = new Set(["42883", "PGRST202"]);
export const MIGRATION_CHECK_TTL_MS = 60_000;

export function compareMigrations(applied: unknown, expected: string = LATEST_MIGRATION): MigrationStatus {
  if (!VERSION.test(expected)) return "unknown";
  // No rows in schema_migrations, or a malformed value: the database is not at this build.
  if (typeof applied !== "string" || !VERSION.test(applied)) return "behind";
  return applied >= expected ? "current" : "behind";
}

export async function checkMigrations(
  latestApplied: LatestAppliedMigration = () =>
    adminClient().rpc("latest_applied_migration").abortSignal(AbortSignal.timeout(3000)),
  expected: string = LATEST_MIGRATION,
): Promise<MigrationStatus> {
  try {
    const { data, error } = await latestApplied();
    if (error) return MISSING_FUNCTION.has(error.code ?? "") ? "behind" : "unknown";
    return compareMigrations(data, expected);
  } catch {
    return "unknown";
  }
}

let cached: { status: MigrationStatus; expires: number } | null = null;

/**
 * checkMigrations(), remembered for 60 s per server instance so health checks stay cheap.
 * A failed check ("unknown") is not remembered, so a network blip clears on the next request.
 */
export async function cachedMigrationStatus(
  latestApplied?: LatestAppliedMigration,
  now: () => number = Date.now,
): Promise<MigrationStatus> {
  if (cached && cached.expires > now()) return cached.status;
  const status = await checkMigrations(latestApplied);
  cached = status === "unknown" ? null : { status, expires: now() + MIGRATION_CHECK_TTL_MS };
  return status;
}

/** Tests only. */
export function resetMigrationStatusCache() {
  cached = null;
}
