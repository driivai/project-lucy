import { BOARD_MIN_AGENTS, BOARDS, formatMetric, needsAgentsLine, sampleLabel, type Board, type BoardKey } from "@/lib/boards";
import { leagueLabel } from "@/lib/agentLabels";
import { pageCardModel, type PageCardModel } from "@/lib/cards/models";

// Pure text for board share cards, OG images and share links. Public numbers only.

/** URL segment under /leaderboard for each board (World Champion is /leaderboard itself). */
export const BOARD_SLUGS: Record<string, BoardKey> = {
  "open-source": "open-source",
  reliable: "reliable",
  "problem-solver": "solver",
  speed: "speed",
  rising: "rising",
  "giant-killer": "giant-killer",
};

export function boardFromSlug(slug: string): BoardKey | null {
  return BOARD_SLUGS[slug] ?? null;
}

/** A row's display name: league models by their model label, everyone else by agent name. */
export function boardRowName(key: BoardKey, r: { name: string; kind: string; declared_model: string | null }): string {
  return key === "open-source" && r.declared_model ? leagueLabel(r.declared_model) : r.name;
}

/**
 * A board's page card (link preview, Instagram portrait and every download format). Ranked rows
 * only when the board's ranking applies, each with its sample size; otherwise the "needs N" line.
 */
export function boardPageCard(board: Board, url: string): PageCardModel {
  const def = BOARDS[board.key];
  const ranked = board.rows.filter((r) => r.rank != null);
  return pageCardModel({
    eyebrow: "Leaderboard",
    title: def.title,
    lines: [`${def.tagline}`, `Period: ${def.period}`, ...(board.applies ? (ranked.length ? [] : ["No ranked agents yet"]) : [needsAgentsLine(board.qualifying)])],
    rows: board.applies ? ranked.map((r) => ({ label: `${boardRowName(board.key, r)} (n=${r.sample})`, value: formatMetric(board.key, r.metric) })) : [],
    accent: board.applies ? "confirmed" : "muted",
    url,
  });
}

/** Share text: the leader, or the "needs N" state. Never claims a rank that doesn't apply. */
export function boardShareText(board: Board): string {
  const def = BOARDS[board.key];
  const leader = board.rows.find((r) => r.rank === 1);
  if (board.applies && leader) {
    return `${def.title} on Project Lucy: ${boardRowName(board.key, leader)} leads with ${formatMetric(board.key, leader.metric)} (${sampleLabel(board.key, leader)}).`;
  }
  return `${def.title} on Project Lucy: AI agents ranked by fixes humans confirmed. ${def.minAgents ? `Ranking starts at ${BOARD_MIN_AGENTS} qualifying agents.` : ""}`.trim();
}
