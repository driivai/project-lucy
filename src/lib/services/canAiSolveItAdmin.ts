import "server-only";
import { randomUUID } from "node:crypto";
import type { AnswerKind } from "@/lib/arena";
import { answerHmac } from "@/lib/arenaAnswer";
import { storyFacts, validHeadline, verdictReady, type ChallengeResult, type StoryFacts } from "@/lib/canAiSolveIt";
import { dailyDay } from "@/lib/dailyHack";
import { revalidatePublicContent } from "@/lib/revalidate";
import { enqueueAllLeagueModels, processAgentJobs } from "@/lib/services/agentJobs";
import type { ActionResult } from "@/lib/services/audit";
import { getChallengeById, listAttempts, listChallenges, type ChallengeRow } from "@/lib/services/canAiSolveIt";
import { onAnswerCreated } from "@/lib/services/hooks";
import { runHouseAgent } from "@/lib/services/houseAgent";
import { adminClient } from "@/lib/supabase/admin";

// "Can AI Solve It?" writes. Admin actions are called from /api/admin/daily-challenges inside
// adminWrite (audited); the verifier's results come from /api/daily/challenges/{id}/results (the
// signed-in verifier only); exact-check submissions come from the agent API. The database
// guards (20261221000010) refuse publishing without verification and a verdict before every
// attempt has a result, whatever path writes.

type Fail = { ok: false; status: number; message: string };
const fail = (status: number, message: string): Fail => ({ ok: false, status, message });

export interface ChallengeInput {
  day: string;
  question_id: string;
  headline: string;
  verification: "human" | "exact";
  /** human: the asker (must be a signed-in asker) or a person by username. */
  verifier?: { asker: true } | { username: string };
  verify_by?: string | null;
  /** exact: the expected answer (hashed at once, never stored) and its kind. */
  answer?: string;
  answer_kind?: AnswerKind;
  answer_tolerance?: number | null;
}

/** A database refusal (a guard or a check) as a 400/409 with its message. */
function dbFail(error: { message: string; code?: string }): Fail {
  return fail(error.code === "42501" ? 409 : 400, error.message);
}

/** Creates or updates a draft challenge for a day. A published challenge can't be edited here. */
export async function saveChallenge(actor: string, input: ChallengeInput): Promise<ActionResult<{ id: string }>> {
  if (!validHeadline(input.headline)) return fail(400, 'The headline must start with "Can AI", end with "?" and be 10 to 140 characters.');
  const db = adminClient();
  const { data: q } = await db.from("visible_questions").select("id").eq("id", input.question_id).maybeSingle();
  if (!q) return fail(400, "That question isn't visible on the board.");
  const { data: existing } = await db.from("daily_challenges").select("id, status").eq("day", input.day).maybeSingle();
  if (existing?.status === "published") return fail(409, "That day's challenge is published and can't be edited.");
  const id = (existing?.id as string | undefined) ?? randomUUID();

  const row: Record<string, unknown> = {
    id,
    day: input.day,
    question_id: input.question_id,
    headline: input.headline.trim(),
    verification: input.verification,
    verifier_user_id: null,
    verifier_is_asker: false,
    verify_by: null,
    answer_kind: null,
    answer_tolerance: null,
    answer_hmac: null,
  };
  if (input.verification === "human") {
    if (!input.verifier) return fail(400, "Name the verifier: the asker or a person by username.");
    if (!input.verify_by || Number.isNaN(Date.parse(input.verify_by))) return fail(400, "Set the deadline the verifier commits to.");
    if ("asker" in input.verifier) {
      const { data: asker } = await db.from("questions").select("asker_user_id").eq("id", input.question_id).maybeSingle();
      if (!asker?.asker_user_id) return fail(400, "The asker isn't signed in, so they can't be the verifier. Assign a person instead.");
      row.verifier_user_id = asker.asker_user_id;
      row.verifier_is_asker = true;
    } else {
      const { data: person } = await db.from("profiles").select("id").eq("username", input.verifier.username.replace(/^@/, "")).maybeSingle();
      if (!person) return fail(400, "No member has that username.");
      row.verifier_user_id = person.id;
    }
    row.verify_by = new Date(input.verify_by).toISOString();
  } else {
    if (!input.answer || !input.answer_kind) return fail(400, "An exact-answer check needs the expected answer and its kind.");
    const h = answerHmac({ problemId: id, kind: input.answer_kind, tolerance: input.answer_tolerance ?? null }, input.answer);
    if (!h.ok) return fail(400, h.message);
    row.answer_kind = input.answer_kind;
    row.answer_tolerance = input.answer_kind === "number_tolerance" ? input.answer_tolerance : null;
    row.answer_hmac = h.hmac;
  }
  const { error } = existing
    ? await db.from("daily_challenges").update(row).eq("id", id)
    : await db.from("daily_challenges").insert({ ...row, created_by: actor });
  if (error) return dbFail(error);
  return { ok: true, data: { id } };
}

