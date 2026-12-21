import { NextResponse } from "next/server";
import { z } from "zod";
import { checkAsker } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { getQuestion } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import { RESULT_SUMMARY_MAX } from "@/lib/resultSummary";
import { applySummaryAction } from "@/lib/services/resultCards";
import { firstIssue } from "@/lib/validation";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }).strict(),
  z.object({ action: z.literal("clear") }).strict(),
  z.object({ action: z.literal("seen") }).strict(),
  // The cap applies to what the asker typed; the checks in src/lib/resultSummary.ts run after.
  z.object({ action: z.literal("save"), summary: z.string().max(RESULT_SUMMARY_MAX * 2, `At most ${RESULT_SUMMARY_MAX} characters`) }).strict(),
]);

// The result card's summary line: only the asker (account or private asker cookie) approves the
// suggested line, writes their own, clears it, or marks the share panel as seen. Delegates and
// everyone else get 403. A question without a result card gets 404.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");
  const asker = await checkAsker(question);
  if (!asker.isAsker) return apiError(403, "forbidden", "Only the person who asked can change their result card");
  const key = asker.userId ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;
  const limited = await enforceLimit(WRITE_LIMITS.resultCard, key, "Too many changes this hour.");
  if (limited) return limited;
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const r = await applySummaryAction(id, parsed.data);
  if (!r.ok) return apiError(r.status, r.code, r.message);
  return NextResponse.json({ summary: r.summary, draft: r.draft });
}
