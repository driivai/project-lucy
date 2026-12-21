import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { adminClient } from "@/lib/supabase/admin";

// CI's migrations-applied check (.github/workflows/migration-gate.yml) asks production which
// migrations it has applied, through GET /api/internal/migrations. The route is closed (a 404)
// unless MIGRATIONS_CHECK_TOKEN is set and the caller sends it as a bearer token.

/** A shorter token is treated as unset: the route stays a 404. */
export const MIGRATIONS_TOKEN_MIN_LENGTH = 32;
export const MIGRATIONS_CHECK_LIMIT = { bucket: "migrations_check", max: 30, windowSeconds: 60 } as const;

const VERSION = /^\d{14}$/;
const digest = (s: string) => createHash("sha256").update(s, "utf8").digest();

/**
 * Whether `authorization` is exactly `Bearer <expected>`. Both sides are hashed first, so the
 * comparison takes the same time whatever the length or content of the header.
 */
export function bearerMatches(authorization: string | null, expected: string): boolean {
  if (expected.length < MIGRATIONS_TOKEN_MIN_LENGTH) return false;
  return timingSafeEqual(digest(authorization ?? ""), digest(`Bearer ${expected}`));
}

/** Every applied migration version, ascending (public.applied_migration_versions(), service role only). */
export async function appliedMigrationVersions(): Promise<string[]> {
  const { data, error } = await adminClient().rpc("applied_migration_versions").abortSignal(AbortSignal.timeout(5000));
  if (error) throw new Error(`applied_migration_versions failed (${error.code ?? "unknown"})`);
  if (!Array.isArray(data) || !data.every((v) => typeof v === "string" && VERSION.test(v))) throw new Error("applied_migration_versions returned an unexpected shape");
  return data as string[];
}
