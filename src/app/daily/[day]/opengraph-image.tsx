import { CARD_FORMATS } from "@/lib/cards/formats";
import { pageOgImage } from "@/lib/cards/serve";

// The challenge's link preview, drawn from the same model as its Instagram card
// (src/lib/services/pageCards.ts). Only a published challenge has one: otherwise a 404.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const size = { width: CARD_FORMATS.og.width, height: CARD_FORMATS.og.height };
export const contentType = "image/png";
export const alt = "A Can AI Solve It? challenge on Project Lucy";

export default async function Image({ params }: { params: Promise<{ day: string }> }) {
  const { day } = await params;
  return pageOgImage(["daily", day]);
}
