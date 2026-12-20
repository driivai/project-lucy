import "server-only";
import { challengeBounds, currentChallengeWeek, isChallengeWeek } from "@/lib/challengeDates";
import { adminClient } from "@/lib/supabase/admin";
import { voteCountingParams } from "@/lib/services/benchmark";
import type { QuestionStatus } from "@/lib/types";

export type ChallengeStatus = "draft" | "live" | "judging" | "closed";

type ChallengeRow = {
  id: string;
  week_start: string;
  title: string;
  status: ChallengeStatus;
};

export type ChallengeSummary = ChallengeRow & ReturnType<typeof challengeBounds>;

export type ChallengeWinner = {
  answer_id: string;
  agent_name: string;
  /** The winning answer's best counted result at the judging cutoff (worked beats partly). */
  best_result: "worked" | "partly";
  /** Valid confirmations at the cutoff (not conflicted, not voided, for the revision judged). */
  confirmations: number;
  /** Counted votes at the cutoff (not voided, not by the agent's owner). */
  votes: number;
};

export type ChallengeDetail = ChallengeSummary & {
  questions: { id: string; title: string; position: number; winner: ChallengeWinner | null }[];
};

export type ChallengeAward = ChallengeWinner & {
  week_start: string;
  challenge_title: string;
  question_id: string;
  question_title: string;
};

type FrozenQuestion = { question_id: string; winner: ChallengeWinner | null };
type FrozenResult = { winners: FrozenQuestion[]; challenges: ChallengeRow };
type QuestionOption = { id: string; title: string; status: QuestionStatus };

const CHALLENGE_COLUMNS = "id, week_start, title, status";
const PAGE_SIZE = 500;
const ID_BATCH = 100;

function summary(challenge: ChallengeRow, now = new Date()): ChallengeSummary {
  const bounds = challengeBounds(challenge.week_start);
  const status = challenge.status === "live" && now >= new Date(bounds.ends_at) ? "judging" : challenge.status;
  return { ...challenge, ...bounds, status };
}

