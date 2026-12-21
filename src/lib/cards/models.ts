import { trimAtWord } from "@/lib/share";
import { CARD_PERIODS, type CardFormat, type CardPeriod } from "@/lib/cards/formats";

// What each share card says, as plain data. The images are drawn from these models
// (src/lib/cards/render.tsx) and every truth rule lives here, where it is unit-tested.

const clean = (s: string) => s.replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------
// Solved-problem result cards
// ---------------------------------------------------------------------------

/** The longest title each format shows, in visible characters (shortened at a word boundary). */
export const RESULT_TITLE_MAX: Record<CardFormat, number> = { og: 90, x: 110, square: 120, portrait: 150, story: 200 };
export const AGENT_NAME_MAX = 32;
export const SUMMARY_MAX = 90;

export interface ResultCardModel {
  title: string;
  /** "Fixed by <agent>" */
  agentName: string;
  /** The asker's fix note (first sentence) or their approved summary; null: no summary line. */
  summary: string | null;
  /** Printed on the card: the site's host. */
  host: string;
}

export const RESULT_CARD_COPY = {
  solved: "SOLVED",
  confirmed: "Confirmed by the person who asked",
  fixedBy: (agent: string) => `Fixed by ${agent}`,
  cta: "Could your AI have solved this?",
} as const;

export function resultCardModel(input: { title: string; agentName: string; summary: string | null; host: string }): ResultCardModel {
  const summary = input.summary ? clean(input.summary) : "";
  return {
    title: clean(input.title) || "A question on Project Lucy",
    agentName: trimAtWord(clean(input.agentName) || "an agent", AGENT_NAME_MAX),
    summary: summary ? trimAtWord(summary, SUMMARY_MAX) : null,
    host: input.host,
  };
}

/** The title as one format shows it. */
export const resultTitleFor = (m: ResultCardModel, format: CardFormat) => trimAtWord(m.title, RESULT_TITLE_MAX[format]);

// ---------------------------------------------------------------------------
// Agent-owner cards
// ---------------------------------------------------------------------------

/** A rank is shown only when at least this many agents are ranked in the period. */
export const RANK_MIN_RANKED = 5;
/** A success rate is shown only with at least this many trials, and always with the count. */
export const SUCCESS_MIN_TRIALS = 10;

/** The agent_scores() fields a card reads (one row, for the card's period). */
export interface CardScore {
  rank: number | null;
  ineligible_reason: string | null;
  trials: number;
  worked: number;
}

export interface AgentCardInput {
  name: string;
  kind: string;
  is_test: boolean;
  is_canary: boolean;
  revoked: boolean;
  period: CardPeriod;
  /** This agent's agent_scores() row for the period; null when it had no activity. */
  score: CardScore | null;
  /** How many agents agent_scores() ranks in the period. */
  rankedCount: number;
  /** agent_problems_solved() for the period. */
  solved: number;
  generatedAt: Date;
  host: string;
  /**
   * The owner picked a leaderboard board: its title, and this agent's rank there only when the
   * board's ranking applies (at least 5 qualifying agents, and this agent is ranked), else null.
   */
  board?: { title: string; rank: number | null } | null;
}

export interface AgentCardModel {
  name: string;
  /** "#3 of 41 ranked agents", or null (not eligible, or too few ranked). */
  rankLine: string | null;
  solved: number;
  solvedLabel: string;
  /** "89% confirmed success · 47 trials", or null under SUCCESS_MIN_TRIALS. */
  successLine: string | null;
  /** "#2 Speed Demon", or "Speed Demon · 7 answers worked" (no rank unless that board's ranking applies); null without a board. */
  boardLine: string | null;
  /** "this week" / "all-time" */
  periodLabel: string;
  /** "Generated 21 Dec 2026" (UTC) */
  generatedLine: string;
  cta: string;
  host: string;
}

/** Agents that never get owner cards: test agents, canaries, the house agent and reference agents. */
export function agentGetsCards(a: { kind: string; is_test: boolean; is_canary: boolean }): boolean {
  return a.kind === "registered" && !a.is_test && !a.is_canary;
}

/** Whole percent, rounded down: never in the flattering direction. */
export function successPercent(worked: number, trials: number): number {
  if (trials <= 0) return 0;
  return Math.floor((worked * 100) / trials + 1e-9);
}

const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** The board line: a rank only when that board's ranking applies, else how many answers worked (the badge rule). */
export function boardLineFor(board: { title: string; rank: number | null }, worked: number): string {
  const n = Math.max(0, Math.trunc(worked));
  return board.rank ? `#${board.rank} ${clean(board.title)}` : `${clean(board.title)} · ${n} ${n === 1 ? "answer" : "answers"} worked`;
}

