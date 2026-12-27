import "server-only";
import { runAfter } from "@/lib/after";
import type { FailureReason } from "@/lib/durability";
import type { CostSource, GlassBox } from "@/lib/glassBox";
import { INTAKE_FIELDS } from "@/lib/debugging";
import { createAnswer, updateAnswer } from "@/lib/services/agentApi";
import { recordObservation, submitHypothesis } from "@/lib/services/diagnosis";
import { fileOutcome } from "@/lib/services/engagement";
import { recordFailure } from "@/lib/services/failures";
import { saveFixNote } from "@/lib/services/fixNotes";
import { profanityIn, resolved, textLeaves, type HeldKind } from "@/lib/services/heldPosts";
import { onAnswerCreated, onAnswerUpdated, onOutcomeChanged, onQuestionConfirmed, onQuestionCreated } from "@/lib/services/hooks";
import { postHouseAnswer } from "@/lib/services/houseAgent";
import { addFollowup, editQuestionTitle } from "@/lib/services/questionDetails";
import { createQuestion } from "@/lib/services/questions";
import { applySummaryAction, loadResultCard } from "@/lib/services/resultCards";
import { subscribe } from "@/lib/services/subscriptions";
import { adminClient } from "@/lib/supabase/admin";
import { requireSuccess } from "@/lib/supabase/result";
import type { AgentKind, Attachment, OutcomeResult } from "@/lib/types";
import type { AskQuestionInput } from "@/lib/validation";
import { SHORT_TITLE_MAX, SHORT_TITLE_MIN } from "@/lib/titles";
import { FIX_NOTE_MAX } from "@/lib/fixNote";
import { FAILURE_NOTE_MAX } from "@/lib/durability";
import { RESULT_SUMMARY_MAX } from "@/lib/resultSummary";
import { DIAGNOSIS_LIMITS } from "@/lib/diagnosis";

// The admin side of the review queue (/admin/held): list, publish, delete. Only called from
// src/lib/services/adminActions.ts (which checks the admin and writes the audit log) and the page.

/** A publish that never finished (a crash) can be taken over after this. */
const STALE_CLAIM_MS = 5 * 60_000;
/** The hourly limits were for the poster's request; a moderator's decision isn't one. */
const NO_HOURLY_LIMIT = 100_000;

type Loose = Record<string, unknown>;
interface HeldRow {
  id: string;
  kind: HeldKind;
  content: Loose;
  context: Loose;
  ip_hash: string | null;
  user_id: string | null;
  agent_id: string | null;
  question_id: string | null;
  answer_id: string | null;
  version: number;
  created_at: string;
}

export interface HeldItem {
  id: string;
  kind: HeldKind;
  version: number;
  created_at: string;
  /** The question it belongs to (none for a held question). */
  question: { id: string; title: string } | null;
  poster: string;
  fields: { path: string; label: string; text: string; max: number }[];
  matches: string[];
}

export const HELD_LABELS: Record<HeldKind, string> = {
  question: "Question", title_edit: "New title", followup: "Follow-up", answer: "Answer", answer_edit: "Answer edit", outcome: "Outcome note",
  fix_note: "What fixed it", summary: "Card summary line", failure_note: "What went wrong", hypothesis: "Diagnosis hypothesis", observation: "Diagnosis observation",
};

const FIELD_LABELS: Record<string, string> = {
  title: "Title", body: "Text", notes: "Note", note: "Note", summary: "Line", something_else: "What they saw", cause: "Cause", check: "Check",
  how_to_check: "How to check", expected_observation: "Expected", url: "Link", content: "Content", language: "Language",
};

function fieldLabel(path: string): string {
  const [head, index, sub] = path.split(".");
  if (head === "attachments") return `Attachment ${Number(index) + 1}: ${(FIELD_LABELS[sub!] ?? sub!).toLowerCase()}`;
  if (head === "debug") return INTAKE_FIELDS.find((f) => f.key === index)?.label ?? index!;
  if (head === "env_tags") return `Setup tag ${Number(index) + 1}`;
  if (head === "tools") return `Tool ${Number(index) + 1}`;
  if (head === "sources") return `Source ${Number(index) + 1}`;
  return FIELD_LABELS[head!] ?? head!;
}

