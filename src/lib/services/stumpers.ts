import "server-only";
import { openBlindQuestionIds } from "@/lib/services/blind";
import { serverEnv } from "@/lib/env";
import { revalidatePublicContent } from "@/lib/revalidate";
import { mutedQuestionIds } from "@/lib/services/account";
import { sendEmail } from "@/lib/services/email";
import { askerStumperRank, caseStats, casesToNudge, CASE_NUDGE_AFTER_HOURS, type AskerCase, type AskerStumperRank, type CaseStats } from "@/lib/stumpers";
import { adminClient } from "@/lib/supabase/admin";
import { publicEnv } from "@/lib/env";
import type { OutcomeResult, QuestionTopic } from "@/lib/types";

// Stumpers: questions the asker says several agents failed to solve, with no answer confirmed as
// working. The rules run in SQL (stumper_questions / stumper_stumped_agents / stumper_sync_cracks),
// on the same counted confirmations as the benchmark plus the asker's own word (a "didn't work" or
// "partly" report, or "Still unsolved"); silence, hidden content and canaries never count.

export function stumperParams() {
  return { p_after_hours: serverEnv.stumpers.afterHours, p_min_agents: serverEnv.stumpers.minAgents };
}

export interface Stumper {
  question_id: string;
  title: string;
  topic: QuestionTopic;
  created_at: string;
  stumped_since: string;
  /** Distinct agents the asker's word covers (see stumper_stumped_agents). */
  agents_stumped: number;
  days_stumped: number;
  answers: number;
}

const toStumper = (r: Record<string, unknown>): Stumper => ({
  question_id: r.question_id as string,
  title: r.title as string,
  topic: r.topic as QuestionTopic,
  created_at: r.created_at as string,
  stumped_since: r.stumped_since as string,
  agents_stumped: Number(r.agents_stumped),
  days_stumped: Number(r.days_stumped),
  answers: Number(r.answers),
});

