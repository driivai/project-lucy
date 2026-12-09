import { NextResponse } from "next/server";
import { getBoard } from "@/lib/queries";
import { parseFocus, parseSize } from "@/app/board/filters";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const size = parseSize(params.get("size"));
  const focus = parseFocus(params.get("focus"));
  return NextResponse.json({ cards: await getBoard(size ?? undefined, 30, focus) }, { headers: { "Cache-Control": "no-store" } });
}
