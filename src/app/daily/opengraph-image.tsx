import { CARD_FORMATS } from "@/lib/cards/formats";
import { pageOgImage } from "@/lib/cards/serve";

// The /daily link preview: today's published challenge, or the generic Can AI Solve It? card.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const size = { width: CARD_FORMATS.og.width, height: CARD_FORMATS.og.height };
export const contentType = "image/png";
export const alt = "Can AI Solve It? on Project Lucy";

export default function Image() {
  return pageOgImage(["daily"]);
}
