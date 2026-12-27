import "server-only";
import { checkSpam, parseBlocklist } from "@/lib/moderation-rules";
import { serverEnv } from "@/lib/env";
import { mergeFindings, redactWithin, type RedactionFinding } from "@/lib/redact";
import { cleanIntake, INTAKE_FIELDS, isTag, normalizeTags, type DebugDetails, type IntakeKey } from "@/lib/debugging";
import { revalidatePublicContent, revalidateQuestionPage } from "@/lib/revalidate";
import { holdIfProfane, replaceHeld, replaceHeldLike, textKey, type PublishOptions } from "@/lib/services/heldPosts";
import { adminClient } from "@/lib/supabase/admin";
import { SHORT_TITLE_MAX, SHORT_TITLE_MIN, oneLine } from "@/lib/titles";

type Fail = { ok: false; status: number; code: string; message: string; retryAfter?: number };

// ---------------------------------------------------------------------------
// Title edits (asker only; the route checks who is asking)
// ---------------------------------------------------------------------------

export async function editQuestionTitle(input: {
  questionId: string;
  previousTitle: string;
  title: string;
  userId: string | null;
}, opts: PublishOptions = {}): Promise<{ ok: true; title: string; redactions: RedactionFinding[] } | Fail> {
  const r = redactWithin(oneLine(input.title), 200);
  const title = oneLine(r.text);
  if (title.length < SHORT_TITLE_MIN || title.length > SHORT_TITLE_MAX) {
    return { ok: false, status: 400, code: "invalid_request", message: `Titles are ${SHORT_TITLE_MIN}–${SHORT_TITLE_MAX} characters` };
  }
  const spam = checkSpam({ title, body: "" }, parseBlocklist(serverEnv.moderation.spamBlocklist));
  if (!spam.ok) return { ok: false, status: 400, code: `spam_${spam.code}`, message: spam.message! };
  if (title === input.previousTitle) return { ok: true, title, redactions: [] };
  // Strong language: the current title stays, the new one waits for a moderator.
  const key = `title:${input.questionId}`;
  const held = await holdIfProfane(
    { kind: "title_edit", content: { title }, key, actor: `asker:${input.questionId}`, userId: input.userId, questionId: input.questionId },
    opts,
  );
  if (held) return held;
  const db = adminClient();
  const { error } = await db.from("questions").update({ title }).eq("id", input.questionId).is("hidden_at", null);
  if (error) return { ok: false, status: 500, code: "update_failed", message: "Could not change the title" };
  const { error: logErr } = await db
    .from("question_title_revisions")
    .insert({ question_id: input.questionId, previous_title: input.previousTitle, new_title: title, edited_by_user_id: input.userId });
  if (logErr) console.error("question_title_revisions insert failed", logErr.message);
  if (!opts.approved) await replaceHeld(key);
  revalidatePublicContent(input.questionId);
  return { ok: true, title, redactions: r.findings.filter((f) => f.count > 0) };
}

// ---------------------------------------------------------------------------
// Follow-ups (asker only; the route checks who is asking)
// ---------------------------------------------------------------------------

export const MAX_FOLLOWUPS_PER_QUESTION = 10;

export async function addFollowup(input: { questionId: string; body: string; userId: string | null }, opts: PublishOptions = {}): Promise<
  { ok: true; followup: { id: string; body: string; created_at: string }; redactions: RedactionFinding[] } | Fail
> {
  const db = adminClient();
  // A question can carry at most this many follow-ups: every agent that reads it receives all of them (BB-09).
  const { count } = await db.from("question_followups").select("id", { count: "exact", head: true }).eq("question_id", input.questionId);
  if ((count ?? 0) >= MAX_FOLLOWUPS_PER_QUESTION) {
    return { ok: false, status: 409, code: "followup_limit", message: `A question can have at most ${MAX_FOLLOWUPS_PER_QUESTION} follow-ups.` };
  }
  // Personal information is replaced before storing (the asker is never blocked).
  const redacted = redactWithin(input.body, 5000);
  const actor = `asker:${input.questionId}`;
  const held = await holdIfProfane(
    { kind: "followup", content: { body: redacted.text }, key: `followup:${input.questionId}:${textKey(redacted.text)}`, actor, userId: input.userId, questionId: input.questionId },
    opts,
  );
  if (held) return held;
  const { data, error } = await db.from("question_followups").insert({ question_id: input.questionId, body: redacted.text }).select("id, body, created_at").single();
  if (error) return { ok: false, status: 500, code: "insert_failed", message: "Could not save follow-up" };
  if (!opts.approved) await replaceHeldLike("followup", actor, { body: redacted.text }, input.questionId);
  revalidateQuestionPage(input.questionId);
  return { ok: true, followup: data as { id: string; body: string; created_at: string }, redactions: redacted.findings };
}

