import { NextResponse } from "next/server";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, tooManyRequests } from "@/lib/http";
import { hitLimit } from "@/lib/limiter";
import { appliedMigrationVersions, bearerMatches, MIGRATIONS_CHECK_LIMIT, MIGRATIONS_TOKEN_MIN_LENGTH } from "@/lib/services/appliedMigrations";

export const dynamic = "force-dynamic";

// GET /api/internal/migrations → { versions: string[] }: the migration versions applied to this
// database, for CI's migrations-applied check (docs/deploy.md, "Merge gate"). Requires
// `Authorization: Bearer $MIGRATIONS_CHECK_TOKEN`. A missing or short token setting and a wrong
// or missing header all get the same 404, so the route can't be told apart from an unknown URL.
// Nothing here logs the request's headers. Never cached.

const NO_STORE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

function withNoStore(res: Response): Response {
  for (const [k, v] of Object.entries(NO_STORE)) res.headers.set(k, v);
  return res;
}

const notFound = () => withNoStore(apiError(404, "not_found", "Not found"));

export async function GET(req: Request) {
  const token = serverEnv.migrationsCheckToken;
  if (token.length < MIGRATIONS_TOKEN_MIN_LENGTH) return notFound();

  // Limit before comparing, so guessing is throttled too.
  let retry: number;
  try {
    retry = await hitLimit(MIGRATIONS_CHECK_LIMIT.bucket, identityHash(clientIp(req), serverEnv.identityHashSecret), MIGRATIONS_CHECK_LIMIT.max, MIGRATIONS_CHECK_LIMIT.windowSeconds);
  } catch {
    return withNoStore(apiError(503, "unavailable", "Try again shortly"));
  }
  if (retry > 0) return withNoStore(tooManyRequests(retry, "Too many requests. Try again in a minute."));

  if (!bearerMatches(req.headers.get("authorization"), token)) return notFound();

  try {
    const versions = await appliedMigrationVersions();
    return NextResponse.json({ versions }, { headers: NO_STORE });
  } catch {
    return withNoStore(apiError(503, "unavailable", "Could not read the applied migrations"));
  }
}
