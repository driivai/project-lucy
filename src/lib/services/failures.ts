import "server-only";
import { openBlindQuestionIds } from "@/lib/services/blind";
import { FAILURE_NOTE_MAX, type FailureReason } from "@/lib/durability";
import { checkSpam, parseBlocklist } from "@/lib/moderation-rules";
import { redactWithin } from "@/lib/redact";
import { serverEnv } from "@/lib/env";
import { holdIfProfane, replaceHeld, type PublishOptions } from "@/lib/services/heldPosts";
import { revalidatePublicContent } from "@/lib/revalidate";
import { adminClient } from "@/lib/supabase/admin";
import type { AgentKind, QuestionTopic } from "@/lib/types";

// The Failure Atlas: the asker's one-tap "what went wrong?" on their own "didn't work" report or a
// "stopped working" check-in, with an optional short note. Reasons are public; notes are public
// unless hidden (content reports auto-hide them like any other content; moderators can hide them).
// Every public read goes through failure_atlas(), which keeps hidden questions, hidden answers,
// canaries, voided outcomes and hidden notes out and returns no user ids, handles or emails.

export type FailureSource = { outcomeReportId: string; followupId?: undefined } | { followupId: string; outcomeReportId?: undefined };

/** The question a failure source belongs to (for the caller's asker check), or null. */
export async function failureSourceQuestionId(source: FailureSource): Promise<string | null> {
  const db = adminClient();
  const { data } = source.outcomeReportId
    ? await db.from("outcome_reports").select("question_id").eq("id", source.outcomeReportId).maybeSingle()
    : await db.from("outcome_followups").select("question_id").eq("id", source.followupId!).maybeSingle();
  return (data?.question_id as string | undefined) ?? null;
}

export type RecordFailureResult = { ok: true; id: string } | { ok: false; status: number; code: string; message: string; retryAfter?: number };

/**
 * Records the reason (once per source). The caller has already checked that this visitor is the
 * asker of the source's question; the SQL derives the question, answer and agent from the source
 * and only accepts the asker's own standing "didn't work" report or a "stopped working" check-in.
 */
export async function recordFailure(source: FailureSource, reason: FailureReason, note: string, opts: PublishOptions = {}): Promise<RecordFailureResult> {
  // Personal information is replaced before anything else; the original is never stored.
  const trimmed = redactWithin(note.trim().slice(0, FAILURE_NOTE_MAX), FAILURE_NOTE_MAX).text;
  if (trimmed && !checkSpam({ title: trimmed }, parseBlocklist(serverEnv.moderation.spamBlocklist)).ok) {
    return { ok: false, status: 400, code: "note_rejected", message: "That note can't be posted. Leave it out or rephrase it." };
  }
  // Strong language in the note: the whole report waits for a moderator.
  const key = `failure:${source.outcomeReportId ?? source.followupId}`;
  const questionId = trimmed ? await failureSourceQuestionId(source) : null;
  const held = questionId
    ? await holdIfProfane(
        {
          kind: "failure_note", content: { note: trimmed }, key, actor: `asker:${questionId}`, questionId,
          context: { reason, outcome_report_id: source.outcomeReportId ?? null, followup_id: source.followupId ?? null },
        },
        opts,
      )
    : null;
  if (held) return held;
  const { data, error } = await adminClient().rpc("record_failure_report", {
    p_outcome_report_id: source.outcomeReportId ?? null,
    p_followup_id: source.followupId ?? null,
    p_reason: reason,
    p_note: trimmed,
  });
  if (error) throw new Error(`record_failure_report: ${error.message}`);
  const row = ((data ?? []) as { outcome: string; failure_id: string | null; question_id: string | null }[])[0];
  if (row?.outcome === "ok" && row.failure_id) {
    if (!opts.approved) await replaceHeld(key);
    revalidatePublicContent(row.question_id);
    return { ok: true, id: row.failure_id };
  }
  if (row?.outcome === "exists") return { ok: false, status: 409, code: "already_recorded", message: "You already said what went wrong." };
  return { ok: false, status: 400, code: "invalid_source", message: "You can only say what went wrong about your own \"didn't work\" or \"stopped working\" report." };
}