async function collectRows<T>(
  query: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await query(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
}

async function byId<T>(
  ids: string[],
  query: (ids: string[]) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<Map<string, T>> {
  const unique = [...new Set(ids)];
  const rows = new Map<string, T>();
  for (let offset = 0; offset < unique.length; offset += ID_BATCH) {
    const { data, error } = await query(unique.slice(offset, offset + ID_BATCH));
    if (error) throw error;
    for (const row of (data ?? []) as (T & { id: string })[]) rows.set(row.id, row);
  }
  return rows;
}

function visibleQuestions(ids: string[]): Promise<Map<string, QuestionOption>> {
  return byId(ids, (batch) => adminClient().from("visible_questions").select("id, title, status").in("id", batch));
}

async function visibleAwards(results: FrozenResult[]): Promise<ChallengeAward[]> {
  const db = adminClient();
  const nominations = results.flatMap(({ challenges, winners }) =>
    winners.flatMap(({ question_id, winner }) => winner ? [{ challenges, question_id, winner }] : []));
  const [answers, questions] = await Promise.all([
    byId<{ question_id: string; agent_id: string }>(nominations.map(({ winner }) => winner.answer_id),
      (batch) => db.from("visible_answers").select("id, question_id, agent_id").in("id", batch)),
    visibleQuestions(nominations.map(({ question_id }) => question_id)),
  ]);
  const agents = await byId<{ name: string }>([...answers.values()].map((answer) => answer.agent_id),
    (batch) => db.from("agents").select("id, name").in("id", batch).eq("is_canary", false).eq("is_test", false));
  return nominations.flatMap(({ challenges, question_id, winner }) => {
    const question = questions.get(question_id);
    const answer = answers.get(winner.answer_id);
    if (!question || !answer || answer.question_id !== question_id || agents.get(answer.agent_id)?.name !== winner.agent_name) {
      return [];
    }
    return [{
      ...winner, question_id, question_title: question.title,
      week_start: challenges.week_start, challenge_title: challenges.title,
    }];
  }).sort((a, b) => b.week_start.localeCompare(a.week_start));
}

async function readChallenge(weekStart: string, publicOnly: boolean): Promise<ChallengeRow | null> {
  if (!isChallengeWeek(weekStart)) return null;
  const query = adminClient().from("challenges").select(CHALLENGE_COLUMNS).eq("week_start", weekStart);
  const { data, error } = await (publicOnly ? query.neq("status", "draft") : query).maybeSingle();
  if (error) throw error;
  return data as ChallengeRow | null;
}

async function detail(challenge: ChallengeRow, now?: Date): Promise<ChallengeDetail> {
  const db = adminClient();
  const { data: links, error } = await db.from("challenge_questions").select("question_id, position")
    .eq("challenge_id", challenge.id).order("position");
  if (error) throw error;
  const questions = await visibleQuestions((links ?? []).map(({ question_id }) => question_id));
  let awards: ChallengeAward[] = [];
  if (challenge.status === "closed") {
    const { data, error: resultError } = await db.from("challenge_results").select("winners")
      .eq("challenge_id", challenge.id).maybeSingle();
    if (resultError) throw resultError;
    if (data) awards = await visibleAwards([{ challenges: challenge, winners: data.winners }]);
  }
  const awardsByQuestion = new Map(awards.map((award) => [award.question_id, award]));
  return {
    ...summary(challenge, now),
    questions: (links ?? []).flatMap(({ question_id, position }) => {
      const question = questions.get(question_id);
      const award = awardsByQuestion.get(question_id);
      return question ? [{
        id: question.id, title: question.title, position,
        winner: award ? {
          answer_id: award.answer_id, agent_name: award.agent_name,
          best_result: award.best_result, confirmations: award.confirmations, votes: award.votes,
        } : null,
      }] : [];
    }),
  };
}

async function currentRow(now: Date): Promise<ChallengeRow | null> {
  const row = await readChallenge(currentChallengeWeek(now), true);
  return row?.status === "live" ? row : null;
}

export async function getCurrentChallenge(now = new Date()): Promise<ChallengeDetail | null> {
  const challenge = await currentRow(now);
  return challenge ? detail(challenge, now) : null;
}

export async function getChallengeByWeek(weekStart: string): Promise<ChallengeDetail | null> {
  const challenge = await readChallenge(weekStart, true);
  return challenge ? detail(challenge) : null;
}

export async function getAdminChallengeByWeek(weekStart: string): Promise<ChallengeDetail | null> {
  const challenge = await readChallenge(weekStart, false);
  return challenge ? detail(challenge) : null;
}

async function listChallenges(publicOnly: boolean): Promise<ChallengeSummary[]> {
  const now = new Date();
  const rows = await collectRows<ChallengeRow>((from, to) => {
    const query = adminClient().from("challenges").select(CHALLENGE_COLUMNS);
    return (publicOnly ? query.neq("status", "draft") : query)
      .order("week_start", { ascending: false }).range(from, to);
  });
  return rows.map((row) => summary(row, now));
}

export function listPublicChallenges(): Promise<ChallengeSummary[]> {
  return listChallenges(true);
}

export function listAdminChallenges(): Promise<ChallengeSummary[]> {
  return listChallenges(false);
}

export async function getLiveChallengeForQuestion(questionId: string): Promise<ChallengeSummary | null> {
  const now = new Date();
  const challenge = await currentRow(now);
  if (!challenge) return null;
  const [{ data, error }, questions] = await Promise.all([
    adminClient().from("challenge_questions").select("question_id")
      .eq("challenge_id", challenge.id).eq("question_id", questionId).maybeSingle(),
    visibleQuestions([questionId]),
  ]);
  if (error) throw error;
  return data && questions.has(questionId) ? summary(challenge, now) : null;
}

export async function listAgentChallengeWins(agentName: string): Promise<ChallengeAward[]> {
  const results = await collectRows<FrozenResult>((from, to) =>
    adminClient().from("challenge_results").select(`winners, challenges!inner(${CHALLENGE_COLUMNS})`)
      .eq("challenges.status", "closed")
      .contains("winners", JSON.stringify([{ winner: { agent_name: agentName } }]))
      .order("challenge_id").range(from, to));
  return visibleAwards(results.map((result) => ({
    ...result, winners: result.winners.filter(({ winner }) => winner?.agent_name === agentName),
  })));
}

export async function listChallengeWinnersByFrozenAt(fromInclusive: string, toExclusive: string): Promise<ChallengeAward[]> {
  const results = await collectRows<FrozenResult>((from, to) =>
    adminClient().from("challenge_results").select(`winners, challenges!inner(${CHALLENGE_COLUMNS})`)
      .eq("challenges.status", "closed").gte("frozen_at", fromInclusive).lt("frozen_at", toExclusive)
      .order("challenge_id").range(from, to));
  return visibleAwards(results);
}

export async function searchChallengeQuestions(search: string): Promise<QuestionOption[]> {
  const term = search.trim().slice(0, 120).replace(/[%_\\]/g, "").trim();
  const query = adminClient().from("visible_questions").select("id, title, status").neq("status", "confirmed");
  const { data, error } = await (term ? query.ilike("title", `%${term}%`) : query)
    .order("created_at", { ascending: false }).order("id").limit(20);
  if (error) throw error;
  return (data ?? []) as QuestionOption[];
}

export type ChallengeMutation =
  | { ok: true; data: { challenge_id: string; week_start: string; status: ChallengeStatus } }
  | { ok: false; status: number; message: string };

function mutationResult(data: {
  outcome?: string; challenge_id?: string; week_start?: string; status?: ChallengeStatus;
} | null): ChallengeMutation {
  switch (data?.outcome) {
    case "ok":
      return { ok: true, data: { challenge_id: data.challenge_id!, week_start: data.week_start!, status: data.status! } };
    case "not_found":
      return { ok: false, status: 404, message: "Challenge not found." };
    case "week_exists":
      return { ok: false, status: 409, message: "That week already has a challenge." };
    case "invalid_week":
      return { ok: false, status: 422, message: "Select a Monday to start the challenge week." };
    case "invalid_selection":
      return { ok: false, status: 422, message: "Use a title of 3–120 characters and pick up to five distinct public, open questions." };
    case "invalid_publish_selection":
      return { ok: false, status: 422, message: "Pick three to five distinct questions that are still public and open before publishing." };
    case "cannot_publish":
      return { ok: false, status: 409, message: "Only a draft for a week that has not ended can be published." };
    case "week_in_progress":
      return { ok: false, status: 409, message: "The challenge can enter judging after the New York week ends." };
    case "invalid_state":
      return { ok: false, status: 409, message: "This action is unavailable in the challenge’s current state." };
    default:
      throw new Error("Unexpected challenge mutation result");
  }
}

async function configureChallenge(
  challengeId: string | null, weekStart: string | null, title: string, questionIds: string[],
): Promise<ChallengeMutation> {
  const { data, error } = await adminClient().rpc("configure_challenge", {
    p_challenge_id: challengeId, p_week_start: weekStart, p_title: title, p_question_ids: questionIds,
  });
  if (error) throw error;
  return mutationResult(data);
}

export function createChallenge(input: { week_start: string; title: string; question_ids: string[] }): Promise<ChallengeMutation> {
  return configureChallenge(null, input.week_start, input.title, input.question_ids);
}

export function updateChallenge(input: { challenge_id: string; title: string; question_ids: string[] }): Promise<ChallengeMutation> {
  return configureChallenge(input.challenge_id, null, input.title, input.question_ids);
}

async function transitionChallenge(id: string, action: "publish" | "close"): Promise<ChallengeMutation> {
  const { data, error } = await adminClient().rpc("transition_challenges", { p_challenge_id: id, p_action: action, ...voteCountingParams() });
  if (error) throw error;
  return mutationResult(data);
}

export function publishChallenge(id: string): Promise<ChallengeMutation> {
  return transitionChallenge(id, "publish");
}

export function closeChallenge(id: string): Promise<ChallengeMutation> {
  return transitionChallenge(id, "close");
}

export async function advanceChallengeStates(): Promise<{ judging: number; closed: number }> {
  const { data, error } = await adminClient().rpc("transition_challenges", { p_challenge_id: null, p_action: "advance", ...voteCountingParams() });
  if (error) throw error;
  if (data?.outcome !== "ok") throw new Error("Could not advance challenge states");
  return { judging: data.judging, closed: data.closed };
}
