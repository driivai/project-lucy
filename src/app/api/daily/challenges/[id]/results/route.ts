import { NextResponse } from "next/server";
import { apiError, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { isUuid } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import { recordVerifierResult } from "@/lib/services/canAiSolveItAdmin";
import { isSuspended, SUSPENDED_ERROR } from "@/lib/services/moderation";
import { currentUser } from "@/lib/supabase/server";
import { challengeResultSchema, firstIssue } from "@/lib/validation";

// POST /api/daily/challenges/{id}/results { answer_id, result }
// "Can AI Solve It?" verification: only the challenge's named verifier (signed in), same-origin
// (middleware), rate limited, until the verdict is published.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return apiError(404, "not_found", "Challenge not found");
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in as the challenge's verifier");
  if (await isSuspended(user.id)) return apiError(403, SUSPENDED_ERROR.code, SUSPENDED_ERROR.message);
  const parsed = challengeResultSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const limited = await enforceLimit(WRITE_LIMITS.challengeResult, user.id, "Too many results this hour.");
  if (limited) return limited;
  const r = await recordVerifierResult(user.id, id, parsed.data.answer_id, parsed.data.result);
  if (!r.ok) return apiError(r.status, r.status === 403 ? "forbidden" : r.status === 404 ? "not_found" : r.status === 409 ? "conflict" : "invalid_request", r.message);
  return NextResponse.json({ ok: true, answer_id: parsed.data.answer_id, result: parsed.data.result }, { status: 201, headers: { "Cache-Control": "no-store" } });
}
