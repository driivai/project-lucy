import { NextResponse } from "next/server";
import { checkAsker } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson, refusal } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { getQuestion } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import { isSuspended, SUSPENDED_ERROR } from "@/lib/services/moderation";
import { failureSourceQuestionId, recordFailure, type FailureSource } from "@/lib/services/failures";
import { failureReportSchema, firstIssue } from "@/lib/validation";

// POST /api/failures { outcome_report_id | followup_id, reason, note? }
// The Failure Atlas: the asker's optional "what went wrong?" on their own "didn't work" report or
// a check-in that said "stopped working". Only the asker (account or asker cookie), same-origin
// (middleware), rate limited, once per source.
export async function POST(req: Request) {
  const parsed = failureReportSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const source: FailureSource = parsed.data.outcome_report_id ? { outcomeReportId: parsed.data.outcome_report_id } : { followupId: parsed.data.followup_id! };

  const questionId = await failureSourceQuestionId(source);
  const question = questionId ? await getQuestion(questionId) : null;
  if (!question) return apiError(404, "not_found", "Report not found");
  const asker = await checkAsker(question);
  if (!asker.isAsker) return apiError(403, "forbidden", "Only the person who asked can say what went wrong");
  if (asker.userId && (await isSuspended(asker.userId))) return apiError(403, SUSPENDED_ERROR.code, SUSPENDED_ERROR.message);
  const key = asker.userId ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;
  const limited = await enforceLimit(WRITE_LIMITS.failureReason, key, "Too many reports this hour.");
  if (limited) return limited;

  const r = await recordFailure(source, parsed.data.reason, parsed.data.note);
  if (!r.ok) return refusal(r);
  return NextResponse.json({ id: r.id }, { status: 201, headers: { "Cache-Control": "no-store" } });
}
