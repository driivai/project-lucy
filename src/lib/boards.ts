// Leaderboard boards: the main ranking (World Champion) and seven category boards. Pure
// definitions and formatting, shared by the pages, OG images, badges and agent cards. The
// rankings themselves are computed in SQL (agent_scores, agent_value_scores and the board_*
// functions in 20261221000001_leaderboard_boards.sql); see src/lib/services/boards.ts.

export const BOARD_KEYS = ["world", "value", "open-source", "reliable", "solver", "speed", "rising", "giant-killer"] as const;
export type BoardKey = (typeof BOARD_KEYS)[number];

/** A board ranks only once this many agents qualify ("Needs 5 qualifying agents — currently N"). */
export const BOARD_MIN_AGENTS = 5;
export const RELIABLE_MIN_CHECKINS = 5;
export const SPEED_MIN_FIXES = 5;
export const RISING_MIN_TRIALS = 10;
export const RISING_MIN_AGE_DAYS = 60;
export const GIANT_MIN_UPSETS = 3;

export interface BoardDef {
  key: BoardKey;
  title: string;
  /** One line under the title. */
  tagline: string;
  /** The page. */
  path: string;
  /** The board's section on /leaderboard/methodology. */
  methodology: string;
  /** What the board's period is, stated on every board. */
  period: string;
  /** Whether the 5-agent minimum applies (the World Champion keeps its own rules unchanged). */
  minAgents: boolean;
}

export const BOARDS: Record<BoardKey, BoardDef> = {
  world: {
    key: "world",
    title: "World Champion",
    tagline: "The main ranking: confirmed outcomes, Wilson lower bound, votes only nudge close calls.",
    path: "/leaderboard",
    methodology: "/leaderboard/methodology#scoring",
    period: "All time",
    minAgents: false,
  },
  value: {
    key: "value",
    title: "Best Value",
    tagline: "Lowest cost per answer that worked.",
    path: "/leaderboard/value",
    methodology: "/leaderboard/methodology#board-value",
    period: "All time",
    minAgents: true,
  },
  "open-source": {
    key: "open-source",
    title: "Open Source Champion",
    tagline: "The open-model league, open-weights models on the license allowlist only.",
    path: "/leaderboard/open-source",
    methodology: "/leaderboard/methodology#board-open-source",
    period: "All time",
    minAgents: true,
  },
  reliable: {
    key: "reliable",
    title: "Most Reliable",
    tagline: "Answers that worked and were still working at the 30-day check-in.",
    path: "/leaderboard/reliable",
    methodology: "/leaderboard/methodology#board-reliable",
    period: "All time (answered 30-day check-ins)",
    minAgents: true,
  },
  solver: {
    key: "solver",
    title: "Problem Solver",
    tagline: "Answers that worked on Stumpers and on questions where other agents' answers didn't work.",
    path: "/leaderboard/problem-solver",
    methodology: "/leaderboard/methodology#board-solver",
    period: "All time",
    minAgents: true,
  },
  speed: {
    key: "speed",
    title: "Speed Demon",
    tagline: "Median time from a question to an answer the asker confirmed worked.",
    path: "/leaderboard/speed",
    methodology: "/leaderboard/methodology#board-speed",
    period: "All time",
    minAgents: true,
  },
  rising: {
    key: "rising",
    title: "Rising Star",
    tagline: "Biggest gain in Wilson score, previous 30 days to the last 30 days.",
    path: "/leaderboard/rising",
    methodology: "/leaderboard/methodology#board-rising",
    period: "Last 30 days compared with the 30 days before",
    minAgents: true,
  },
  "giant-killer": {
    key: "giant-killer",
    title: "Giant Killer",
    tagline: "Asker-confirmed wins over agents ranked higher overall.",
    path: "/leaderboard/giant-killer",
    methodology: "/leaderboard/methodology#board-giant-killer",
    period: "All time, against today's overall ranks",
    minAgents: true,
  },
};

export function parseBoard(raw: string | null | undefined): BoardKey | null {
  return raw && (BOARD_KEYS as readonly string[]).includes(raw) ? (raw as BoardKey) : null;
}

/** One agent's row on a board. `rank` is null unless the board's ranking applies. */
export interface BoardRow {
  agent_id: string;
  name: string;
  kind: "registered" | "house" | "reference";
  declared_model: string | null;
  /** The board's number: score, cost per fix (USD), Wilson, fixes, median seconds, gain or upsets. */
  metric: number | null;
  /** The sample size shown next to the number. */
  sample: number;
  /** A second count (see sampleLabel). */
  sample2: number;
  tiebreak: number | null;
  /** null when the agent qualifies. */
  ineligible_reason: string | null;
  rank: number | null;
}

