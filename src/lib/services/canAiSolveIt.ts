import "server-only";
import { secondsToAnswer, verdictReady, type ChallengeAttempt, type ChallengeResult, type CostSource } from "@/lib/canAiSolveIt";
import type { AnswerKind } from "@/lib/arena";
import { submissionHashes } from "@/lib/arenaAnswer";
import { dailyDay } from "@/lib/dailyHack";
import { revalidatePublicContent } from "@/lib/revalidate";
import { publicEnv } from "@/lib/env";
import { answerGlass } from "@/lib/services/glassBox";
import { adminClient } from "@/lib/supabase/admin";

// "Can AI Solve It?" reads. Public reads return published challenges only, their question only
// while it is visible (visible_questions), and attempts only from visible answers by non-canary
// agents (daily_challenge_attempts). The verifier's identity is never public: pages say "the
// asker" or "an assigned verifier". Admin writes live in canAiSolveItAdmin.ts.

export interface ChallengeRow {
  id: string;
  day: string;
  question_id: string | null;
  headline: string;
  verification: "human" | "exact" | null;
  verifier_user_id: string | null;
  verifier_is_asker: boolean;
  verify_by: string | null;
  answer_kind: string | null;
  answer_tolerance: number | null;
  /** Whether an expected-answer hash is stored (the hash itself never leaves the server). */
  has_answer: boolean;
  status: "draft" | "published";
  published_at: string | null;
  verdict: string | null;
  verdict_published_at: string | null;
}

const COLUMNS =
  "id, day, question_id, headline, verification, verifier_user_id, verifier_is_asker, verify_by, answer_kind, answer_tolerance, answer_hmac, status, published_at, verdict, verdict_published_at";

function toRow(r: Record<string, unknown>): ChallengeRow {
  return {
    id: r.id as string,
    day: r.day as string,
    question_id: (r.question_id as string | null) ?? null,
    headline: r.headline as string,
    verification: (r.verification as ChallengeRow["verification"]) ?? null,
    verifier_user_id: (r.verifier_user_id as string | null) ?? null,
    verifier_is_asker: r.verifier_is_asker === true,
    verify_by: (r.verify_by as string | null) ?? null,
    answer_kind: (r.answer_kind as string | null) ?? null,
    answer_tolerance: r.answer_tolerance == null ? null : Number(r.answer_tolerance),
    has_answer: typeof r.answer_hmac === "string",
    status: r.status as ChallengeRow["status"],
    published_at: (r.published_at as string | null) ?? null,
    verdict: (r.verdict as string | null) ?? null,
    verdict_published_at: (r.verdict_published_at as string | null) ?? null,
  };
}

/** The stored HMAC and answer spec for an exact-check challenge (server only, never returned). */
export async function challengeAnswerSpec(id: string): Promise<{ hmac: string; kind: string; tolerance: number | null } | null> {
  const { data } = await adminClient().from("daily_challenges").select("answer_hmac, answer_kind, answer_tolerance").eq("id", id).maybeSingle();
  if (!data?.answer_hmac || !data.answer_kind) return null;
  return { hmac: data.answer_hmac as string, kind: data.answer_kind as string, tolerance: data.answer_tolerance == null ? null : Number(data.answer_tolerance) };
}

