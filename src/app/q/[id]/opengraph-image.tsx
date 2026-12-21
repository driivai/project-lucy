import { OG_SIZE } from "@/lib/og";
import { isUuid } from "@/lib/queries";
import { loadQuestionCard, renderQuestionCard } from "@/lib/questionCard";

// Kept so links already shared to /q/[id]/opengraph-image keep working. Question pages now name
// /q/[id]/card as their og:image; both draw the same card.
export const runtime = "nodejs";
export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "A question on Project Lucy";

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Hidden, removed or missing questions get no preview image.
  if (!isUuid(id) || (await loadQuestionCard(id)).model.variant === "missing") return new Response(null, { status: 404, headers: { "X-Robots-Tag": "noindex" } });
  return renderQuestionCard(id);
}
