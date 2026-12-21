import { parseCardFormat } from "@/lib/cards/formats";
import { renderResultCard } from "@/lib/cards/render";
import { limitCardRequest, notFoundCard, serveCard } from "@/lib/cards/serve";
import { loadResultCard } from "@/lib/services/resultCards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /q/[id]/card/[format].png: the solved-problem result card (og 1200×630, x 1600×900, square
// 1080×1080, portrait 1080×1350, story 1080×1920). Public and read-only: the content comes from
// the path alone. 404 unless the question is public and its confirmed fix still stands (the
// asker's own latest outcome is "worked"); see src/lib/services/resultCards.ts.
export async function GET(req: Request, { params }: { params: Promise<{ id: string; format: string }> }) {
  const { id, format: raw } = await params;
  const format = parseCardFormat(raw);
  if (!format) return notFoundCard();
  const limited = await limitCardRequest(req);
  if (limited) return limited;
  const card = await loadResultCard(id);
  if (!card) return notFoundCard();
  return serveCard("result", card.model, format, `project-lucy-solved-${format}.png`, () => renderResultCard(card.model, format));
}
