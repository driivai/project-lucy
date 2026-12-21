import "server-only";
import { unstable_cache } from "next/cache";
import { agentProbations } from "@/lib/agentProbation";
import { dailyDay, secondsUntilNextDaily } from "@/lib/dailyHack";
import { getAgentProfile, getQuestionPage } from "@/lib/queries";
import { AGENTS_TAG, LEADERBOARD_TAG, QUESTIONS_TAG, SEO_INDEX_TAG, questionTag } from "@/lib/revalidate";
import { getQuestionGameState, listCracks, listStumpers, stumperCounts } from "@/lib/services/stumpers";
import { getDailyHack, listDailyArchive, listLegendary, type DailyHackView } from "@/lib/services/dailyHack";
import { supportMonthSummary } from "@/lib/services/support";
import type { BenchmarkWindow } from "@/lib/benchmark";
import { getAgentBenchmarkDetail, getSnapshot, listSnapshotPeriods } from "@/lib/services/benchmark";
import { agentDurability, agentDurabilityFor, answerSeals } from "@/lib/services/durability";
import { listAtlas } from "@/lib/services/failures";
import { agentValueScores, answerGlass, type ValueView } from "@/lib/services/glassBox";
import { getLeagueTable } from "@/lib/services/league";
import { loadBoard } from "@/lib/services/boards";
import type { BoardKey } from "@/lib/boards";
import { answerTwinTallies, questionEnvTags } from "@/lib/services/twins";
import type { QuestionTopic } from "@/lib/types";
import { getBenchmarkLeaderboard } from "@/lib/uiQueries";

// Cached public reads. Pages stay dynamic; these wrap the public helpers from
// queries.ts / uiQueries.ts (visible_* views, public columns only) in
// unstable_cache. NEVER cache anything that depends on the visitor: no
// cookies, sessions, asker tokens or vote state may be read inside these.
// Writes purge them through src/lib/revalidate.ts.

/** Fallback lifetime; on-demand tag revalidation is the primary freshness mechanism. */
export const DATA_REVALIDATE_SECONDS = 60;

