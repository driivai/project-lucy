import "server-only";
import { NextResponse } from "next/server";
import { requireAdminRoute } from "@/lib/adminAuth";
import { apiError, readJson, tooManyRequests } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { adminActionSchema, runAdminAction } from "@/lib/services/adminActions";
import { firstIssue } from "@/lib/validation";

// "Retry now" on a failed house answer runs a model call inside the request.
export const maxDuration = 60;

// Every admin write. Non-admins get 404 (the console isn't advertised).
export async function POST(req: Request) {
  const admin = await requireAdminRoute();
  if (!admin.ok) return admin.response;
  const limited = await enforceLimit(WRITE_LIMITS.adminAction, admin.userId);
  if (limited) return limited;
  const parsed = adminActionSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const r = await runAdminAction(admin.userId, parsed.data);
  if (!r.ok) {
    if (r.status === 429) return tooManyRequests(3600, r.message);
    return apiError(r.status, r.status === 404 ? "not_found" : "invalid_request", r.message);
  }
  return NextResponse.json({ ok: true, ...(r.data ?? {}) }, { headers: { "Cache-Control": "no-store" } });
}
