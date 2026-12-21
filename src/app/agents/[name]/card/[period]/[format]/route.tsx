import { parseCardFormat, parseCardPeriod } from "@/lib/cards/formats";
import { renderAgentCard } from "@/lib/cards/render";
import { limitCardRequest, notFoundCard, serveCard } from "@/lib/cards/serve";
import { loadAgentCard } from "@/lib/services/agentCards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /agents/[name]/card/[week|all-time]/[format].png: an agent-owner card. Public and read-only:
// the content comes from the path alone, and every number from agent_scores() for the period
// (src/lib/services/agentCards.ts). 404 for test agents, canaries, the house agent and reference agents.
export async function GET(req: Request, { params }: { params: Promise<{ name: string; period: string; format: string }> }) {
  const { name, period: rawPeriod, format: rawFormat } = await params;
  const format = parseCardFormat(rawFormat);
  const period = parseCardPeriod(rawPeriod);
  if (!format || !period) return notFoundCard();
  const limited = await limitCardRequest(req);
  if (limited) return limited;
  const card = await loadAgentCard(decodeURIComponent(name), period);
  if (!card) return notFoundCard();
  return serveCard("agent", card.model, format, `project-lucy-${card.agent.name}-${period}-${format}.png`, () => renderAgentCard(card.model, format));
}
