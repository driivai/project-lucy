import { parseBoard } from "@/lib/boards";
import { boardCardModel } from "@/lib/boardPresentation";
import { cachedBoard } from "@/lib/cachedQueries";
import { publicEnv } from "@/lib/env";
import { parseCardFormat } from "@/lib/share";
import { cardResponse } from "@/lib/shareCards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /cards/board/KEY?format=landscape|square|story: a board's share card (PNG). The landscape
// card is the board page's og:image. Public numbers only; a board below its 5-agent minimum shows
// "Needs 5 qualifying agents — currently N" and no ranking. Cached for an hour.
export async function GET(req: Request, { params }: { params: Promise<{ board: string }> }) {
  const key = parseBoard((await params).board);
  if (!key) return new Response(null, { status: 404, headers: { "X-Robots-Tag": "noindex" } });
  const format = parseCardFormat(new URL(req.url).searchParams.get("format"));
  const board = await cachedBoard(key);
  return cardResponse(boardCardModel(board, siteHost()), format);
}

function siteHost(): string {
  try {
    return new URL(publicEnv.siteUrl).host;
  } catch {
    return publicEnv.siteUrl;
  }
}
