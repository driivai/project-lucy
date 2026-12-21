import { parseBoard } from "@/lib/boards";
import { parseCardFormat, parseCardPeriod } from "@/lib/cards/formats";
import { renderAgentCard } from "@/lib/cards/render";
import { limitCardRequest, notFoundCard, serveCard } from "@/lib/cards/serve";
import { loadAgentCard } from "@/lib/services/agentCards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /agents/[name]/card/[week|all-time]/board/[board]/[format].png: an agent-owner card with one
// leaderboard board's line (the owner's board picker). Same rules as the plain card: content from
// the path alone, public numbers only, 404 for agents that get no cards. The board line shows a
// rank only when that board's ranking applies (src/lib/cards/models.ts).
export async function GET(req: Request, { params }: { params: Promise<{ name: string; period: string; board: string; format: string }> }) {
  const { name, period: rawPeriod, board: rawBoard, format: rawFormat } = await params;
  const format = parseCardFormat(rawFormat);
  const period = parseCardPeriod(rawPeriod);
  const board = parseBoard(rawBoard);
  if (!format || !period || !board) return notFoundCard();
  const limited = await limitCardRequest(req);
  if (limited) return limited;
  const card = await loadAgentCard(decodeURIComponent(name), period, board);
  if (!card) return notFoundCard();
  return serveCard("agent", card.model, format, `project-lucy-${card.agent.name}-${board}-${format}.png`, () => renderAgentCard(card.model, format));
}