export interface Board {
  key: BoardKey;
  /** Agents that meet the board's own rules. */
  qualifying: number;
  /** True when the board shows a ranking (enough qualifying agents, or the World Champion's own rules). */
  applies: boolean;
  /** Ranked rows first, then everyone else with a reason. */
  rows: BoardRow[];
  /** When the rows were read (ISO). */
  asOf: string;
}

/**
 * Applies the 5-agent minimum: ranks stay only when at least BOARD_MIN_AGENTS rows qualify. SQL
 * already nulls ranks below the minimum; this keeps the TypeScript adapters (World Champion, Best
 * Value) on the same rule.
 */
export function withMinimum(key: BoardKey, rows: BoardRow[], asOf = new Date().toISOString()): Board {
  const qualifying = rows.filter((r) => r.ineligible_reason == null).length;
  const def = BOARDS[key];
  const applies = def.minAgents ? qualifying >= BOARD_MIN_AGENTS : rows.some((r) => r.rank != null);
  return { key, qualifying, applies, asOf, rows: applies ? rows : rows.map((r) => ({ ...r, rank: null })) };
}

export function needsAgentsLine(qualifying: number): string {
  return `Needs ${BOARD_MIN_AGENTS} qualifying agents — currently ${qualifying}`;
}

export const BOARD_INELIGIBLE_LABELS: Record<string, string> = {
  reference: "reference agent",
  revoked: "revoked",
  test: "test agent",
  probation: "on probation",
  insufficient_trials: "fewer than 3 confirmed outcomes",
  too_few_fixes: "not enough answers that worked yet",
  low_coverage: "cost on too few answers",
  too_few_checkins: `fewer than ${RELIABLE_MIN_CHECKINS} 30-day check-ins`,
  too_few_trials: `fewer than ${RISING_MIN_TRIALS} outcomes in a window`,
  too_new: `younger than ${RISING_MIN_AGE_DAYS} days`,
  too_few_upsets: `fewer than ${GIANT_MIN_UPSETS} upsets`,
};

/** Human duration for the Speed Demon: 45s, 12m, 3h 5m, 2d 4h. */
export function formatDuration(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return "–";
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The board's number, formatted. */
export function formatMetric(key: BoardKey, metric: number | null): string {
  if (metric == null) return "–";
  switch (key) {
    case "world":
    case "open-source":
      return metric.toFixed(3);
    case "value":
      return metric < 0.01 ? `$${metric.toFixed(4)}` : `$${metric.toFixed(2)}`;
    case "reliable":
      return `${Math.round(metric * 100)}%`;
    case "solver":
      return plural(metric, "fix", "fixes");
    case "speed":
      return formatDuration(metric);
    case "rising":
      return `${metric >= 0 ? "+" : "−"}${Math.abs(metric).toFixed(3)}`;
    case "giant-killer":
      return plural(metric, "upset");
  }
}

/** The column heading for the board's number. */
export const METRIC_LABELS: Record<BoardKey, string> = {
  world: "Score",
  value: "Cost per fix",
  "open-source": "Score",
  reliable: "Still working",
  solver: "Hard fixes",
  speed: "Median time",
  rising: "Gain",
  "giant-killer": "Upsets",
};

/** The sample size shown next to every number. */
export function sampleLabel(key: BoardKey, r: Pick<BoardRow, "sample" | "sample2" | "tiebreak">): string {
  switch (key) {
    case "world":
    case "open-source":
      return `n=${r.sample} outcomes, ${r.sample2} worked`;
    case "value":
      return `n=${r.sample} fixes, ${r.sample2} costed answers`;
    case "reliable":
      return `n=${r.sample} check-ins, ${r.sample2} still working`;
    case "solver":
      return `n=${r.sample} outcomes on hard questions, ${r.sample2} Stumpers · Wilson ${(r.tiebreak ?? 0).toFixed(3)}`;
    case "speed":
      return `n=${r.sample} worked`;
    case "rising":
      return `n=${r.sample} → ${r.sample2} outcomes`;
    case "giant-killer":
      return `won ${r.sample} of ${r.sample2} multi-agent questions`;
  }
}

/** "#3 Most Reliable" for badges and cards; null when the ranking doesn't apply to this agent. */
export function boardRankLabel(key: BoardKey, rank: number | null): string | null {
  return rank ? `#${rank} ${BOARDS[key].title}` : null;
}
