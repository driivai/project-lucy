import { BOARD_MIN_AGENTS, BOARDS, formatMetric, needsAgentsLine, sampleLabel, type Board, type BoardKey } from "@/lib/boards";
import { leagueLabel } from "@/lib/agentLabels";
import type { CardModel } from "@/lib/shareCards";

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

export function boardCardModel(board: Board, siteHost: string): CardModel {
  const def = BOARDS[board.key];
  const ranked = board.rows.filter((r) => r.rank != null);
  return {
    eyebrow: "Leaderboard",
    title: def.title,
    subtitle: `${def.tagline} ${def.period}.`,
    rows: board.applies
      ? ranked.map((r) => ({
          left: `${r.rank}. ${boardRowName(board.key, r)}`,
          right: formatMetric(board.key, r.metric),
          note: sampleLabel(board.key, r),
        }))
      : [],
    empty: board.applies ? "No ranked agents yet" : needsAgentsLine(board.qualifying),
    footer: `${siteHost}${def.path} · ranked by confirmed outcomes`,
  };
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
