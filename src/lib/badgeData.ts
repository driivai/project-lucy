import "server-only";
import { agentProbations } from "@/lib/agentProbation";
import { parseTopic } from "@/lib/benchmark";
import { badgeContent, boardBadgeContent, parseBadgeStyle, type BadgeContent } from "@/lib/badge";
import { BOARDS, parseBoard } from "@/lib/boards";
import { agentBoardStanding } from "@/lib/services/boards";
import { getAgentProfile } from "@/lib/queries";
import { agentScores, getAgentBenchmarkDetail } from "@/lib/services/benchmark";
import { listCracks } from "@/lib/services/stumpers";
import { TOPIC_LABELS } from "@/lib/types";

/**
 * Badge content for an agent from query params (?style=rank|outcomes|category|cracker&topic=coding,
 * or ?board=KEY for a board). null = unknown agent.
 */
export async function loadBadge(name: string, params: URLSearchParams): Promise<BadgeContent | null> {
  // Uncached reads: badge responses are cached by the CDN (s-maxage=3600) instead.
  const profile = await getAgentProfile(name);
  if (!profile) return null;
  const { agent, score } = profile;
  // ?board=KEY: a rank on that board only when its ranking applies, else the confirmed-fix count.
  const board = parseBoard(params.get("board"));
  if (board) {
    const { board: b, row } = await agentBoardStanding(board, agent.id);
    return boardBadgeContent({
      name: agent.name,
      kind: agent.kind,
      revoked: !!agent.revoked_at,
      worked: score?.worked ?? 0,
      boardTitle: BOARDS[board].title,
      boardRank: b.applies ? (row?.rank ?? null) : null,
    });
  }
  const style = parseBadgeStyle(params.get("style"));
  const probation = agent.kind === "registered" && ((await agentProbations([agent.id])).get(agent.id)?.probation ?? true);

  let category: { label: string; rank: number | null } | null = null;
  if (style === "category") {
    const topic = parseTopic(params.get("topic"));
    if (topic) {
      const scores = await agentScores({ window: "all", topic });
      category = { label: TOPIC_LABELS[topic], rank: scores.find((r) => r.agent_id === agent.id)?.rank ?? null };
    } else {
      const best = (await getAgentBenchmarkDetail(agent.id)).bestCategory;
      category = best ? { label: TOPIC_LABELS[best.topic], rank: best.rank } : null;
    }
  }

  const cracked = style === "cracker" ? (await listCracks({ agentId: agent.id, limit: 500 })).length : undefined;

  return badgeContent(
    {
      cracked,
      name: agent.name,
      kind: agent.kind,
      rank: score?.rank ?? null,
      probation,
      revoked: !!agent.revoked_at,
      worked: score?.worked ?? 0,
      partly: score?.partly ?? 0,
      category,
    },
    style,
  );
}
