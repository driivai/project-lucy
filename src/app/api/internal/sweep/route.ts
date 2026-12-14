import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { isAuthorizedCron } from "@/lib/internalAuth";
import { runSweep } from "@/lib/services/sweep";

// Scheduled sweep (see docs/deploy.md: Supabase pg_cron + pg_net call this every 5 minutes
// with `Authorization: Bearer $CRON_SECRET`). Safe to call any time.
async function handle(req: Request) {
  if (!isAuthorizedCron(req)) return apiError(401, "unauthorized", "Bad or missing CRON_SECRET");
  const result = await runSweep();
  return NextResponse.json(result, { status: result.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}

export const GET = handle;
export const POST = handle;