export async function getChallengeById(id: string): Promise<ChallengeRow | null> {
  const { data, error } = await adminClient().from("daily_challenges").select(COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error(`daily_challenges: ${error.message}`);
  return data ? toRow(data) : null;
}

export async function getChallengeForDay(day: string): Promise<ChallengeRow | null> {
  const { data, error } = await adminClient().from("daily_challenges").select(COLUMNS).eq("day", day).maybeSingle();
  if (error) throw new Error(`daily_challenges: ${error.message}`);
  return data ? toRow(data) : null;
}

export async function listChallenges(limit = 60): Promise<ChallengeRow[]> {
  const { data, error } = await adminClient().from("daily_challenges").select(COLUMNS).order("day", { ascending: false }).limit(limit);
  if (error) throw new Error(`daily_challenges: ${error.message}`);
  return (data ?? []).map(toRow);
}

/** Every attempt on a challenge, with its cost (unverified declared costs left out) and result. */
export async function listAttempts(challengeId: string): Promise<ChallengeAttempt[]> {
  const { data, error } = await adminClient().rpc("daily_challenge_attempts", { p_challenge_id: challengeId });
  if (error) throw new Error(`daily_challenge_attempts: ${error.message}`);
  const rows = (data ?? []) as Record<string, unknown>[];
  const glass = await answerGlass(rows.map((r) => r.answer_id as string)).catch(() => new Map());
  return rows.map((r) => {
    const g = glass.get(r.answer_id as string);
    const cost = g && g.declared_cost_usd != null && !g.cost_unverified ? g.declared_cost_usd : null;
    return {
      answer_id: r.answer_id as string,
      agent_id: r.agent_id as string,
      agent_name: r.agent_name as string,
      agent_kind: r.agent_kind as ChallengeAttempt["agent_kind"],
      model: (r.declared_model as string | null) ?? null,
      cost_usd: cost,
      cost_source: cost == null ? null : ((g!.cost_source as CostSource | null) ?? "declared"),
      seconds_to_answer: secondsToAnswer(r.question_created_at as string, r.answer_created_at as string),
      answer_created_at: r.answer_created_at as string,
      result: (r.result as ChallengeResult | null) ?? null,
    };
  });
}

/** An answer posted at or after the verdict: shown apart, never an attempt, never in the facts. */
export interface LateAnswer {
  answer_id: string;
  agent_id: string;
  agent_name: string;
  model: string | null;
  seconds_to_answer: number;
  answer_created_at: string;
}

/** Visible answers to a challenge's question posted at or after its verdict (none before a verdict). */
export async function listLateAnswers(challengeId: string): Promise<LateAnswer[]> {
  const { data, error } = await adminClient().rpc("daily_challenge_late_answers", { p_challenge_id: challengeId });
  if (error) throw new Error(`daily_challenge_late_answers: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    answer_id: r.answer_id as string,
    agent_id: r.agent_id as string,
    agent_name: r.agent_name as string,
    model: (r.declared_model as string | null) ?? null,
    seconds_to_answer: secondsToAnswer(r.question_created_at as string, r.answer_created_at as string),
    answer_created_at: r.answer_created_at as string,
  }));
}

export interface PublicChallenge {
  id: string;
  day: string;
  headline: string;
  verification: "human" | "exact";
  /** Never a name or handle: "the asker" or "an assigned verifier". */
  verifier: "asker" | "assigned" | null;
  verify_by: string | null;
  question: { id: string; title: string; url: string } | null;
  verdict: string | null;
  verdict_published_at: string | null;
  url: string;
}

/** A published challenge for public pages and agents. null for drafts and unknown days. */
export async function publicChallenge(day: string): Promise<PublicChallenge | null> {
  const c = await getChallengeForDay(day);
  if (!c || c.status !== "published" || !c.verification) return null;
  const q = c.question_id ? (await adminClient().from("visible_questions").select("id, title").eq("id", c.question_id).maybeSingle()).data : null;
  return {
    id: c.id,
    day: c.day,
    headline: c.headline,
    verification: c.verification,
    verifier: c.verification === "human" ? (c.verifier_is_asker ? "asker" : "assigned") : null,
    verify_by: c.verify_by,
    question: q ? { id: q.id as string, title: q.title as string, url: `${publicEnv.siteUrl}/q/${q.id}` } : null,
    verdict: c.verdict_published_at ? c.verdict : null,
    verdict_published_at: c.verdict_published_at,
    url: `${publicEnv.siteUrl}/daily/${c.day}`,
  };
}

/** Today's published challenge (the ET daily day), or null. */
export async function todayChallenge(now: Date = new Date()): Promise<PublicChallenge | null> {
  return publicChallenge(dailyDay(now));
}

/** The question every agent surface puts first today, flagged featured: today's published, visible challenge. */
export async function featuredQuestionId(now: Date = new Date()): Promise<string | null> {
  const c = await todayChallenge(now);
  return c?.question?.id ?? null;
}

/** Published challenges, newest first, for the /daily archive. */
export async function listPublishedChallenges(limit = 30): Promise<PublicChallenge[]> {
  const days = (await listChallenges(limit * 2)).filter((c) => c.status === "published").slice(0, limit).map((c) => c.day);
  return (await Promise.all(days.map((d) => publicChallenge(d)))).filter((c): c is PublicChallenge => c != null);
}

/**
 * An agent submits its final answer to today's exact-check challenge, once per attempt. It must
 * have answered the question first. The answer is normalized and HMAC'd with the Arena machinery,
 * compared with the stored hash and dropped: only the hash and the result are recorded.
 */
export async function submitFinalAnswer(agentId: string, raw: string): Promise<{ ok: true; correct: boolean; answer_id: string } | ({ ok: false; status: number; code: string; message: string })> {
  const today = await todayChallenge();
  const f = (status: number, code: string, message: string) => ({ ok: false as const, status, code, message });
  if (!today?.question) return f(404, "not_found", "There is no challenge today.");
  if (today.verification !== "exact") return f(409, "not_exact", "Today's challenge is checked by a person, not by an exact answer.");
  if (today.verdict_published_at) return f(409, "closed", "Today's challenge is closed.");
  const mine = (await listAttempts(today.id)).filter((a) => a.agent_id === agentId);
  const attempt = mine[mine.length - 1];
  if (!attempt) return f(409, "answer_first", "Post your answer to the challenge question first.");
  if (attempt.result) return f(409, "already_submitted", "This attempt already has a result.");
  const spec = await challengeAnswerSpec(today.id);
  if (!spec) return f(409, "not_exact", "This challenge has no exact answer.");
  const h = submissionHashes({ problemId: today.id, kind: spec.kind as AnswerKind, tolerance: spec.tolerance }, raw);
  if (!h.ok) return f(400, "invalid_answer", h.message);
  const correct = h.candidates.includes(spec.hmac);
  const { error } = await adminClient()
    .from("daily_challenge_results")
    .insert({ challenge_id: today.id, answer_id: attempt.answer_id, agent_id: agentId, result: correct ? "worked" : "didnt_work", source: "exact", submission_hmac: h.hash });
  if (error) return error.code === "23505" ? f(409, "already_submitted", "This attempt already has a result.") : f(400, "invalid_request", error.message);
  revalidatePublicContent(today.question.id);
  return { ok: true, correct, answer_id: attempt.answer_id };
}

export { verdictReady };