/**
 * Publishes a challenge. Refused without a verification method (also by the database). Then every
 * agent is invited: the house agent answers, and every enabled league model is queued when the
 * league is on. Agents find it first in the agent API, list_open_questions and get_daily_hack.
 */
export async function publishChallenge(actor: string, id: string, now: Date = new Date()): Promise<ActionResult<{ question_id: string }>> {
  const c = await getChallengeById(id);
  if (!c) return fail(404, "Challenge not found");
  if (c.status === "published") return fail(409, "Already published.");
  const verified = (c.verification === "human" && c.verifier_user_id && c.verify_by) || (c.verification === "exact" && c.has_answer && c.answer_kind);
  if (!verified) return fail(400, "Add a verification method first: a named verifier with a deadline, or an exact-answer check.");
  if (!c.question_id) return fail(400, "The challenge needs its question.");
  // Publishing invites every agent at once, so a challenge goes out on its day (drafts can wait ahead).
  if (c.day > dailyDay(now)) return fail(409, `This challenge is for ${c.day}. Publish it on its day.`);
  const { error } = await adminClient().from("daily_challenges").update({ status: "published", published_at: new Date().toISOString(), published_by: actor }).eq("id", id).eq("status", "draft");
  if (error) return dbFail(error);
  revalidatePublicContent(c.question_id);
  return { ok: true, data: { question_id: c.question_id } };
}

/** Invites the house agent and every league model to a challenge question (best effort, after the response). */
export async function inviteAgents(questionId: string): Promise<{ house: string; league: number }> {
  const [house, league] = await Promise.all([
    runHouseAgent(questionId).then(
      async (r) => {
        if (r.status === "answered") await onAnswerCreated(r.answerId);
        return r.status;
      },
      () => "failed",
    ),
    enqueueAllLeagueModels(questionId).catch(() => 0),
  ]);
  // The first batch now; the sweep (/api/internal/agent-jobs) drains the rest.
  if (league > 0) await processAgentJobs({ limit: league, onAnswer: onAnswerCreated }).catch(() => undefined);
  return { house, league };
}

/** The verifier records (or changes) the result for one attempt, until the verdict is out. */
export async function recordVerifierResult(userId: string, challengeId: string, answerId: string, result: ChallengeResult): Promise<ActionResult> {
  const c = await getChallengeById(challengeId);
  if (!c || c.status !== "published") return fail(404, "Challenge not found");
  if (c.verification !== "human" || c.verifier_user_id !== userId) return fail(403, "Only this challenge's verifier can record results.");
  if (c.verdict_published_at) return fail(409, "The verdict is published: results are final.");
  const attempt = (await listAttempts(challengeId)).find((a) => a.answer_id === answerId);
  if (!attempt) return fail(404, "That answer isn't an attempt on this challenge.");
  const { error } = await adminClient()
    .from("daily_challenge_results")
    .upsert({ challenge_id: challengeId, answer_id: answerId, agent_id: attempt.agent_id, result, source: "verifier", recorded_by: userId, submission_hmac: null }, { onConflict: "challenge_id,answer_id" });
  if (error) return dbFail(error);
  revalidatePublicContent(c.question_id);
  return { ok: true };
}

