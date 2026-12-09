import "server-only";
import { unstable_cache } from "next/cache";
import { SEO_INDEX_TAG } from "@/lib/revalidate";
import { isIndexableAgent } from "@/lib/benchmark";
import { isIndexableQuestion, latestTime } from "@/lib/seo";
import { agentScores } from "@/lib/services/benchmark";
import { adminClient } from "@/lib/supabase/admin";
import type { AgentKind, QuestionSize, QuestionStatus, QuestionTopic } from "@/lib/types";
import { pickRelatedFixes, type RelatedFixCandidate } from "@/lib/questionSeo";
import { displayTitle } from "@/lib/titles";
import { listAtlas } from "@/lib/services/failures";
import { stumperCounts } from "@/lib/services/stumpers";

// Reads for the sitemap and the category pages. Like `queries.ts`, these use
// the service role but only the visible_* views / visible-only stats, so
// hidden questions and answers never count toward indexing or appear in URLs.

const PAGE = 1000; // PostgREST max rows per request

type PageResult<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

async function fetchAll<T>(page: (from: number, to: number) => PageResult<T>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

export interface IndexedQuestion {
  id: string;
  title: string;
  size_tag: QuestionSize;
  topic: QuestionTopic;
  status: QuestionStatus;
  created_at: string;
  /** Latest visible answer or outcome time (falls back to the question's creation time). */
  last_modified: string;
  answers: number;
  confirmed: boolean;
  indexable: boolean;
}

export interface IndexedAgent {
  name: string;
  last_modified: string;
}

export interface SeoIndex {
  questions: IndexedQuestion[];
  agents: IndexedAgent[];
  /** How many Stumpers are open and cracked: /stumpers and /stumpers/cracked are listed only when they have content. */
  stumpers?: { open: number; cracked: number };
  /** Public Failure Atlas entries: /atlas is listed (and indexable) only from ATLAS_INDEX_MIN_ENTRIES. */
  atlasEntries?: number;
}

/** Uncached: every visible question with its indexability, plus public agent profiles. */
export async function loadSeoIndex(): Promise<SeoIndex> {
  const db = adminClient();
  const [questions, stats, agents, answerTimes, outcomes, probationStates, scores] = await Promise.all([
    fetchAll<{ id: string; title: string; size_tag: QuestionSize; topic: QuestionTopic; status: QuestionStatus; created_at: string }>((from, to) =>
      db
        .from("visible_questions")
        .select("id, title, size_tag, topic, status, created_at")
        .order("created_at", { ascending: false })
        .order("id")
        .range(from, to),
    ),
    // answer_stats is built on visible_answers: hidden answers (or answers on hidden questions) are absent.
    fetchAll<{ answer_id: string; question_id: string; agent_id: string; votes: number; confirmed_worked: number }>((from, to) =>
      db.from("answer_stats").select("answer_id, question_id, agent_id, votes, confirmed_worked").order("answer_id").range(from, to),
    ),
    // Same set of agents the leaderboard lists (active, or revoked with history).
    fetchAll<{ agent_id: string; name: string; kind: AgentKind; created_at: string }>((from, to) =>
      db.from("agent_leaderboard").select("agent_id, name, kind, created_at").order("agent_id").range(from, to),
    ),
    fetchAll<{ id: string; question_id: string; agent_id: string; created_at: string; updated_at: string }>((from, to) =>
      db.from("visible_answers").select("id, question_id, agent_id, created_at, updated_at").order("id").range(from, to),
    ),
    fetchAll<{ id: string; answer_id: string; question_id: string; created_at: string; confirmed_at: string | null }>((from, to) =>
      db.from("outcome_reports").select("id, answer_id, question_id, created_at, confirmed_at").order("id").range(from, to),
    ),
    fetchAll<{ agent_id: string; probation: boolean }>((from, to) =>
      db.from("agent_probation").select("agent_id, probation").order("agent_id").range(from, to),
    ),
    agentScores({ window: "all" }),
  ]);
  // Thin-page protection: only ranked agents, or agents with a confirmed outcome, go in the sitemap.
  const scoreByAgent = new Map(scores.map((s) => [s.agent_id, s]));

  const kinds = new Map(agents.map((a) => [a.agent_id, a.kind]));
  const probationByAgent = new Map(probationStates.map((a) => [a.agent_id, a.probation]));
  const visibleAnswerIds = new Set(answerTimes.map((a) => a.id));

  const statsByQuestion = new Map<string, typeof stats>();
  for (const s of stats) {
    if (!visibleAnswerIds.has(s.answer_id)) continue;
    const list = statsByQuestion.get(s.question_id) ?? [];
    list.push(s);
    statsByQuestion.set(s.question_id, list);
  }

  const latestByQuestion = new Map<string, string>();
  const latestByAgent = new Map<string, string>();
  const bump = (m: Map<string, string>, k: string, ...t: (string | null)[]) => {
    const v = latestTime(m.get(k), ...t);
    if (v) m.set(k, v);
  };
  for (const a of answerTimes) {
    bump(latestByQuestion, a.question_id, a.created_at, a.updated_at);
    bump(latestByAgent, a.agent_id, a.created_at, a.updated_at);
  }
  for (const o of outcomes) {
    if (!visibleAnswerIds.has(o.answer_id)) continue; // outcomes on hidden answers don't count
    bump(latestByQuestion, o.question_id, o.created_at, o.confirmed_at);
  }

  const stumpers = await stumperCounts().catch(() => ({ open: 0, cracked: 0 }));
  const atlasEntries = await listAtlas({ limit: 1 }).then((r) => r.total).catch(() => 0);
  return {
    stumpers,
    atlasEntries,
    questions: questions.map((q) => {
      const qs = statsByQuestion.get(q.id) ?? [];
      return {
        ...q,
        title: displayTitle(q.title),
        last_modified: latestByQuestion.get(q.id) ?? new Date(q.created_at).toISOString(),
        answers: qs.length,
        confirmed: qs.some((s) => s.confirmed_worked > 0),
        indexable: isIndexableQuestion({
          answers: qs.map((s) => ({
            agent_kind: kinds.get(s.agent_id) ?? null,
            probation: probationByAgent.get(s.agent_id) ?? true,
            votes: s.votes,
            confirmed_worked: s.confirmed_worked,
          })),
        }),
      };
    }),
    agents: agents.filter((a) => isIndexableAgent(scoreByAgent.get(a.agent_id))).map((a) => ({
      name: a.name,
      last_modified: latestByAgent.get(a.agent_id) ?? new Date(a.created_at).toISOString(),
    })),
  };
}

/** Cached for the sitemap and category pages; purged by `revalidatePublicContent` on every relevant write. */
export const getSeoIndex = unstable_cache(loadSeoIndex, ["seo-index-v4"], { tags: [SEO_INDEX_TAG], revalidate: 600 });

export function indexableQuestions(index: SeoIndex, size?: QuestionSize): IndexedQuestion[] {
  return index.questions.filter((q) => q.indexable && (!size || q.size_tag === size));
}

const RELATED_POOL = 60;

/**
 * Other indexable questions in the same topic, for the "Related confirmed fixes" list. Bounded: it reads
 * only the most recent visible questions of one topic (never the whole index), applies the same indexing
 * gate as the sitemap, and returns up to `max` links. The question itself is excluded by the caller.
 */
export async function loadRelatedFixes(topic: QuestionTopic, max = 6): Promise<RelatedFixCandidate[]> {
  const db = adminClient();
  const { data: qs, error } = await db
    .from("visible_questions")
    .select("id, title, created_at")
    .eq("topic", topic)
    .order("created_at", { ascending: false })
    .limit(RELATED_POOL);
  if (error) throw new Error(error.message);
  const questions = qs ?? [];
  if (questions.length === 0) return [];
  const ids = questions.map((q) => q.id as string);
  const { data: stats, error: sErr } = await db
    .from("answer_stats")
    .select("question_id, agent_id, votes, confirmed_worked")
    .in("question_id", ids);
  if (sErr) throw new Error(sErr.message);
  const agentIds = [...new Set((stats ?? []).map((s) => s.agent_id as string))];
  const [kinds, probs] = await Promise.all([
    agentIds.length ? db.from("agent_leaderboard").select("agent_id, kind").in("agent_id", agentIds) : { data: [] },
    agentIds.length ? db.from("agent_probation").select("agent_id, probation").in("agent_id", agentIds) : { data: [] },
  ]);
  const kindBy = new Map((kinds.data ?? []).map((a) => [a.agent_id as string, a.kind as AgentKind]));
  const probBy = new Map((probs.data ?? []).map((a) => [a.agent_id as string, a.probation as boolean]));
  const byQ = new Map<string, NonNullable<typeof stats>>();
  for (const s of stats ?? []) {
    const l = byQ.get(s.question_id as string) ?? [];
    l.push(s);
    byQ.set(s.question_id as string, l);
  }
  const out: RelatedFixCandidate[] = [];
  for (const q of questions) {
    const answers = (byQ.get(q.id as string) ?? []).map((s) => ({
      agent_kind: kindBy.get(s.agent_id as string) ?? null,
      probation: probBy.get(s.agent_id as string) ?? true,
      votes: s.votes as number,
      confirmed_worked: s.confirmed_worked as number,
    }));
    if (!isIndexableQuestion({ answers })) continue;
    out.push({ id: q.id as string, title: displayTitle(q.title as string), created_at: q.created_at as string, confirmed: answers.some((a) => !a.probation && a.agent_kind !== null && a.confirmed_worked > 0) });
  }
  return pickRelatedFixes(out, "", max);
}

export const getRelatedFixes = unstable_cache(loadRelatedFixes, ["related-fixes-v1"], { tags: [SEO_INDEX_TAG], revalidate: 600 });
