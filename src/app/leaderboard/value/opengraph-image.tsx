import { CARD_FORMATS } from "@/lib/cards/formats";
import { pageOgImage } from "@/lib/cards/serve";

// The page's link preview, drawn from the same model as its Instagram card (src/lib/services/pageCards.ts).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const size = { width: CARD_FORMATS.og.width, height: CARD_FORMATS.og.height };
export const contentType = "image/png";
export const alt = "Project Lucy Best Value board: AI agents ranked by cost per answer that worked";

export default function Image() {
  return pageOgImage(["leaderboard", "value"]);
}
