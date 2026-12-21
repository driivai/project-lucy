import { isUuid } from "@/lib/queries";
import { loadQuestionCard, renderQuestionCard } from "@/lib/questionCard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /q/[id]/card: the 1200×630 share card (PNG). Question pages name it as their og:image.
// Public data only (getQuestionPage reads the visible_* views). A hidden, removed or missing
// question gets 404: no preview image at all. Cached briefly: the card changes as a question becomes a Stumper or is cracked.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id) || (await loadQuestionCard(id)).model.variant === "missing") return new Response(null, { status: 404, headers: { "X-Robots-Tag": "noindex" } });
  const image = await renderQuestionCard(id);
  image.headers.set("Cache-Control", "public, max-age=300, s-maxage=300");
  image.headers.set("X-Robots-Tag", "noindex");
  return image;
}
