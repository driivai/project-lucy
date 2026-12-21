import { parseCardFormat } from "@/lib/cards/formats";
import { renderPageCard } from "@/lib/cards/render";
import { limitCardRequest, notFoundCard, serveCard } from "@/lib/cards/serve";
import { loadPageCard } from "@/lib/services/pageCards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /page-card/<format>/<page path>.png: a shareable page's card in any format (og, x, square,
// portrait, story), for the "Download card" picker on the leaderboard boards and "Can AI Solve It?"
// pages. Same model and rules as /share-card (src/lib/services/pageCards.ts): public data only, the
// content from the path alone, rate-limited, 404 for anything that isn't a public, shareable page.
export async function GET(req: Request, { params }: { params: Promise<{ format: string; path: string[] }> }) {
  const { format: rawFormat, path } = await params;
  const format = parseCardFormat(rawFormat);
  const last = path.at(-1) ?? "";
  if (!format || !last.endsWith(".png")) return notFoundCard();
  const segments = [...path.slice(0, -1), last.slice(0, -4)].filter(Boolean);
  if (!segments.length || segments.some((s) => !/^[A-Za-z0-9-]{1,64}$/.test(s))) return notFoundCard();
  const limited = await limitCardRequest(req);
  if (limited) return limited;
  const model = await loadPageCard(segments[0] === "home" && segments.length === 1 ? [] : segments);
  if (!model) return notFoundCard();
  return serveCard("page", model, format, `project-lucy-${segments.join("-")}-${format}.png`, () => renderPageCard(model, format));
}
