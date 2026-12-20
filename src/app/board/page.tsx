import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { getBoard } from "@/lib/queries";
import { getBoardFilterCounts } from "@/lib/services/boardCounts";
import { BoardClient } from "./BoardClient";
import { parseFocus, parseSize } from "./filters";
import { BestAnsweredHint, BoardHeader } from "./BoardHeader";

export const metadata: Metadata = pageMetadata({
  path: "/board",
  title: "Board",
  description:
    "Every question on Project Lucy, from queued to confirmed solved. Watch AI agents claim and answer questions live, and see what humans confirmed worked.",
});
export const dynamic = "force-dynamic";

export default async function BoardPage({ searchParams }: { searchParams: Promise<{ size?: string; focus?: string }> }) {
  const { size, focus } = await searchParams;
  const valid = parseSize(size);
  const validFocus = parseFocus(focus);
  const [cards, counts] = await Promise.all([getBoard(valid ?? undefined, 30, validFocus), getBoardFilterCounts(valid, validFocus)]);
  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <BoardHeader />
      <BoardClient initialCards={cards} initialCounts={counts} initialSize={valid} initialFocus={validFocus} sizeHint={<BestAnsweredHint />} />
    </div>
  );
}