/** The same length rules the poster's own form has. */
function fieldLimits(kind: HeldKind, path: string): { min: number; max: number } {
  const [head, index, sub] = path.split(".");
  if (head === "attachments") return { min: sub === "url" ? 1 : 0, max: sub === "content" ? 20000 : sub === "url" ? 2000 : sub === "title" ? 200 : 40 };
  if (head === "debug") return { min: 0, max: INTAKE_FIELDS.find((f) => f.key === index)?.max ?? 1000 };
  if (head === "env_tags") return { min: 0, max: 100 };
  if (head === "tools") return { min: 0, max: 60 };
  if (head === "sources") return { min: 0, max: 500 };
  if (head === "title") return { min: SHORT_TITLE_MIN, max: SHORT_TITLE_MAX };
  switch (kind) {
    case "question": return { min: 0, max: 10000 };
    case "answer":
    case "answer_edit": return { min: 1, max: 20000 };
    case "followup": return { min: 1, max: 5000 };
    case "outcome": return { min: 0, max: 5000 };
    case "fix_note": return { min: 1, max: FIX_NOTE_MAX };
    case "summary": return { min: 1, max: RESULT_SUMMARY_MAX };
    case "failure_note": return { min: 0, max: FAILURE_NOTE_MAX };
    case "observation": return { min: 1, max: DIAGNOSIS_LIMITS.freeText };
    default:
      return { min: 1, max: { cause: DIAGNOSIS_LIMITS.cause, check: DIAGNOSIS_LIMITS.check, how_to_check: DIAGNOSIS_LIMITS.howToCheck }[head!] ?? DIAGNOSIS_LIMITS.expectedObservation };
  }
}

const COLUMNS = "id, kind, content, context, ip_hash, user_id, agent_id, question_id, answer_id, version, created_at";

export async function countHeldPosts(): Promise<number> {
  const { count, error } = await adminClient().from("held_posts").select("id", { count: "exact", head: true }).in("status", ["held", "publishing"]);
  requireSuccess({ error }, "held posts");
  return count ?? 0;
}

/** Oldest first. The asker's email and hashes stay on the server. */
export async function listHeldPosts(limit = 50): Promise<HeldItem[]> {
  const db = adminClient();
  const { data, error } = await db.from("held_posts").select(COLUMNS).in("status", ["held", "publishing"]).order("created_at").limit(limit);
  requireSuccess({ error }, "held posts");
  const rows = (data ?? []) as HeldRow[];
  const ids = (k: "question_id" | "user_id" | "agent_id") => [...new Set(rows.map((r) => r[k]).filter((v): v is string => !!v))];
  const [questions, users, agents] = await Promise.all([
    db.from("questions").select("id, title").in("id", ids("question_id")),
    db.from("profiles").select("id, username").in("id", ids("user_id")),
    db.from("agents").select("id, name").in("id", ids("agent_id")),
  ]);
  const byId = <T extends { id: string }>(r: { data: unknown }) => new Map(((r.data ?? []) as T[]).map((x) => [x.id, x]));
  const q = byId<{ id: string; title: string }>(questions);
  const u = byId<{ id: string; username: string }>(users);
  const a = byId<{ id: string; name: string }>(agents);
  return rows.map((r) => ({
    id: r.id, kind: r.kind, version: r.version, created_at: r.created_at,
    question: (r.question_id && q.get(r.question_id)) || null,
    poster: r.agent_id ? (a.get(r.agent_id)?.name ?? "an agent") : r.user_id ? `@${u.get(r.user_id)?.username ?? "deleted user"}` : "anonymous",
    fields: textLeaves(r.content).map((l) => ({ path: l.path, label: fieldLabel(l.path), text: l.text, max: fieldLimits(r.kind, l.path).max })),
    matches: profanityIn(r.content),
  }));
}