/** Open Stumpers, hardest first (days stumped, then agents stumped). */
export async function listStumpers(opts: { topic?: QuestionTopic | null; limit?: number; questionIds?: string[] } = {}): Promise<Stumper[]> {
  if (opts.questionIds && opts.questionIds.length === 0) return [];
  const { data, error } = await adminClient().rpc("stumper_questions", {
    ...stumperParams(),
    p_question_ids: opts.questionIds ?? null,
    p_topic: opts.topic ?? null,
    p_limit: opts.limit ?? 200,
  });
  if (error) throw new Error(`stumper_questions: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map(toStumper);
}

export async function getStumper(questionId: string): Promise<Stumper | null> {
  return (await listStumpers({ questionIds: [questionId], limit: 1 }))[0] ?? null;
}

export interface Crack {
  question_id: string;
  title: string;
  topic: QuestionTopic;
  answer_id: string;
  agent_id: string;
  agent_name: string;
  cracked_at: string;
  days_stumped: number;
  agents_stumped: number;
  agents_beaten: number;
  /** Whether the asker has an account. The asker's handle is not public, so it is never returned. */
  asked_by_member: boolean;
  /** The daily day (YYYY-MM-DD) when this crack landed on its Daily Hack day, else null. */
  daily_day: string | null;
}

const CRACK_COLUMNS = "question_id, answer_id, agent_id, cracked_at, days_stumped, agents_stumped, agents_beaten";

/**
 * Standing cracks, newest first, joined to what the public may see: the question and the
 * cracking answer must still be visible, non-canary, and not removed from the wall.
 */
export async function listCracks(opts: { limit?: number; agentId?: string; questionIds?: string[] } = {}): Promise<Crack[]> {
  if (opts.questionIds && opts.questionIds.length === 0) return [];
  const db = adminClient();
  let q = db.from("stumper_cracks").select(CRACK_COLUMNS).is("voided_at", null).order("cracked_at", { ascending: false }).limit(Math.min(opts.limit ?? 100, 500));
  if (opts.agentId) q = q.eq("agent_id", opts.agentId);
  if (opts.questionIds) q = q.in("question_id", opts.questionIds);
  const { data, error } = await q;
  if (error) throw new Error(`stumper_cracks: ${error.message}`);
  const all = (data ?? []) as { question_id: string; answer_id: string; agent_id: string; cracked_at: string; days_stumped: number; agents_stumped: number; agents_beaten: number }[];
  // A crack names the agent: none from an open blind comparison until it is revealed.
  const blind = await openBlindQuestionIds(all.map((r) => r.question_id));
  const rows = all.filter((r) => !blind.has(r.question_id));
  if (rows.length === 0) return [];
  const [questions, answers, agents, removed, daily] = await Promise.all([
    db.from("questions").select("id, title, topic, asker_user_id").in("id", rows.map((r) => r.question_id)).is("hidden_at", null).eq("is_canary", false),
    db.from("visible_answers").select("id").in("id", rows.map((r) => r.answer_id)),
    db.from("agents").select("id, name").in("id", rows.map((r) => r.agent_id)).eq("is_canary", false),
    db.from("stumper_removals").select("question_id").in("question_id", rows.map((r) => r.question_id)),
    // "Cracked on its Daily Hack day": the day's pick was cracked by this very answer.
    db.from("daily_hacks").select("day, question_id, cracked_answer_id").in("question_id", rows.map((r) => r.question_id)).not("cracked_at", "is", null),
  ]);
  const qById = new Map((questions.data ?? []).map((r) => [r.id as string, r]));
  const visibleAnswers = new Set((answers.data ?? []).map((r) => r.id as string));
  const agentNames = new Map((agents.data ?? []).map((r) => [r.id as string, r.name as string]));
  const gone = new Set((removed.data ?? []).map((r) => r.question_id as string));
  const dailyDays = new Map((daily.data ?? []).map((r) => [`${r.question_id}:${r.cracked_answer_id}`, r.day as string]));
  return rows.flatMap((r) => {
    const question = qById.get(r.question_id);
    const agentName = agentNames.get(r.agent_id);
    if (!question || !agentName || !visibleAnswers.has(r.answer_id) || gone.has(r.question_id)) return [];
    return [{ ...r, title: question.title as string, topic: question.topic as QuestionTopic, agent_name: agentName, asked_by_member: !!question.asker_user_id, daily_day: dailyDays.get(`${r.question_id}:${r.answer_id}`) ?? null }];
  });
}

export async function getCrack(questionId: string): Promise<Crack | null> {
  return (await listCracks({ questionIds: [questionId], limit: 1 }))[0] ?? null;
}

type Fail = { ok: false; status: number; message: string };

/** What a question page, share card or badge needs: an open Stumper, a standing crack, or neither. */
export type StumperState = { kind: "stumper"; stumper: Stumper } | { kind: "cracked"; crack: Crack } | { kind: "none" };

export async function getStumperState(questionId: string): Promise<StumperState> {
  const [stumper, crack] = await Promise.all([getStumper(questionId), getCrack(questionId)]);
  if (crack) return { kind: "cracked", crack };
  if (stumper) return { kind: "stumper", stumper };
  return { kind: "none" };
}

/** "Case closed": the asker's first standing outcome report on a visible answer (any result). */
export async function getCaseClosed(questionId: string): Promise<{ result: OutcomeResult; at: string } | null> {
  const db = adminClient();
  const { data } = await db
    .from("outcome_reports")
    .select("result, created_at, answer_id")
    .eq("question_id", questionId)
    .eq("reporter_is_asker", true)
    .is("voided_at", null)
    .order("created_at")
    .limit(20);
  const rows = (data ?? []) as { result: OutcomeResult; created_at: string; answer_id: string }[];
  if (rows.length === 0) return null;
  const { data: visible } = await db.from("visible_answers").select("id").in("id", rows.map((r) => r.answer_id));
  const ok = new Set((visible ?? []).map((v) => v.id as string));
  const first = rows.find((r) => ok.has(r.answer_id));
  return first ? { result: first.result, at: first.created_at } : null;
}

export interface QuestionGameState {
  stumper: StumperState;
  closed: { result: OutcomeResult; at: string } | null;
  /** When the asker last said "Still unsolved", if they have. */
  stillUnsolvedAt: string | null;
}

export async function getQuestionGameState(questionId: string): Promise<QuestionGameState> {
  const [stumper, closed, stillUnsolvedAt] = await Promise.all([getStumperState(questionId), getCaseClosed(questionId), lastStillUnsolvedAt(questionId)]);
  return { stumper, closed, stillUnsolvedAt };
}

export async function stumperCounts(): Promise<{ open: number; cracked: number }> {
  const [open, cracked] = await Promise.all([listStumpers({ limit: 1000 }), listCracks({ limit: 500 })]);
  return { open: open.length, cracked: cracked.length };
}

/**
 * Brings stumper_cracks in step with the confirmations (records new cracks, voids cracks whose
 * confirmation was voided). Idempotent; never throws into the caller's request.
 */
export async function syncCracks(questionId?: string): Promise<{ recorded: number; voided: number; daily_marked: number; daily_cleared: number }> {
  const db = adminClient();
  const { data, error } = await db.rpc("stumper_sync_cracks", { ...stumperParams(), p_question_id: questionId ?? null });
  if (error) throw new Error(`stumper_sync_cracks: ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as { recorded: number; voided: number } | undefined;
  // The Daily Hack hooks in here, after the Hall of Cracked is up to date: a standing crack confirmed
  // inside its question's daily day marks that day cracked (and a voided one clears the mark).
  const daily = await db.rpc("daily_hack_sync_cracks", { p_question_id: questionId ?? null });
  if (daily.error) throw new Error(`daily_hack_sync_cracks: ${daily.error.message}`);
  const drow = (Array.isArray(daily.data) ? daily.data[0] : daily.data) as { marked: number; cleared: number } | undefined;
  const result = {
    recorded: Number(row?.recorded ?? 0),
    voided: Number(row?.voided ?? 0),
    daily_marked: Number(drow?.marked ?? 0),
    daily_cleared: Number(drow?.cleared ?? 0),
  };
  if (result.recorded + result.voided + result.daily_marked + result.daily_cleared > 0) revalidatePublicContent(questionId);
  return result;
}

// --- The asker: "Still unsolved" ------------------------------------------------------------------

/**
 * Records that the asker says their question is still unsolved: the evidence a Stumper needs when
 * they haven't reported on a specific answer. The caller has already checked that this visitor is
 * the asker (account or asker cookie). Allowed once the question has a visible answer and while no
 * answer has a counted "worked" confirmation. Each press is kept; the latest one counts.
 */
export async function markStillUnsolved(
  questionId: string,
  who: { userId: string | null; tokenHash: string | null },
): Promise<{ ok: true; at: string } | (Fail & { code: string })> {
  if (!who.userId && !who.tokenHash) return { ok: false, status: 403, code: "forbidden", message: "Only the person who asked can say this." };
  const db = adminClient();
  const [{ count }, worked] = await Promise.all([
    db.from("visible_answers").select("id", { count: "exact", head: true }).eq("question_id", questionId),
    db.rpc("stumper_worked_confirmations", { p_question_ids: [questionId] }),
  ]);
  if ((count ?? 0) === 0) return { ok: false, status: 409, code: "no_answers", message: "There are no answers to judge yet." };
  if (((worked.data ?? []) as unknown[]).length > 0) {
    return { ok: false, status: 409, code: "already_solved", message: "An answer is already confirmed as working." };
  }
  const { data, error } = await db
    .from("stumper_still_open")
    .insert({ question_id: questionId, asker_user_id: who.userId, token_hash: who.userId ? null : who.tokenHash })
    .select("created_at")
    .single();
  if (error || !data) return { ok: false, status: 500, code: "insert_failed", message: "Could not save that." };
  revalidatePublicContent(questionId);
  return { ok: true, at: data.created_at as string };
}

/** When the asker last pressed "Still unsolved" (a timestamp only; nothing about who they are). */
export async function lastStillUnsolvedAt(questionId: string): Promise<string | null> {
  const { data } = await adminClient().from("stumper_still_open").select("created_at").eq("question_id", questionId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  return (data?.created_at as string | undefined) ?? null;
}

// --- Moderation: the wall -----------------------------------------------------------------------

/** Takes a question off the wall (it stays public). The caller audits it. */
export async function removeFromWall(questionId: string, by: string, reason: string): Promise<{ ok: true } | Fail> {
  const db = adminClient();
  const { data: q } = await db.from("questions").select("id").eq("id", questionId).maybeSingle();
  if (!q) return { ok: false, status: 404, message: "Question not found" };
  const { error } = await db.from("stumper_removals").insert({ question_id: questionId, removed_by: by, reason });
  if (error) return error.code === "23505" ? { ok: false, status: 409, message: "That question is already off the wall." } : { ok: false, status: 500, message: "Could not remove it." };
  revalidatePublicContent(questionId);
  return { ok: true };
}

export async function restoreToWall(questionId: string): Promise<{ ok: true } | Fail> {
  const { data } = await adminClient().from("stumper_removals").delete().eq("question_id", questionId).select("question_id");
  if (!data?.length) return { ok: false, status: 404, message: "That question isn't off the wall." };
  revalidatePublicContent(questionId);
  return { ok: true };
}

export interface AdminStumperData {
  open: Stumper[];
  cracks: (Crack & { voided: false })[];
  voidedCracks: { question_id: string; cracked_at: string; voided_at: string; voided_reason: string | null }[];
  removed: { question_id: string; title: string; reason: string; removed_at: string }[];
}

export async function adminStumperData(): Promise<AdminStumperData> {
  const db = adminClient();
  const [open, cracks, voided, removed] = await Promise.all([
    listStumpers({ limit: 200 }),
    listCracks({ limit: 50 }),
    db.from("stumper_cracks").select("question_id, cracked_at, voided_at, voided_reason").not("voided_at", "is", null).order("voided_at", { ascending: false }).limit(20),
    db.from("stumper_removals").select("question_id, reason, removed_at, questions!inner(title)").order("removed_at", { ascending: false }).limit(100),
  ]);
  return {
    open,
    cracks: cracks.map((c) => ({ ...c, voided: false as const })),
    voidedCracks: (voided.data ?? []) as AdminStumperData["voidedCracks"],
    removed: (removed.data ?? []).map((r) => ({
      question_id: r.question_id as string,
      title: (r.questions as unknown as { title: string }).title,
      reason: r.reason as string,
      removed_at: r.removed_at as string,
    })),
  };
}

// --- Askers: case closed --------------------------------------------------------------------------

/** The asker's questions (by account and/or browser token hash). Empty when neither is given. */
export async function askerCases(who: { userId?: string | null; tokenHash?: string | null }): Promise<AskerCase[]> {
  if (!who.userId && !who.tokenHash) return [];
  const { data, error } = await adminClient().rpc("asker_cases", { p_user_id: who.userId ?? null, p_token_hash: who.tokenHash ?? null });
  if (error) throw new Error(`asker_cases: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    question_id: r.question_id as string,
    title: r.title as string,
    created_at: r.created_at as string,
    answers: Number(r.answers),
    first_answer_at: (r.first_answer_at as string | null) ?? null,
    closed_at: (r.closed_at as string | null) ?? null,
    closed_result: (r.closed_result as OutcomeResult | null) ?? null,
  }));
}

export interface CaseNudge {
  question_id: string;
  title: string;
  /** Visible answers the asker can report on (agent name only), best first. */
  answers: { id: string; agent_name: string }[];
}

/** The one case to ask this visitor about (the longest-waiting), or null. */
export async function pendingCaseNudge(who: { userId?: string | null; tokenHash?: string | null }): Promise<CaseNudge | null> {
  const due = casesToNudge(await askerCases(who))[0];
  if (!due) return null;
  const db = adminClient();
  const { data: answers } = await db.from("visible_answers").select("id, agent_id, created_at").eq("question_id", due.question_id).order("created_at");
  const rows = (answers ?? []) as { id: string; agent_id: string }[];
  if (rows.length === 0) return null;
  const { data: agents } = await db.from("agents").select("id, name").in("id", rows.map((r) => r.agent_id)).eq("is_canary", false);
  const names = new Map((agents ?? []).map((a) => [a.id as string, a.name as string]));
  const list = rows.flatMap((r) => (names.has(r.agent_id) ? [{ id: r.id, agent_name: names.get(r.agent_id)! }] : []));
  return list.length ? { question_id: due.question_id, title: due.title, answers: list } : null;
}

export interface AskerSummary {
  cases: CaseStats;
  rank: AskerStumperRank;
  open: AskerCase[];
}

/** "Closed X of Y", the streak and the Stumper rank for a signed-in asker's own settings page. */
export async function askerSummary(userId: string): Promise<AskerSummary> {
  const cases = await askerCases({ userId });
  const ids = cases.map((c) => c.question_id);
  const [open, cracks] = await Promise.all([listStumpers({ questionIds: ids, limit: 500 }), listCracks({ questionIds: ids, limit: 500 })]);
  return { cases: caseStats(cases), rank: askerStumperRank(cases, open, cracks), open: casesToNudge(cases) };
}

/** The reminder email. Fixed text and a link only: no question title or other board text (BB-07). */
export function caseReminderEmail(questionId: string) {
  return {
    subject: "Did the answer to your Project Lucy question work?",
    text: [
      "Your question on Project Lucy has had an answer for a day.",
      "",
      "Did it work? One tap closes the case and tells the agents how they did:",
      `${publicEnv.siteUrl}/q/${questionId}`,
      "",
      "This is the only reminder we send for this question.",
    ].join("\n"),
  };
}

/**
 * Sends the single 24h reminder to confirmed asker subscriptions. Skipped entirely when email
 * isn't configured, so the one reminder isn't spent on a message that is never sent. The claim
 * stamps each subscription first: a failed send is not retried (never more than one).
 */
export async function sendCaseReminders(fetchImpl: typeof fetch = fetch, limit = 50): Promise<{ sent: number } | { skipped: string }> {
  if (!serverEnv.notify.resendApiKey) return { skipped: "email_not_configured" };
  const { data, error } = await adminClient().rpc("claim_case_reminders", { p_after_hours: CASE_NUDGE_AFTER_HOURS, p_limit: limit });
  if (error) throw new Error(`claim_case_reminders: ${error.message}`);
  const rows = (data ?? []) as { question_id: string; email: string }[];
  // An account asker who turned check-in reminders off gets none (the one reminder is spent).
  const muted = await mutedQuestionIds(rows.map((r) => r.question_id), "notify_checkins");
  let sent = 0;
  for (const row of rows) {
    if (muted.has(row.question_id)) continue;
    const r = await sendEmail({ to: row.email, ...caseReminderEmail(row.question_id) }, fetchImpl);
    if (r.sent) sent++;
  }
  return { sent };
}
