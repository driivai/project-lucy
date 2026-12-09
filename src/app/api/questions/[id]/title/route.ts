import { NextResponse } from "next/server";
import { checkAsker } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { getQuestion } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import { editQuestionTitle } from "@/lib/services/questionDetails";
import { editTitleSchema, firstIssue } from "@/lib/validation";

// The asker (account or private asker cookie) edits the short title. Redacted like a new question;
// the previous title is kept in the private title log for moderators.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");
  const asker = await checkAsker(question);
  if (!asker.isAsker) return apiError(403, "forbidden", "Only the asker can edit the title");
  const key = asker.userId ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;
  const limited = await enforceLimit(WRITE_LIMITS.titleEdit, key, "Too many title edits this hour.");
  if (limited) return limited;
  const parsed = editTitleSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const r = await editQuestionTitle({ questionId: id, previousTitle: question.title, title: parsed.data.title, userId: asker.userId });
  if (!r.ok) return apiError(r.status, r.code, r.message);
  return NextResponse.json({ title: r.title, redactions: r.redactions });
}
