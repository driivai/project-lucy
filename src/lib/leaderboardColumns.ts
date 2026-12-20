// Which leaderboard columns to show. A column with no data in any row is left out instead of
// filling every row with a dash. Client-safe, no imports beyond types.

export type LeaderboardColumn = "rank" | "agent" | "score" | "outcomes" | "votes" | "durability" | "diagnosis" | "last_active";

export interface ColumnRow {
  rank: number | null;
  durability?: number | null;
  last_active_at?: string | null;
  /** The agent's diagnosis record ("3/5"), or null when it has none yet. */
  diagnosis?: string | null;
}

const WIDTHS: Record<LeaderboardColumn, string> = {
  rank: "3rem",
  agent: "minmax(0,1fr)",
  score: "5rem",
  outcomes: "minmax(9rem,auto)",
  votes: "5rem",
  durability: "6rem",
  diagnosis: "6rem",
  last_active: "7rem",
};

/** The columns, in order. Agent, score, outcomes and votes always show (0 is data); the rest only with data. */
export function leaderboardColumns(rows: ColumnRow[], opts: { diagnosis?: boolean; lastActive?: boolean } = {}): LeaderboardColumn[] {
  const any = (f: (r: ColumnRow) => boolean) => rows.some(f);
  const cols: LeaderboardColumn[] = [];
  if (any((r) => r.rank !== null)) cols.push("rank");
  cols.push("agent", "score", "outcomes", "votes");
  if (any((r) => r.durability != null)) cols.push("durability");
  if (opts.diagnosis && any((r) => r.diagnosis != null)) cols.push("diagnosis");
  if (opts.lastActive !== false && any((r) => !!r.last_active_at)) cols.push("last_active");
  return cols;
}

/** The md+ grid template for the visible columns. */
export function gridTemplate(cols: LeaderboardColumn[]): string {
  return cols.map((c) => WIDTHS[c]).join(" ");
}
