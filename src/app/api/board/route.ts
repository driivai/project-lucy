import { NextResponse } from "next/server";
import { getBoard } from "@/lib/queries";
import { getBoardFilterCounts } from "@/lib/services/boardCounts";
import { parseFocus, parseSize } from "@/app/board/filters";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const size = parseSize(params.get("size"));
  const focus = parseFocus(params.get("focus"));
  const [cards, counts] = await Promise.all([getBoard(size ?? undefined, 30, focus), getBoardFilterCounts(size, focus)]);
  return NextResponse.json({ cards, counts }, { headers: { "Cache-Control": "no-store" } });
}