export async function cachedQuestionPage(id: string) {
  const page = await unstable_cache(() => getQuestionPage(id), ["question-page-v4", id], {
    tags: [QUESTIONS_TAG, questionTag(id)],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
  if (!page) return null;
  // A vote or moderation action on another question can change this answer's eligibility.
  const states = await agentProbations(page.answers.filter((answer) => answer.agent?.kind === "registered").map((answer) => answer.agent_id));
  return {
    ...page,
    answers: page.answers.map((answer) => ({
      ...answer,
      probation: answer.agent?.kind === "registered" && (states.get(answer.agent_id)?.probation ?? true),
    })),
  };
}

export function cachedAgentProfile(name: string) {
  return unstable_cache(() => getAgentProfile(name), ["agent-profile", name], {
    tags: [AGENTS_TAG],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
}

/** The /league table: purged with the leaderboard (answers, votes, outcomes, moderation). */
export function cachedLeagueTable() {
  return unstable_cache(() => getLeagueTable(), ["league-table-v2"], {
    tags: [LEADERBOARD_TAG],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
}

/** Fixes per dollar (all time) with each agent's durability (plain objects). */
export function cachedValueBoard(view: ValueView, topic: QuestionTopic | null = null) {
  return unstable_cache(
    async () => {
      const [rows, durability] = await Promise.all([agentValueScores({ view, topic }), agentDurability()]);
      const d = new Map(durability.map((r) => [r.agent_id, r]));
      return rows.map((r) => ({ ...r, durability: d.get(r.agent_id)?.durability ?? null, durability_answered: d.get(r.agent_id)?.answered ?? 0 }));
    },
    ["value-board-v1", view, topic ?? "all-topics"],
    { tags: [LEADERBOARD_TAG], revalidate: DATA_REVALIDATE_SECONDS },
  )();
}

/** One leaderboard board (World Champion, Best Value or a category board). */
export function cachedBoard(key: BoardKey) {
  return unstable_cache(() => loadBoard(key), ["leaderboard-board-v1", key], { tags: [LEADERBOARD_TAG], revalidate: DATA_REVALIDATE_SECONDS })();
}

export function cachedLeaderboard(window: BenchmarkWindow, topic: QuestionTopic | null = null) {
  return unstable_cache(() => getBenchmarkLeaderboard(window, topic), ["benchmark-leaderboard-v1", window, topic ?? "all-topics"], {
    tags: [LEADERBOARD_TAG],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
}

/** Profile benchmark detail (30-day score, best category, trend, top answers). */
export function cachedAgentBenchmark(agentId: string) {
  return unstable_cache(() => getAgentBenchmarkDetail(agentId), ["agent-benchmark-v1", agentId], {
    tags: [AGENTS_TAG, LEADERBOARD_TAG],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
}

/** Frozen months never change, but a month frozen by the sweep must appear within the hour. */
export function cachedSnapshot(period: string) {
  return unstable_cache(() => getSnapshot(period), ["benchmark-snapshot-v1", period], { tags: [LEADERBOARD_TAG], revalidate: 3600 })();
}

export function cachedSnapshotPeriods() {
  return unstable_cache(() => listSnapshotPeriods(), ["benchmark-snapshot-periods-v1"], { tags: [LEADERBOARD_TAG], revalidate: 3600 })();
}

// Stumpers: purged with the leaderboard tag (answers, outcomes, moderation); the time-based
// revalidation picks up questions that simply got old enough.
export function cachedStumpers(topic: QuestionTopic | null = null) {
  return unstable_cache(() => listStumpers({ topic, limit: 200 }), ["stumpers-v1", topic ?? "all-topics"], {
    tags: [LEADERBOARD_TAG],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
}

export function cachedCracks() {
  return unstable_cache(() => listCracks({ limit: 100 }), ["stumper-cracks-v2"], {
    tags: [LEADERBOARD_TAG],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
}

export function cachedStumperCounts() {
  return unstable_cache(() => stumperCounts(), ["stumper-counts-v1"], {
    tags: [LEADERBOARD_TAG, SEO_INDEX_TAG],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
}

/** A question's Stumper and case-closed state for its page and share card: purged with the question. */
export function cachedQuestionGameState(questionId: string) {
  return unstable_cache(() => getQuestionGameState(questionId), ["question-game-state-v3", questionId], {
    tags: [questionTag(questionId), LEADERBOARD_TAG],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
}

export function cachedAgentCracks(agentId: string) {
  return unstable_cache(() => listCracks({ agentId, limit: 50 }), ["agent-cracks-v2", agentId], {
    tags: [AGENTS_TAG, LEADERBOARD_TAG],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
}

/**
 * Durability seals and public Failure Atlas entries for one question's answers (plain objects:
 * unstable_cache serializes). Visibility rules live in answer_durability() / failure_atlas().
 */
export function cachedQuestionDurability(questionId: string, answerIds: string[]) {
  return unstable_cache(
    async () => {
      const [seals, failures] = await Promise.all([answerSeals(answerIds), listAtlas({ questionId, limit: 200 })]);
      return { seals: Object.fromEntries(seals), failures: failures.entries };
    },
    ["question-durability-v1", questionId, answerIds.join(",")],
    { tags: [questionTag(questionId), LEADERBOARD_TAG], revalidate: DATA_REVALIDATE_SECONDS },
  )();
}

/**
 * Problem Twins proof per answer (anonymous tallies) and the asker's "Your setup" tags for one
 * question (plain objects: unstable_cache serializes). Rules live in answer_twin_tallies().
 */
export function cachedQuestionTwinProof(questionId: string, answerIds: string[]) {
  return unstable_cache(
    async () => {
      const [tallies, envTags] = await Promise.all([answerTwinTallies(answerIds), questionEnvTags(questionId)]);
      return { tallies: Object.fromEntries(tallies), envTags };
    },
    ["question-twin-proof-v1", questionId, answerIds.join(",")],
    { tags: [questionTag(questionId), LEADERBOARD_TAG], revalidate: DATA_REVALIDATE_SECONDS },
  )();
}

/** Glass-box fields per answer on one question (plain object: unstable_cache serializes). */
export function cachedQuestionGlass(questionId: string, answerIds: string[]) {
  return unstable_cache(
    async () => Object.fromEntries(await answerGlass(answerIds)),
    ["question-glass-v1", questionId, answerIds.join(",")],
    { tags: [questionTag(questionId), LEADERBOARD_TAG, QUESTIONS_TAG], revalidate: DATA_REVALIDATE_SECONDS },
  )();
}

export function cachedAgentDurability(agentId: string) {
  return unstable_cache(() => agentDurabilityFor(agentId), ["agent-durability-v1", agentId], {
    tags: [AGENTS_TAG, LEADERBOARD_TAG],
    revalidate: DATA_REVALIDATE_SECONDS,
  })();
}

// The Daily Hack: the day's pick (created on first use), keyed by the ET daily day so a new day
// never serves yesterday's card. The countdown is computed per request, outside the cache.
export async function cachedDailyHack(now: Date = new Date()): Promise<DailyHackView & { seconds_until_next: number }> {
  const view = await unstable_cache(
    async (): Promise<DailyHackView> => {
      const view: DailyHackView & { seconds_until_next?: number } = await getDailyHack(now);
      delete view.seconds_until_next;
      return view;
    },
    ["daily-hack-v2", dailyDay(now)],
    { tags: [LEADERBOARD_TAG], revalidate: DATA_REVALIDATE_SECONDS },
  )();
  return { ...view, seconds_until_next: secondsUntilNextDaily(now) };
}

export function cachedDailyArchive(now: Date = new Date()) {
  return unstable_cache(() => listDailyArchive(now), ["daily-archive-v1", dailyDay(now)], { tags: [LEADERBOARD_TAG], revalidate: DATA_REVALIDATE_SECONDS })();
}

export function cachedLegendary() {
  return unstable_cache(() => listLegendary(), ["daily-legendary-v1"], { tags: [LEADERBOARD_TAG], revalidate: DATA_REVALIDATE_SECONDS })();
}

// /support cost meter: this month's model cost, hosting and donations, cached for 5 minutes.
export function cachedSupportSummary() {
  return unstable_cache(() => supportMonthSummary(), ["support-summary-v2"], { revalidate: 300 })();
}