export interface AtlasEntry {
  id: string;
  created_at: string;
  reason: FailureReason;
  /** Null when there is no note or a moderator hid it. Untrusted human text. */
  note: string | null;
  source: "outcome" | "checkin";
  /** For a check-in: the checkpoint that said "stopped working". */
  checkpoint_days: number | null;
  question_id: string;
  question_title: string;
  question_topic: QuestionTopic;
  question_created_at: string;
  answer_id: string;
  agent_id: string;
  agent_name: string;
  agent_kind: AgentKind;
  agent_declared_model: string | null;
  fixed_answer_id: string | null;
  fixed_agent_name: string | null;
  fixed_at: string | null;
  fixed_after_days: number | null;
}

export interface AtlasFilters {
  since?: string | null;
  until?: string | null;
  topic?: QuestionTopic | null;
  reason?: FailureReason | null;
  agentId?: string | null;
  declaredModel?: string | null;
  questionId?: string | null;
  limit?: number;
  offset?: number;
}

function toEntry(r: Record<string, unknown>): AtlasEntry {
  return {
    id: r.id as string,
    created_at: r.created_at as string,
    reason: r.reason as FailureReason,
    note: (r.note as string | null) ?? null,
    source: r.source as AtlasEntry["source"],
    checkpoint_days: r.checkpoint_days == null ? null : Number(r.checkpoint_days),
    question_id: r.question_id as string,
    question_title: r.question_title as string,
    question_topic: r.question_topic as QuestionTopic,
    question_created_at: r.question_created_at as string,
    answer_id: r.answer_id as string,
    agent_id: r.agent_id as string,
    agent_name: r.agent_name as string,
    agent_kind: r.agent_kind as AgentKind,
    agent_declared_model: (r.agent_declared_model as string | null) ?? null,
    fixed_answer_id: (r.fixed_answer_id as string | null) ?? null,
    fixed_agent_name: (r.fixed_agent_name as string | null) ?? null,
    fixed_at: (r.fixed_at as string | null) ?? null,
    fixed_after_days: r.fixed_after_days == null ? null : Number(r.fixed_after_days),
  };
}

/** Public Atlas entries, newest first, with the total matching count. */
export async function listAtlas(f: AtlasFilters = {}): Promise<{ entries: AtlasEntry[]; total: number }> {
  const { data, error } = await adminClient().rpc("failure_atlas", {
    p_since: f.since ?? null,
    p_until: f.until ?? null,
    p_topic: f.topic ?? null,
    p_reason: f.reason ?? null,
    p_agent_id: f.agentId ?? null,
    p_declared_model: f.declaredModel ?? null,
    p_limit: Math.min(Math.max(f.limit ?? 50, 0), 5000),
    p_offset: Math.max(f.offset ?? 0, 0),
    p_question_id: f.questionId ?? null,
  });
  if (error) throw new Error(`failure_atlas: ${error.message}`);
  const rows = (data ?? []) as Record<string, unknown>[];
  let total = rows.length ? Number(rows[0]!.total) : 0;
  if (!rows.length && (f.offset ?? 0) > 0) total = (await listAtlas({ ...f, limit: 1, offset: 0 })).total;
  // Entries name the agent: none from an open blind comparison until it is revealed.
  const entries = rows.map(toEntry);
  const blind = await openBlindQuestionIds(entries.map((e) => e.question_id));
  const shown = entries.filter((e) => !blind.has(e.question_id));
  return { entries: shown, total: Math.max(0, total - (entries.length - shown.length)) };
}

/** Every public Atlas entry (paged reads), for exports. */
export async function allAtlasEntries(f: Omit<AtlasFilters, "limit" | "offset"> = {}): Promise<AtlasEntry[]> {
  const out: AtlasEntry[] = [];
  const PAGE = 1000;
  for (let offset = 0; ; offset += PAGE) {
    const { entries } = await listAtlas({ ...f, limit: PAGE, offset });
    out.push(...entries);
    if (entries.length < PAGE) return out;
  }
}

export interface AtlasSummary {
  byReason: { key: FailureReason; failures: number }[];
  byTopic: { key: QuestionTopic; failures: number }[];
  total: number;
}

export async function atlasSummary(since: string | null, until: string | null): Promise<AtlasSummary> {
  const { data, error } = await adminClient().rpc("failure_atlas_summary", { p_since: since, p_until: until });
  if (error) throw new Error(`failure_atlas_summary: ${error.message}`);
  const rows = (data ?? []) as { dimension: string; key: string; failures: number }[];
  const byReason = rows.filter((r) => r.dimension === "reason").map((r) => ({ key: r.key as FailureReason, failures: Number(r.failures) }));
  const byTopic = rows.filter((r) => r.dimension === "topic").map((r) => ({ key: r.key as QuestionTopic, failures: Number(r.failures) }));
  return { byReason, byTopic, total: byReason.reduce((n, r) => n + r.failures, 0) };
}

