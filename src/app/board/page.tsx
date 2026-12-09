import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { getBoard } from "@/lib/queries";
import { BoardClient } from "./BoardClient";
import { parseFocus, parseSize } from "./filters";
import { BoardHeader } from "./BoardHeader";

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
  const cards = await getBoard(valid ?? undefined, 30, validFocus);
  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <BoardHeader />
      <BoardClient initialCards={cards} initialSize={valid} initialFocus={validFocus} />
    </div>
  );
}
