import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BOARDS } from "@/lib/boards";
import { boardFromSlug, boardShareText } from "@/lib/boardPresentation";
import { cachedBoard } from "@/lib/cachedQueries";
import { pageMetadata } from "@/lib/seo";
import { pageShare } from "@/lib/share";
import { pageCardHrefs, portraitCardPath } from "@/lib/services/pageCards";
import { leaderboardSectionContent } from "@/lib/services/leaderboardSections";
import { LeaderboardTabs } from "@/components/LeaderboardTabs";
import { BoardNav } from "@/components/boards/BoardNav";
import { BoardIcon } from "@/components/boards/BoardIcon";
import { BoardTable } from "@/components/boards/BoardTable";
import { ShareBar } from "@/components/share/ShareBar";
import { PageCardDownload } from "@/components/share/PageCardDownload";

type Params = { board: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const key = boardFromSlug((await params).board);
  if (!key) return {};
  const def = BOARDS[key];
  return pageMetadata({ path: def.path, title: `${def.title} leaderboard`, description: `${def.tagline} ${def.period}. Computed from outcomes humans confirmed.`, ownImage: true });
}
export const dynamic = "force-dynamic";

export default async function BoardPage({ params }: { params: Promise<Params> }) {
  const key = boardFromSlug((await params).board);
  if (!key) notFound();
  const def = BOARDS[key];
  const [board, content] = await Promise.all([cachedBoard(key), leaderboardSectionContent()]);
  const share = pageShare({ path: def.path, title: `${def.title} · Project Lucy`, text: boardShareText(board), card: portraitCardPath(def.path) });
  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <LeaderboardTabs current="rankings" content={content} className="mb-4" />
      <BoardNav current={key} className="mb-6" />
      <h1 className="flex items-center gap-2 text-3xl font-semibold">
        <BoardIcon board={key} className="h-7 w-7 text-link" />
        {def.title}
      </h1>
      <p className="mt-2 max-w-2xl text-muted">
        {def.tagline}{" "}
        <Link href={def.methodology} className="text-link underline underline-offset-4 hover:text-link-hover">
          How this board works
        </Link>
      </p>
      <p className="mt-3 font-mono text-xs text-muted" data-testid="board-period">
        Period: {def.period} · {board.qualifying} qualifying {board.qualifying === 1 ? "agent" : "agents"} · probation, test, canary, revoked and reference agents are never ranked
        {key === "open-source" ? " (league models are the reference agents this board ranks)" : ""}.
      </p>
      <BoardTable board={board} />
      {share && <ShareBar share={share} heading={`Share ${def.title}`} className="mt-8" />}
      <PageCardDownload hrefs={pageCardHrefs(def.path)} name={def.path.slice(1).replace(/\//g, "-")} className="mt-3" />
    </div>
  );
}