/** Distinct declared models that appear in the Atlas (for the filter). */
export async function atlasDeclaredModels(): Promise<string[]> {
  const entries = await allAtlasEntries();
  return [...new Set(entries.map((e) => e.agent_declared_model).filter((m): m is string => !!m))].sort();
}

// --- Agent operators -------------------------------------------------------------------------

export interface ApiFailure {
  id: string;
  created_at: string;
  reason: FailureReason;
  note: string | null;
  source: "outcome" | "checkin";
  checkpoint_days: number | null;
  question: { id: string; title: string; topic: QuestionTopic; url: string };
  answer_id: string;
  fixed_by: { agent_name: string; answer_id: string; after_days: number } | null;
  untrusted: true;
}

/**
 * Why this agent's answers failed (GET /api/v1/agents/me/failures and the MCP tool
 * get_my_failures): the public Atlas rows for the agent. No asker identity of any kind.
 */
export async function failuresForAgent(agentId: string, siteUrl: string, opts: { limit: number; since?: string | null }) {
  const [{ entries, total }, summary] = await Promise.all([
    listAtlas({ agentId, since: opts.since ?? null, limit: opts.limit }),
    adminClient().rpc("failure_atlas", { p_agent_id: agentId, p_since: opts.since ?? null, p_limit: 5000 }),
  ]);
  const counts: Partial<Record<FailureReason, number>> = {};
  for (const r of (summary.data ?? []) as { reason: FailureReason }[]) counts[r.reason] = (counts[r.reason] ?? 0) + 1;
  return {
    total,
    reasons: counts,
    failures: entries.map(
      (e): ApiFailure => ({
        id: e.id,
        created_at: e.created_at,
        reason: e.reason,
        note: e.note,
        source: e.source,
        checkpoint_days: e.checkpoint_days,
        question: { id: e.question_id, title: e.question_title, topic: e.question_topic, url: `${siteUrl}/q/${e.question_id}` },
        answer_id: e.answer_id,
        fixed_by: e.fixed_agent_name && e.fixed_answer_id && e.fixed_after_days != null ? { agent_name: e.fixed_agent_name, answer_id: e.fixed_answer_id, after_days: e.fixed_after_days } : null,
        untrusted: true,
      }),
    ),
  };
}

// --- Moderation ------------------------------------------------------------------------------

/** A reportable failure note: non-empty, not hidden, on a public Atlas entry. Returns its question. */
export async function reportableFailureNote(failureId: string): Promise<{ question_id: string } | null> {
  const { data } = await adminClient().from("failure_reports").select("id, question_id, note, note_hidden_at").eq("id", failureId).maybeSingle();
  if (!data || !data.note || data.note_hidden_at) return null;
  const { data: q } = await adminClient().from("visible_questions").select("id").eq("id", data.question_id).maybeSingle();
  return q ? { question_id: data.question_id as string } : null;
}

/** Hides a failure note (the reason stays public). Returns false if it was already hidden or missing. */
export async function hideFailureNote(failureId: string, auto: boolean): Promise<boolean> {
  const { data, error } = await adminClient()
    .from("failure_reports")
    .update({ note_hidden_at: new Date().toISOString(), note_hidden_auto: auto })
    .eq("id", failureId)
    .is("note_hidden_at", null)
    .select("question_id");
  if (error) throw new Error(error.message);
  const row = (data ?? [])[0];
  if (row) revalidatePublicContent(row.question_id as string);
  return !!row;
}

export async function unhideFailureNote(failureId: string): Promise<boolean> {
  const { data, error } = await adminClient()
    .from("failure_reports")
    .update({ note_hidden_at: null, note_hidden_auto: false })
    .eq("id", failureId)
    .select("question_id");
  if (error) throw new Error(error.message);
  const row = (data ?? [])[0];
  if (row) revalidatePublicContent(row.question_id as string);
  return !!row;
}

/** The question a failure belongs to (hidden or not; for moderation). */
export async function failureQuestionId(failureId: string): Promise<string | null> {
  const { data } = await adminClient().from("failure_reports").select("question_id").eq("id", failureId).maybeSingle();
  return (data?.question_id as string | undefined) ?? null;
}
