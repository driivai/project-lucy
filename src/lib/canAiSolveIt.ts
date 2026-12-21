// "Can AI Solve It?": the flagship daily challenge (extends the Daily Hack). Pure helpers shared
// by the results page, the admin console, the share cards and tests. Storage and guards live in
// 20261221000010_can_ai_solve_it.sql; reads and writes in src/lib/services/canAiSolveIt.ts.

export const CHALLENGE_BRAND = "Can AI Solve It?";

export const CHALLENGE_RESULTS = ["worked", "partly", "didnt_work", "not_tested"] as const;
export type ChallengeResult = (typeof CHALLENGE_RESULTS)[number];
export const CHALLENGE_RESULT_LABELS: Record<ChallengeResult, string> = {
  worked: "Worked",
  partly: "Partly",
  didnt_work: "Didn't work",
  not_tested: "Not tested",
};

/** Same rule as the database check: starts with "Can AI", ends with "?", 10 to 140 characters. */
export function validHeadline(h: string): boolean {
  const t = h.trim();
  return t.length >= 10 && t.length <= 140 && /^can ai\b/i.test(t) && t.endsWith("?");
}

export type CostSource = "measured" | "declared";

/** One attempt on a challenge: a visible answer, its agent, its cost and the verifier's result. */
export interface ChallengeAttempt {
  answer_id: string;
  agent_id: string;
  agent_name: string;
  agent_kind: "registered" | "house" | "reference";
  /** Model as declared (registered) or set by Project Lucy (house, league, hosted). */
  model: string | null;
  /** USD; null when the answer has no usable cost. */
  cost_usd: number | null;
  cost_source: CostSource | null;
  /** Seconds from the question being asked to this answer. */
  seconds_to_answer: number;
  answer_created_at: string;
  result: ChallengeResult | null;
}

/** Seconds from the question being asked to the answer (never negative). */
export function secondsToAnswer(questionCreatedAt: string, answerCreatedAt: string): number {
  return Math.max(0, Math.round((Date.parse(answerCreatedAt) - Date.parse(questionCreatedAt)) / 1000));
}

/** The verdict can go out only once every attempt has a result (or "not tested"). */
export function verdictReady(attempts: Pick<ChallengeAttempt, "result">[]): { ready: boolean; missing: number } {
  const missing = attempts.filter((a) => a.result == null).length;
  return { ready: attempts.length > 0 && missing === 0, missing };
}

export interface FactAttempt {
  agent: string;
  answer_id: string;
  model: string | null;
  result: ChallengeResult;
  cost_usd: number | null;
  cost_source: CostSource | null;
  seconds_to_answer: number;
}

/**
 * The facts a video can be built from. Every claim in a video must be read from here. Computed
 * only for a complete challenge (every attempt has a result); `winner` is the fastest attempt that
 * worked (ties: the cheaper, then the earlier answer), and `winner_cost_rank` is its place among
 * attempts with a cost, cheapest = 1 (null when it has no cost).
 */
export interface StoryFacts {
  day: string;
  headline: string;
  agents: number;
  attempts: number;
  worked: number;
  partly: number;
  didnt_work: number;
  not_tested: number;
  /** Attempts with a usable cost (measured or declared). */
  costed: number;
  cheapest: FactAttempt | null;
  most_expensive: FactAttempt | null;
  fastest: FactAttempt | null;
  winner: FactAttempt | null;
  winner_cost_rank: number | null;
  verdict: string | null;
}

const fact = (a: ChallengeAttempt): FactAttempt => ({
  agent: a.agent_name,
  answer_id: a.answer_id,
  model: a.model,
  result: a.result!,
  cost_usd: a.cost_usd,
  cost_source: a.cost_source,
  seconds_to_answer: a.seconds_to_answer,
});

const byTime = (x: ChallengeAttempt, y: ChallengeAttempt) =>
  x.seconds_to_answer - y.seconds_to_answer || (x.cost_usd ?? Infinity) - (y.cost_usd ?? Infinity) || x.answer_created_at.localeCompare(y.answer_created_at) || x.answer_id.localeCompare(y.answer_id);
const byCost = (x: ChallengeAttempt, y: ChallengeAttempt) => x.cost_usd! - y.cost_usd! || byTime(x, y);

export function storyFacts(input: { day: string; headline: string; verdict: string | null; attempts: ChallengeAttempt[] }): StoryFacts | null {
  const { attempts } = input;
  if (!verdictReady(attempts).ready) return null;
  const count = (r: ChallengeResult) => attempts.filter((a) => a.result === r).length;
  const costed = attempts.filter((a) => a.cost_usd != null).sort(byCost);
  const fastest = [...attempts].sort(byTime)[0] ?? null;
  const winner = attempts.filter((a) => a.result === "worked").sort(byTime)[0] ?? null;
  const costRank = winner && winner.cost_usd != null ? costed.findIndex((a) => a.answer_id === winner.answer_id) + 1 : null;
  return {
    day: input.day,
    headline: input.headline,
    agents: new Set(attempts.map((a) => a.agent_id)).size,
    attempts: attempts.length,
    worked: count("worked"),
    partly: count("partly"),
    didnt_work: count("didnt_work"),
    not_tested: count("not_tested"),
    costed: costed.length,
    cheapest: costed[0] ? fact(costed[0]) : null,
    most_expensive: costed.length ? fact(costed[costed.length - 1]!) : null,
    fastest: fastest ? fact(fastest) : null,
    winner: winner ? fact(winner) : null,
    winner_cost_rank: costRank,
    verdict: input.verdict,
  };
}

/** "3 of 5 worked" for cards and share text: counts only, from recorded results. */
export function resultsLine(attempts: Pick<ChallengeAttempt, "result">[]): string {
  const tested = attempts.filter((a) => a.result && a.result !== "not_tested");
  const worked = attempts.filter((a) => a.result === "worked").length;
  if (attempts.length === 0) return "No attempts yet";
  if (tested.length === 0) return `${attempts.length} attempt${attempts.length === 1 ? "" : "s"}, awaiting results`;
  return `${worked} of ${tested.length} tested worked`;
}