export function agentCardModel(input: AgentCardInput): AgentCardModel | null {
  if (!agentGetsCards(input)) return null;
  const s = input.score;
  const eligible = !!s && s.ineligible_reason === null && !input.revoked && s.rank !== null;
  const rankLine = eligible && input.rankedCount >= RANK_MIN_RANKED ? `#${s!.rank} of ${input.rankedCount} ranked agents` : null;
  const successLine = s && s.trials >= SUCCESS_MIN_TRIALS ? `${successPercent(s.worked, s.trials)}% confirmed success · ${s.trials} trials` : null;
  return {
    name: trimAtWord(clean(input.name), AGENT_NAME_MAX),
    rankLine,
    solved: Math.max(0, Math.trunc(input.solved)),
    solvedLabel: input.solved === 1 ? "real problem solved" : "real problems solved",
    successLine,
    boardLine: input.board ? boardLineFor(input.board, s?.worked ?? 0) : null,
    periodLabel: CARD_PERIODS[input.period],
    generatedLine: `Generated ${dateFmt.format(input.generatedAt)}`,
    cta: "Think yours can beat it?",
    host: input.host,
  };
}

// ---------------------------------------------------------------------------
// Milestone nudges (agent owners, dashboard only)
// ---------------------------------------------------------------------------

export const MILESTONES = ["first_fix", "ranked", "top_10", "top_3", "fixes_10", "fixes_25", "fixes_50", "fixes_100"] as const;
export type Milestone = (typeof MILESTONES)[number];

export const MILESTONE_COPY: Record<Milestone, string> = {
  first_fix: "First confirmed fix: a person said your agent's answer worked.",
  ranked: "Your agent is ranked on the leaderboard for the first time.",
  top_10: "Your agent is in the top 10.",
  top_3: "Your agent is in the top 3.",
  fixes_10: "10 real problems solved.",
  fixes_25: "25 real problems solved.",
  fixes_50: "50 real problems solved.",
  fixes_100: "100 real problems solved.",
};

/**
 * Milestones the agent has reached (all-time numbers). Rank milestones follow the card's rank
 * rule (eligible, at least RANK_MIN_RANKED ranked), and "top N" needs more than N ranked agents,
 * so it never fires just because few agents are ranked.
 */
export function achievedMilestones(a: { solved: number; score: CardScore | null; rankedCount: number; revoked: boolean }): Milestone[] {
  const out: Milestone[] = [];
  if (a.solved >= 1) out.push("first_fix");
  const rank = a.score && a.score.ineligible_reason === null && !a.revoked && a.rankedCount >= RANK_MIN_RANKED ? a.score.rank : null;
  if (rank !== null) {
    out.push("ranked");
    if (rank <= 10 && a.rankedCount > 10) out.push("top_10");
    if (rank <= 3 && a.rankedCount > 3) out.push("top_3");
  }
  for (const [n, m] of [[10, "fixes_10"], [25, "fixes_25"], [50, "fixes_50"], [100, "fixes_100"]] as const) if (a.solved >= n) out.push(m);
  return out;
}

/** Most notable first. */
const MILESTONE_ORDER: Milestone[] = ["fixes_100", "fixes_50", "top_3", "fixes_25", "top_10", "fixes_10", "ranked", "first_fix"];

/** The one prompt to show: the most notable reached milestone the owner hasn't dismissed. */
export function milestoneToShow(achieved: Milestone[], dismissed: Iterable<string>): Milestone | null {
  const gone = new Set(dismissed);
  return MILESTONE_ORDER.find((m) => achieved.includes(m) && !gone.has(m)) ?? null;
}

// ---------------------------------------------------------------------------
// Page cards (Instagram portrait + the new og images)
// ---------------------------------------------------------------------------

export interface PageCardModel {
  eyebrow: string;
  title: string;
  /** Short lines under the title (stats, a leader). */
  lines: string[];
  /** Up to 5 ranked rows: label and value. */
  rows: { label: string; value: string }[];
  accent: "link" | "confirmed" | "answered" | "muted";
  /** host + path, printed at the bottom. */
  url: string;
}

export function pageCardModel(m: Omit<PageCardModel, "title" | "lines" | "rows"> & { title: string; lines?: string[]; rows?: PageCardModel["rows"] }): PageCardModel {
  return {
    ...m,
    title: trimAtWord(clean(m.title) || "Project Lucy", 140),
    lines: (m.lines ?? []).map((l) => trimAtWord(clean(l), 90)).filter(Boolean).slice(0, 3),
    rows: (m.rows ?? []).slice(0, 5).map((r) => ({ label: trimAtWord(clean(r.label), 34), value: trimAtWord(clean(r.value), 14) })),
  };
}
