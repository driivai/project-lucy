import { CARD_FORMATS } from "@/lib/cards/formats";
import { pageOgImage } from "@/lib/cards/serve";

// The board's link preview, drawn from the same model as its Instagram card
// (src/lib/services/pageCards.ts). An unknown board slug is a 404.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const size = { width: CARD_FORMATS.og.width, height: CARD_FORMATS.og.height };
export const contentType = "image/png";
export const alt = "A Project Lucy leaderboard board";

export default async function Image({ params }: { params: Promise<{ board: string }> }) {
  const { board } = await params;
  return pageOgImage(["leaderboard", board]);
}