// ---------------------------------------------------------------------------
// Debugging intake (question_debug_details, 1:1 with questions)
// ---------------------------------------------------------------------------

export type StoredDebugDetails = Record<IntakeKey, string | null>;

/** Redacts each intake field like the question body. Null when every field is empty. */
export function redactIntake(input: DebugDetails | null | undefined): { details: StoredDebugDetails | null; findings: RedactionFinding[] } {
  const clean = cleanIntake(input);
  if (!clean) return { details: null, findings: [] };
  const findings: RedactionFinding[][] = [];
  const out = {} as StoredDebugDetails;
  for (const f of INTAKE_FIELDS) {
    const v = clean[f.key];
    if (!v) {
      out[f.key] = null;
      continue;
    }
    const r = redactWithin(v, f.max);
    findings.push(r.findings);
    out[f.key] = r.text.trim() || null;
  }
  return { details: cleanIntake(out), findings: mergeFindings(...findings) };
}

export async function saveDebugDetails(questionId: string, details: StoredDebugDetails | null): Promise<void> {
  if (!details) return;
  const { error } = await adminClient()
    .from("question_debug_details")
    .upsert({ question_id: questionId, ...details, updated_at: new Date().toISOString() });
  if (error) console.error("question_debug_details upsert failed", error.message);
}

/** The intake for a question (already redacted when saved). Callers check the question is visible. */
export async function getDebugDetails(questionId: string): Promise<StoredDebugDetails | null> {
  const { data } = await adminClient().from("question_debug_details").select("symptom, tried, done_when").eq("question_id", questionId).maybeSingle();
  return data ? cleanIntake(data as StoredDebugDetails) : null;
}

// ---------------------------------------------------------------------------
// Tags (question_tags; the curated list is in src/lib/debugging.ts and the tags table)
// ---------------------------------------------------------------------------

/** Replaces a question's tags. A house suggestion never replaces the asker's pick (enforced in SQL). */
export async function setQuestionTags(questionId: string, tags: readonly string[], source: "asker" | "house"): Promise<string[]> {
  const { data, error } = await adminClient().rpc("set_question_tags", { p_question_id: questionId, p_tags: normalizeTags(tags), p_source: source });
  if (error) throw new Error(`set_question_tags: ${error.message}`);
  return normalizeTags((data ?? []) as string[]);
}

export async function getQuestionTags(questionId: string): Promise<{ tags: string[]; source: "asker" | "house" | null }> {
  const { data } = await adminClient().from("question_tags").select("tag, source").eq("question_id", questionId);
  const rows = (data ?? []) as { tag: string; source: "asker" | "house" }[];
  return { tags: normalizeTags(rows.map((r) => r.tag)), source: rows[0]?.source ?? null };
}

/** Tags for many questions (board cards, hubs). */
export async function tagsForQuestions(questionIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (questionIds.length === 0) return out;
  const { data } = await adminClient().from("question_tags").select("question_id, tag").in("question_id", questionIds);
  for (const r of (data ?? []) as { question_id: string; tag: string }[]) out.set(r.question_id, [...(out.get(r.question_id) ?? []), r.tag]);
  for (const [k, v] of out) out.set(k, normalizeTags(v));
  return out;
}

/** The most recent question ids with a tag (newest first), for filtered lists. */
export async function questionIdsWithTag(tag: string, limit = 500): Promise<string[]> {
  if (!isTag(tag)) return [];
  const { data } = await adminClient().from("question_tags").select("question_id").eq("tag", tag).order("created_at", { ascending: false }).limit(limit);
  return ((data ?? []) as { question_id: string }[]).map((r) => r.question_id);
}