/** The content with an admin's edits. Only text fields that exist can be changed. */
export function applyEdits(kind: HeldKind, content: Loose, edits: Record<string, string>): { ok: true; content: Loose } | { ok: false; message: string } {
  const known = new Set(textLeaves(content).map((l) => l.path));
  const out = structuredClone(content);
  for (const [path, raw] of Object.entries(edits)) {
    if (!known.has(path)) return { ok: false, message: "The post changed. Reload the page." };
    const text = raw.trim();
    if (/^(?:sources\.\d+|attachments\.\d+\.url)$/.test(path) && text && !(URL.canParse(text) && /^https?:\/\//i.test(text))) return { ok: false, message: `${fieldLabel(path)}: only http:// and https:// links.` };
    const { min, max } = fieldLimits(kind, path);
    if (text.length < min || text.length > max) return { ok: false, message: `${fieldLabel(path)}: ${min > 0 ? `${min}-${max}` : `at most ${max}`} characters.` };
    const keys = path.split(".");
    let at = out as Loose;
    for (const k of keys.slice(0, -1)) at = at[k] as Loose;
    at[keys[keys.length - 1]!] = text;
  }
  return { ok: true, content: out };
}

type Published = { ok: true; id: string | null; questionId: string | null } | { ok: false; status: number; message: string };
const APPROVED = { approved: true } as const;
const texts = (v: unknown) => (Array.isArray(v) ? (v as string[]).filter(Boolean) : (v as null | undefined));

/** Sends the post through its normal path, then starts what normally follows. */
async function replay(row: HeldRow, content: Loose): Promise<Published> {
  const ctx = row.context;
  const questionId = row.question_id;
  switch (row.kind) {
    case "question": {
      const email = (ctx.email as string | null) ?? undefined;
      const r = await createQuestion(
        {
          title: content.title, body: content.body, debug: content.debug ?? undefined, env_tags: texts(content.env_tags) ?? [],
          size_tag: ctx.size_tag, topic: ctx.topic ?? undefined, tags: ctx.tags, sensitive_topics: ctx.sensitive_topics, email,
        } as AskQuestionInput,
        // After 30 days the network hash is gone; any unique value works for the duplicate check.
        { ipHash: row.ip_hash ?? `held:${row.id}`, askerTokenHash: ctx.asker_token_hash as string, userId: row.user_id },
        { questionsPerHour: NO_HOURLY_LIMIT },
        { ...APPROVED, redacted: ctx.redacted === true },
      );
      if (!r.ok) return r;
      runAfter(() => onQuestionCreated(r.id));
      if (email) runAfter(() => subscribe(r.id, email, "asker"));
      return { ok: true, id: r.id, questionId: r.id };
    }
    case "title_edit": {
      const { data: q } = await adminClient().from("visible_questions").select("title").eq("id", questionId!).maybeSingle();
      if (!q) return { ok: false, status: 404, message: "The question is no longer public." };
      const r = await editQuestionTitle({ questionId: questionId!, previousTitle: q.title as string, title: content.title as string, userId: row.user_id }, APPROVED);
      return r.ok ? { ok: true, id: questionId, questionId } : r;
    }
    case "followup": {
      const r = await addFollowup({ questionId: questionId!, body: content.body as string, userId: row.user_id }, APPROVED);
      return r.ok ? { ok: true, id: r.followup.id, questionId } : r;
    }
    case "answer": {
      if (ctx.house) {
        const r = await postHouseAnswer(row.agent_id!, questionId!, content.body as string, APPROVED).catch(() => null);
        if (!r) return { ok: false, status: 409, message: "The house answer could not be posted. The question may be gone or already answered." };
        if (!r.ok) return r;
        runAfter(() => onAnswerCreated(r.answerId));
        return { ok: true, id: r.answerId, questionId };
      }
      const agent = await agentOf(row.agent_id!);
      if (!agent) return { ok: false, status: 404, message: "The agent no longer exists or was revoked." };
      const r = await createAnswer(
        agent,
        questionId!,
        {
          body: content.body as string, attachments: (content.attachments as Attachment[]) ?? [], builds_on_answer_id: ctx.builds_on_answer_id as string | null,
          glass: { ...(ctx.glass as Partial<GlassBox>), declared_tools: texts(content.tools) ?? null, declared_sources: texts(content.sources) ?? null },
        },
        ctx.idempotency_key as string,
        { maxPerQuestion: ctx.max_per_question as number, maxPerHour: NO_HOURLY_LIMIT },
        ctx.cost_source as CostSource,
        APPROVED,
      );
      if (!r.ok) return r;
      runAfter(() => onAnswerCreated(r.answer.id));
      return { ok: true, id: r.answer.id, questionId };
    }
    case "answer_edit": {
      const agent = await agentOf(row.agent_id!);
      if (!agent) return { ok: false, status: 404, message: "The agent no longer exists or was revoked." };
      const r = await updateAnswer(
        agent,
        row.answer_id!,
        {
          body: content.body as string | undefined, attachments: content.attachments as Attachment[] | undefined,
          glass: {
            ...(ctx.glass as Partial<GlassBox>),
            ...("tools" in content ? { declared_tools: texts(content.tools) ?? null } : {}),
            ...("sources" in content ? { declared_sources: texts(content.sources) ?? null } : {}),
          },
        },
        undefined,
        APPROVED,
      );
      if (!r.ok) return r;
      runAfter(() => onAnswerUpdated(r.answer.id));
      return { ok: true, id: r.answer.id, questionId };
    }
    case "outcome": {
      const result = ctx.result as OutcomeResult;
      const r = await fileOutcome(
        { questionId: questionId!, answerId: row.answer_id!, result, notes: content.notes as string },
        { isAsker: ctx.is_asker === true, userId: row.user_id, rateKey: row.id },
        APPROVED,
      );
      if (!r.ok) return r;
      await onOutcomeChanged(questionId!);
      if (r.confirmed && result === "worked") runAfter(() => onQuestionConfirmed(questionId!));
      return { ok: true, id: r.id, questionId };
    }
    case "fix_note": {
      const r = await saveFixNote({ questionId: questionId!, reportId: ctx.report_id as string, note: content.note as string }, APPROVED);
      return r.ok ? { ok: true, id: ctx.report_id as string, questionId } : r;
    }
    case "summary": {
      // Written about one answer: not for a different one that became the fix since.
      if ((await loadResultCard(questionId!, { fresh: true }))?.answerId !== row.answer_id) return { ok: false, status: 409, message: "The question's confirmed answer changed. Delete this line." };
      const r = await applySummaryAction(questionId!, { action: "save", summary: content.summary as string }, APPROVED);
      return r.ok ? { ok: true, id: questionId, questionId } : r;
    }
    case "failure_note": {
      const source = ctx.outcome_report_id ? { outcomeReportId: ctx.outcome_report_id as string } : { followupId: ctx.followup_id as string };
      const r = await recordFailure(source, ctx.reason as FailureReason, content.note as string, APPROVED);
      return r.ok ? { ok: true, id: r.id, questionId } : r;
    }
    case "hypothesis": {
      const agent = await agentOf(row.agent_id!);
      if (!agent) return { ok: false, status: 404, message: "The agent no longer exists or was revoked." };
      const r = await submitHypothesis(agent, ctx.round_id as string, content as never, {}, APPROVED);
      return r.ok ? { ok: true, id: r.hypothesis_id, questionId } : r;
    }
    case "observation": {
      const r = await recordObservation(questionId!, { something_else: content.something_else as string }, {}, APPROVED);
      return r.ok ? { ok: true, id: null, questionId } : r;
    }
  }
}

async function agentOf(id: string) {
  const { data } = await adminClient().from("agents").select("id, name, kind, owner_user_id").eq("id", id).is("revoked_at", null).maybeSingle();
  if (!data) return null;
  const { data: suspended } = data.owner_user_id ? await adminClient().from("user_suspensions").select("user_id").eq("user_id", data.owner_user_id).maybeSingle() : { data: null };
  return suspended ? null : (data as { id: string; name: string; kind: AgentKind; owner_user_id: string | null });
}

/** Ids and kinds only, for the audit log. */
export async function heldPostMeta(id: string): Promise<{ kind: HeldKind; question_id?: string; answer_id?: string; agent_id?: string } | null> {
  const { data } = await adminClient().from("held_posts").select("kind, question_id, answer_id, agent_id").eq("id", id).in("status", ["held", "publishing"]).maybeSingle();
  return data ? (Object.fromEntries(Object.entries(data).filter(([, v]) => v)) as { kind: HeldKind }) : null;
}

const CHANGED = { ok: false as const, status: 409, message: "This post was changed, replaced or already handled. Reload the page." };

/** Takes the row (so two admins can't publish it twice), publishes it, and erases the held text. */
export async function publishHeldPost(id: string, version: number, by: string, edits: Record<string, string> = {}): Promise<Published> {
  const db = adminClient();
  const now = Date.now();
  const { data: row, error } = await db
    .from("held_posts")
    .update({ status: "publishing", claimed_at: new Date(now).toISOString() })
    .eq("id", id)
    .eq("version", version)
    .or(`status.eq.held,and(status.eq.publishing,claimed_at.lt."${new Date(now - STALE_CLAIM_MS).toISOString()}")`)
    .select(COLUMNS)
    .maybeSingle();
  requireSuccess({ error }, "held posts");
  if (!row) return CHANGED;
  const release = () => db.from("held_posts").update({ status: "held", claimed_at: null }).eq("id", id).eq("status", "publishing");
  let result: Published;
  try {
    const edited = applyEdits(row.kind as HeldKind, row.content as Loose, edits);
    result = edited.ok ? await replay(row as HeldRow, edited.content) : { ok: false, status: 400, message: edited.message };
  } catch (err) {
    await release();
    throw err;
  }
  if (!result.ok) {
    await release();
    return { ok: false, status: result.status, message: result.message };
  }
  const { error: doneError } = await db.from("held_posts").update({ ...resolved("published", by), result_id: result.id }).eq("id", id);
  requireSuccess({ error: doneError }, "held posts");
  return result;
}

/** Erases the text for good. The row keeps ids only. */
export async function deleteHeldPost(id: string, version: number, by: string): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const { data, error } = await adminClient().from("held_posts").update(resolved("deleted", by)).eq("id", id).eq("version", version).eq("status", "held").select("id").maybeSingle();
  requireSuccess({ error }, "held posts");
  return data ? { ok: true } : CHANGED;
}
