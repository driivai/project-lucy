import { publicEnv } from "@/lib/public-env";
import { cachedMigrationStatus } from "@/lib/services/migrationStatus";
import packageInfo from "../../../../package.json";

export const dynamic = "force-dynamic";

async function databaseReachable(): Promise<boolean> {
  const { supabaseUrl, supabaseAnonKey } = publicEnv;
  if (!supabaseUrl || !supabaseAnonKey) return false;

  try {
    const url = new URL("/rest/v1/visible_questions", supabaseUrl);
    url.search = "select=id&limit=1";
    const response = await fetch(url, {
      method: "HEAD",
      headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${supabaseAnonKey}` },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

const headers = { "Cache-Control": "no-store" };

export async function GET() {
  const db = await databaseReachable();
  const commit = process.env.VERCEL_GIT_COMMIT_SHA;
  const version = commit && /^[0-9a-f]{40}$/i.test(commit) ? commit.slice(0, 12) : packageInfo.version;
  if (!db) return Response.json({ ok: false, db, version }, { status: 503, headers });

  // A deploy whose migrations were never applied must fail loudly (the canary opens an
  // incident on 503). Say only that it is behind: no versions or other detail.
  const migrations = await cachedMigrationStatus();
  if (migrations !== "current") return Response.json({ ok: false, migrations }, { status: 503, headers });
  return Response.json({ ok: true, db, version, migrations }, { status: 200, headers });
}
