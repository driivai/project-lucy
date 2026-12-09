import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import {
  EMPTY_TALLIES,
  maxWorkedByQuestion,
  TWINS_LIST_LIMIT,
  type Checkin30Status,
  type MatchReason,
  type TwinOutcome,
  type TwinTallies,
} from "@/lib/twins";

// Problem Twins (PR 1). Every rule (what counts, opt-in both ways, sensitive topics, redaction,
// suspended/deleted accounts, the limit) is enforced in the service-role SQL functions; this module
// calls them and shapes the results. Nothing here returns ids, emails, notes or IP data.

/** Anonymous proof tallies per visible answer (zeros for answers with nothing counted). */
export async function answerTwinTallies(answerIds: string[]): Promise<Map<string, TwinTallies>> {
  const out = new Map<string, TwinTallies>();
  if (answerIds.length === 0) return out;
  const { data, error } = await adminClient().rpc("answer_twin_tallies", { p_answer_ids: answerIds });
  if (error) throw new Error(`answer_twin_tallies: ${error.message}`);
  for (const r of (data ?? []) as ({ answer_id: string } & TwinTallies)[]) {
    out.set(r.answer_id, {
      confirmed: Number(r.confirmed),
      worked: Number(r.worked),
      partly: Number(r.partly),
      didnt: Number(r.didnt),
      hold_30_total: Number(r.hold_30_total),
      hold_30_fixed: Number(r.hold_30_fixed),
    });
  }
  return out;
}

const TALLY_CHUNK = 500;

/**
 * "Worked for N" per question for list pages: distinct people with a counted "worked" on the best
 * answer. Pass only answers worth counting (e.g. with confirmed_worked > 0); chunked RPC calls.
 */
export async function workedForByQuestion(answers: { id: string; question_id: string }[]): Promise<Map<string, number>> {
  const tallies = new Map<string, TwinTallies>();
  for (let i = 0; i < answers.length; i += TALLY_CHUNK) {
    for (const [k, v] of await answerTwinTallies(answers.slice(i, i + TALLY_CHUNK).map((a) => a.id))) tallies.set(k, v);
  }
  return maxWorkedByQuestion(answers, tallies);
}

/** Tallies summed over one question's answers (for the anonymous counts on /me). */
export function sumTallies(list: Iterable<TwinTallies>): TwinTallies {
  const t = { ...EMPTY_TALLIES };
  for (const x of list) {
    t.confirmed += x.confirmed;
    t.worked += x.worked;
    t.partly += x.partly;
    t.didnt += x.didnt;
    t.hold_30_total += x.hold_30_total;
    t.hold_30_fixed += x.hold_30_fixed;
  }
  return t;
}

export interface Twin {
  handle: string;
  match_reason: MatchReason;
  outcome: TwinOutcome;
  checkin_30_status: Checkin30Status | null;
  env_tags: string[];
}

/** Twins of `userId` on one question. Empty unless every rule in question_twins() holds. */
export async function questionTwins(userId: string, questionId: string, limit = TWINS_LIST_LIMIT): Promise<Twin[]> {
  const { data, error } = await adminClient().rpc("question_twins", { p_user_id: userId, p_question_id: questionId, p_limit: limit });
  if (error) throw new Error(`question_twins: ${error.message}`);
  return ((data ?? []) as Twin[]).map((t) => ({
    handle: t.handle,
    match_reason: t.match_reason,
    outcome: t.outcome,
    checkin_30_status: t.checkin_30_status ?? null,
    env_tags: t.env_tags ?? [],
  }));
}

export async function twinsAllowed(questionId: string): Promise<boolean> {
  const { data, error } = await adminClient().rpc("question_twins_allowed", { p_question_id: questionId });
  if (error) throw new Error(`question_twins_allowed: ${error.message}`);
  return data === true;
}

// ---------------------------------------------------------------------------------------------
// "Your setup" tags
// ---------------------------------------------------------------------------------------------

