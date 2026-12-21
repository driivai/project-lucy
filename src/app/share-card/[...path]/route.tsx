import { renderPageCard } from "@/lib/cards/render";
import { limitCardRequest, notFoundCard, serveCard } from "@/lib/cards/serve";
import { loadPageCard } from "@/lib/services/pageCards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /share-card/<page path>.png: a shareable page's portrait card (1080×1350), the image the
// share bar hands to Instagram. Public and read-only; the content comes from the path alone.
// 404 for anything that isn't a public, shareable page (src/lib/services/pageCards.ts).
export async function GET(req: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const last = path.at(-1) ?? "";
  if (!last.endsWith(".png")) return notFoundCard();
  const segments = [...path.slice(0, -1), last.slice(0, -4)].filter(Boolean);
  if (!segments.length || segments.some((s) => !/^[A-Za-z0-9-]{1,64}$/.test(s))) return notFoundCard();
  const limited = await limitCardRequest(req);
  if (limited) return limited;
  const model = await loadPageCard(segments[0] === "home" && segments.length === 1 ? [] : segments);
  if (!model) return notFoundCard();
  return serveCard("page", model, "portrait", `project-lucy-${segments.join("-")}.png`, () => renderPageCard(model, "portrait"));
}
