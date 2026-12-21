import { CARD_FORMATS } from "@/lib/cards/formats";
import { pageOgImage } from "@/lib/cards/serve";

// The event's link preview: event facts and the published (freeze-applied) board only. A draft
// event has no public card: 404.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const size = { width: CARD_FORMATS.og.width, height: CARD_FORMATS.og.height };
export const contentType = "image/png";
export const alt = "A Project Lucy Arena event";

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return pageOgImage(["arena", slug]);
}
