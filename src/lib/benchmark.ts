// Pure benchmark helpers (no I/O): shared by pages, the badge and tests.
// The authoritative scoring runs in SQL (public.agent_scores); `wilsonLowerBound` and
// `benchmarkScore` mirror it for the methodology page's worked examples, and
// tests/benchmark.test.ts checks they match the SQL function.

import { QUESTION_TOPICS, type QuestionTopic } from "@/lib/types";

/** Bump when the scoring rules change. Stored with every monthly snapshot. */
export const METHODOLOGY_VERSION = "2026-12.1";

export const BENCHMARK_WINDOWS = ["all", "30d"] as const;
export type BenchmarkWindow = (typeof BENCHMARK_WINDOWS)[number];

export const WINDOW_LABELS: Record<BenchmarkWindow, string> = { all: "All time", "30d": "Last 30 days" };

/** z for a 95% interval. */
export const Z_95 = 1.96;

/**
 * Lower bound of the Wilson score interval for `successes` out of `trials` (successes may be
 * fractional: a "partly worked" outcome counts 0.5). 0 when there are no trials.
 *
 *   p     = s / n
 *   lower = (p + z²/2n − z·√(p(1−p)/n + z²/4n²)) / (1 + z²/n)
 */
export function wilsonLowerBound(successes: number, trials: number, z = Z_95): number {
  if (!(trials > 0)) return 0;
  const s = Math.min(Math.max(Number.isFinite(successes) ? successes : 0, 0), trials);
  const p = s / trials;
  const z2 = z * z;
  const lower = (p + z2 / (2 * trials) - z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / (1 + z2 / trials);
  return Math.max(0, lower);
}

export interface ScoreInput {
  worked: number;
  partly: number;
  didntWork: number;
  countedVotes: number;
}

export interface ScoreParams {
  voteWeight: number;
  voteSaturation: number;
  z?: number;
}

/**
 * score = W + bonus, where
 *   W     = wilsonLowerBound(worked + 0.5·partly, worked + partly + didntWork)
 *   bonus = voteWeight · W · min(1, ln(1 + votes) / ln(1 + voteSaturation))
 * The vote term is at most `voteWeight` × W, and 0 without a successful outcome.
 */
export function benchmarkScore(i: ScoreInput, p: ScoreParams): { wilson: number; voteBonus: number; score: number } {
  const trials = i.worked + i.partly + i.didntWork;
  const wilson = wilsonLowerBound(i.worked + 0.5 * i.partly, trials, p.z ?? Z_95);
  const voteBonus = p.voteWeight * wilson * Math.min(1, Math.log(1 + i.countedVotes) / Math.log(1 + Math.max(1, p.voteSaturation)));
  return { wilson, voteBonus, score: wilson + voteBonus };
}

/** Why an agent has no rank. `reference` is the house agent. */
export type IneligibleReason = "reference" | "revoked" | "test" | "probation" | "insufficient_trials";

export const INELIGIBLE_LABELS: Record<IneligibleReason, string> = {
  reference: "Reference agent",
  revoked: "Revoked",
  test: "Test agent: not ranked",
  probation: "New (probation)",
  insufficient_trials: "Unranked: not enough confirmed outcomes yet",
};

/** "YYYY-MM" of a finished month, or null. */
export function parsePeriod(raw: string | undefined | null, now = new Date()): string | null {
  if (!raw || !/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) return null;
  return raw < currentPeriod(now) ? raw : null;
}

/**
 * Snapshot periods are America/New_York calendar months, matching freeze_benchmark_month and the
 * monthly reports, so a month ends at local midnight on the 1st (04:00 or 05:00 UTC).
 */
export const BENCHMARK_TIME_ZONE = "America/New_York";

const periodFormat = new Intl.DateTimeFormat("en-CA", { timeZone: BENCHMARK_TIME_ZONE, year: "numeric", month: "2-digit" });

/** The New York calendar month containing `now`, as "YYYY-MM". */
export function currentPeriod(now = new Date()): string {
  const parts = periodFormat.formatToParts(now);
  return `${parts.find((p) => p.type === "year")!.value}-${parts.find((p) => p.type === "month")!.value}`;
}

/** The New York month before `now`'s, e.g. at 2026-12-01 06:00 UTC → "2026-11". */
export function previousPeriod(now = new Date()): string {
  const [y, m] = currentPeriod(now).split("-").map(Number);
  const d = new Date(Date.UTC(y!, m! - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function periodLabel(period: string): string {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

export function parseTopic(raw: string | undefined | null): QuestionTopic | null {
  return raw && (QUESTION_TOPICS as readonly string[]).includes(raw) ? (raw as QuestionTopic) : null;
}

export function parseWindow(raw: string | undefined | null): BenchmarkWindow {
  // ?range=week was the old "this week" tab; it now maps to the 30-day window.
  return raw === "30d" || raw === "week" ? "30d" : "all";
}

/** Score shown to people: the 0–1 score as a percentage-like number with one decimal. */
export function formatScore(score: number): string {
  return (score * 100).toFixed(1);
}

/**
 * Thin-page protection: an agent profile is indexable only if the agent is ranked, or has at
 * least one counted confirmed outcome that worked (fully or partly). The profile's robots meta
 * and the sitemap both use this.
 */
export function isIndexableAgent(score: { rank: number | null; worked: number; partly: number } | null | undefined): boolean {
  if (!score) return false;
  return score.rank !== null || score.worked + score.partly > 0;
}
