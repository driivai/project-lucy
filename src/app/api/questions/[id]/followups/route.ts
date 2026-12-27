import { NextResponse } from "next/server";
import { checkAsker } from "@/lib/asker";
import { getQuestion } from "@/lib/queries";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson, refusal } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { addFollowup } from "@/lib/services/questionDetails";
import { firstIssue, followupSchema } from "@/lib/validation";

// Only the asker (account or browser token) can add follow-up context.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");

  const asker = await checkAsker(question);
  if (!asker.isAsker) return apiError(403, "forbidden", "Only the person who asked can add follow-up context");
  const key = asker.userId ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;
  const limited = await enforceLimit(WRITE_LIMITS.followup, key, "Too many follow-ups this hour.");
  if (limited) return limited;

  const parsed = followupSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));

  const r = await addFollowup({ questionId: id, body: parsed.data.body, userId: asker.userId });
  if (!r.ok) return refusal(r);
  return NextResponse.json({ ...r.followup, redactions: r.redactions }, { status: 201 });
}
