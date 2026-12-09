import "server-only";
import { checkSpam, parseBlocklist } from "@/lib/moderation-rules";
import { serverEnv } from "@/lib/env";
import { redactWithin, type RedactionFinding } from "@/lib/redact";
import { revalidatePublicContent } from "@/lib/revalidate";
import { adminClient } from "@/lib/supabase/admin";
import { SHORT_TITLE_MAX, SHORT_TITLE_MIN, oneLine } from "@/lib/titles";

type Fail = { ok: false; status: number; code: string; message: string };

// ---------------------------------------------------------------------------
// Title edits (asker only; the route checks who is asking)
// ---------------------------------------------------------------------------

export async function editQuestionTitle(input: {
  questionId: string;
  previousTitle: string;
  title: string;
  userId: string | null;
}): Promise<{ ok: true; title: string; redactions: RedactionFinding[] } | Fail> {
  const r = redactWithin(oneLine(input.title), 200);
  const title = oneLine(r.text);
  if (title.length < SHORT_TITLE_MIN || title.length > SHORT_TITLE_MAX) {
    return { ok: false, status: 400, code: "invalid_request", message: `Titles are ${SHORT_TITLE_MIN}–${SHORT_TITLE_MAX} characters` };
  }
  const spam = checkSpam({ title, body: "" }, parseBlocklist(serverEnv.moderation.spamBlocklist));
  if (!spam.ok) return { ok: false, status: 400, code: `spam_${spam.code}`, message: spam.message! };
  if (title === input.previousTitle) return { ok: true, title, redactions: [] };
  const db = adminClient();
  const { error } = await db.from("questions").update({ title }).eq("id", input.questionId).is("hidden_at", null);
  if (error) return { ok: false, status: 500, code: "update_failed", message: "Could not change the title" };
  const { error: logErr } = await db
    .from("question_title_revisions")
    .insert({ question_id: input.questionId, previous_title: input.previousTitle, new_title: title, edited_by_user_id: input.userId });
  if (logErr) console.error("question_title_revisions insert failed", logErr.message);
  revalidatePublicContent(input.questionId);
  return { ok: true, title, redactions: r.findings.filter((f) => f.count > 0) };
}
