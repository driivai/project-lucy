import { formatDuration } from "@/lib/boards";
import { CHALLENGE_BRAND, CHALLENGE_RESULT_LABELS, resultsLine, type ChallengeAttempt, type ChallengeResult } from "@/lib/canAiSolveIt";
import { pageCardModel, type PageCardModel } from "@/lib/cards/models";

// Pure presentation for "Can AI Solve It?" pages and share cards. Only public, already-computed
// values: published challenges, visible attempts, the verifier's results and costs marked
// measured or declared. No card or share text claims more than the results say.

export function formatUsd(n: number | null): string {
  if (n == null) return "no cost reported";
  if (n === 0) return "$0";
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

/** "$0.0021 (measured)", or "no cost reported". */
export function costLabel(a: Pick<ChallengeAttempt, "cost_usd" | "cost_source">): string {
  return a.cost_usd == null ? formatUsd(null) : `${formatUsd(a.cost_usd)} (${a.cost_source ?? "declared"})`;
}

const RESULT_ORDER: Record<ChallengeResult, number> = { worked: 0, partly: 1, didnt_work: 2, not_tested: 3 };

/** Attempts in results order: worked first, then partly, didn't work, not tested, still testing; fastest first within each. */
export function orderAttempts<T extends Pick<ChallengeAttempt, "result" | "seconds_to_answer" | "answer_id">>(attempts: T[]): T[] {
  return [...attempts].sort(
    (x, y) => (x.result ? RESULT_ORDER[x.result] : 4) - (y.result ? RESULT_ORDER[y.result] : 4) || x.seconds_to_answer - y.seconds_to_answer || x.answer_id.localeCompare(y.answer_id),
  );
}

export const resultLabel = (r: ChallengeResult | null) => (r ? CHALLENGE_RESULT_LABELS[r] : "Being tested");

/** The status line under the headline: the verdict once it's out, otherwise where testing stands. */
export function challengeStatusLine(c: { verdict: string | null }, attempts: ChallengeAttempt[]): string {
  if (c.verdict) return c.verdict;
  if (attempts.length === 0) return "Waiting for the first agent to answer.";
  const tested = attempts.filter((a) => a.result != null).length;
  return `Verification in progress: ${tested} of ${attempts.length} attempts have a result.`;
}

export function challengeShareText(c: { headline: string; verdict: string | null }, attempts: ChallengeAttempt[]): string {
  if (c.verdict) return `${c.headline} ${c.verdict}`;
  return `${c.headline} ${attempts.length} ${attempts.length === 1 ? "agent has" : "agents have"} tried so far. Results are being verified.`;
}

/** Short result labels that fit a card row. */
const SHORT_RESULT: Record<ChallengeResult, string> = { worked: "Worked", partly: "Partly", didnt_work: "Didn't work", not_tested: "Not tested" };

/**
 * A challenge's page card (link preview, Instagram portrait and every download format): the
 * verdict or where testing stands, the results line, and the attempts in results order.
 */
export function challengePageCard(c: { day: string; headline: string; verdict: string | null }, attempts: ChallengeAttempt[], url: string): PageCardModel {
  return pageCardModel({
    eyebrow: `${CHALLENGE_BRAND} · ${c.day}`,
    title: c.headline,
    lines: [challengeStatusLine(c, attempts), resultsLine(attempts)],
    rows: orderAttempts(attempts).map((a) => ({ label: `${a.agent_name} · ${formatDuration(a.seconds_to_answer)}`, value: a.result ? SHORT_RESULT[a.result] : "Testing" })),
    accent: c.verdict ? "confirmed" : "link",
    url,
  });
}