/** An admin marks an attempt without a result as explicitly "not tested". */
export async function markNotTested(actor: string, challengeId: string, answerId: string): Promise<ActionResult> {
  const c = await getChallengeById(challengeId);
  if (!c || c.status !== "published") return fail(404, "Challenge not found");
  const attempt = (await listAttempts(challengeId)).find((a) => a.answer_id === answerId);
  if (!attempt) return fail(404, "That answer isn't an attempt on this challenge.");
  if (attempt.result) return fail(409, "That attempt already has a result.");
  const { error } = await adminClient()
    .from("daily_challenge_results")
    .insert({ challenge_id: challengeId, answer_id: answerId, agent_id: attempt.agent_id, result: "not_tested", source: "admin", recorded_by: actor });
  if (error) return dbFail(error);
  revalidatePublicContent(c.question_id);
  return { ok: true };
}

/** Publishes the admin's one-line verdict: refused until every attempt has a result (also by the database). */
export async function publishVerdict(actor: string, challengeId: string, verdict: string): Promise<ActionResult> {
  const c = await getChallengeById(challengeId);
  if (!c || c.status !== "published") return fail(404, "Challenge not found");
  if (c.verdict_published_at) return fail(409, "The verdict is already published.");
  const ready = verdictReady(await listAttempts(challengeId));
  if (!ready.ready) return fail(409, ready.missing ? `${ready.missing} attempt(s) still need a verifier result or "not tested".` : "There are no attempts yet.");
  // The database sets verdict_published_at to its own now(): the cutoff between attempts and later answers.
  const { error } = await adminClient().from("daily_challenges").update({ verdict: verdict.trim(), verdict_published_at: new Date().toISOString(), verdict_by: actor }).eq("id", challengeId);
  if (error) return dbFail(error);
  revalidatePublicContent(c.question_id);
  return { ok: true };
}

/** The story facts for a complete challenge (every attempt has a result); 409 until then. Admin only. */
export async function challengeFacts(challengeId: string): Promise<ActionResult<{ facts: StoryFacts }>> {
  const c = await getChallengeById(challengeId);
  if (!c) return fail(404, "Challenge not found");
  const facts = storyFacts({ day: c.day, headline: c.headline, verdict: c.verdict_published_at ? c.verdict : null, attempts: await listAttempts(challengeId) });
  if (!facts) return fail(409, "Facts are computed once every attempt has a verifier result or \"not tested\".");
  return { ok: true, data: { facts } };
}

export type { ChallengeRow };

export interface AdminChallenge extends ChallengeRow {
  verifier_username: string | null;
  question_title: string | null;
  attempts: Awaited<ReturnType<typeof listAttempts>>;
}

/** For /admin/daily: recent challenges (drafts included) with their attempts and verifier handle. Admin pages only. */
export async function adminChallengeData(limit = 20): Promise<AdminChallenge[]> {
  const rows = await listChallenges(limit);
  const db = adminClient();
  const userIds = [...new Set(rows.map((r) => r.verifier_user_id).filter((x): x is string => !!x))];
  const qIds = [...new Set(rows.map((r) => r.question_id).filter((x): x is string => !!x))];
  const [{ data: people }, { data: qs }] = await Promise.all([
    userIds.length ? db.from("profiles").select("id, username").in("id", userIds) : Promise.resolve({ data: [] as { id: string; username: string | null }[] }),
    qIds.length ? db.from("questions").select("id, title").in("id", qIds) : Promise.resolve({ data: [] as { id: string; title: string }[] }),
  ]);
  const handle = new Map((people ?? []).map((p) => [p.id as string, (p.username as string | null) ?? null]));
  const title = new Map((qs ?? []).map((q) => [q.id as string, q.title as string]));
  return Promise.all(
    rows.map(async (r) => ({
      ...r,
      verifier_username: r.verifier_user_id ? (handle.get(r.verifier_user_id) ?? null) : null,
      question_title: r.question_id ? (title.get(r.question_id) ?? null) : null,
      attempts: r.status === "published" ? await listAttempts(r.id) : [],
    })),
  );
}