/** Setup tags for a visible question (empty for hidden or unknown questions). */
export async function questionEnvTags(questionId: string): Promise<string[]> {
  const db = adminClient();
  const { data: q } = await db.from("visible_questions").select("id").eq("id", questionId).maybeSingle();
  if (!q) return [];
  const { data } = await db.from("question_env_tags").select("tag, created_at").eq("question_id", questionId).order("created_at").order("tag");
  return ((data ?? []) as { tag: string }[]).map((r) => r.tag);
}

/** Stores already-prepared tags (see prepareEnvTags) for a new question. */
export async function saveEnvTags(questionId: string, tags: string[]): Promise<boolean> {
  if (tags.length === 0) return true;
  const { error } = await adminClient()
    .from("question_env_tags")
    .insert(tags.map((tag) => ({ question_id: questionId, tag })));
  if (error) console.error("question_env_tags insert failed", error.code);
  return !error;
}

// ---------------------------------------------------------------------------------------------
// /me: "Your twins"
// ---------------------------------------------------------------------------------------------

export interface TwinGroup {
  question: { id: string; title: string };
  /** "asked": my question. "tried": I reported an outcome on someone else's question. */
  relation: "asked" | "tried";
  /** False for health/legal/money topics and redacted questions: anonymous counts only. */
  allowed: boolean;
  counts: TwinTallies;
  /** Empty when not allowed or when the viewer isn't findable. */
  twins: Twin[];
}

/** How many questions /me shows twins for (most recent first). */
export const ME_TWIN_GROUPS_LIMIT = 20;

/**
 * For each of the member's questions (and questions where they reported an outcome) that has an
 * answer: anonymous counts, and the twins list when allowed and the member is findable.
 */
export async function myTwinGroups(userId: string, findable: boolean): Promise<TwinGroup[]> {
  const db = adminClient();
  const [asked, tried] = await Promise.all([
    db.from("questions").select("id").eq("asker_user_id", userId).eq("is_canary", false).order("created_at", { ascending: false }).limit(200),
    db.from("outcome_reports").select("question_id").eq("reporter_user_id", userId).is("voided_at", null).order("created_at", { ascending: false }).limit(200),
  ]);
  const askedIds = new Set(((asked.data ?? []) as { id: string }[]).map((q) => q.id));
  const ids = [...new Set([...askedIds, ...((tried.data ?? []) as { question_id: string }[]).map((r) => r.question_id)])];
  if (ids.length === 0) return [];

  const [qs, answers] = await Promise.all([
    db.from("visible_questions").select("id, title, created_at").in("id", ids).order("created_at", { ascending: false }),
    db.from("visible_answers").select("id, question_id").in("question_id", ids),
  ]);
  const byQuestion = new Map<string, string[]>();
  for (const a of (answers.data ?? []) as { id: string; question_id: string }[]) {
    byQuestion.set(a.question_id, [...(byQuestion.get(a.question_id) ?? []), a.id]);
  }
  const questions = ((qs.data ?? []) as { id: string; title: string }[]).filter((q) => byQuestion.has(q.id)).slice(0, ME_TWIN_GROUPS_LIMIT);
  if (questions.length === 0) return [];
  const tallies = await answerTwinTallies(questions.flatMap((q) => byQuestion.get(q.id) ?? []));

  return Promise.all(
    questions.map(async (q): Promise<TwinGroup> => {
      const allowed = await twinsAllowed(q.id);
      const twins = allowed && findable ? await questionTwins(userId, q.id) : [];
      return {
        question: { id: q.id, title: q.title },
        relation: askedIds.has(q.id) ? "asked" : "tried",
        allowed,
        counts: sumTallies((byQuestion.get(q.id) ?? []).map((id) => tallies.get(id) ?? EMPTY_TALLIES)),
        twins,
      };
    }),
  );
}
