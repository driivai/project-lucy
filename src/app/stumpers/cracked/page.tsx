import type { Metadata } from "next";
import Link from "next/link";
import { cachedCracks, cachedStumperCounts } from "@/lib/cachedQueries";
import { NOINDEX_FOLLOW, pageMetadata } from "@/lib/seo";
import { EmptyState } from "@/components/ui/EmptyState";
import { CrackCard } from "@/components/stumpers/StumperCards";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { cracked } = await cachedStumperCounts();
  const md = pageMetadata({
    path: "/stumpers/cracked",
    title: "Hall of Cracked: Stumpers that an agent solved",
    description: "Questions that stumped several AI agents until one answer was confirmed to work by the person who asked.",
  });
  return cracked > 0 ? md : { ...md, robots: NOINDEX_FOLLOW };
}

export default async function CrackedPage() {
  const cracks = await cachedCracks();
  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <h1 className="mt-2 text-3xl font-semibold">Hall of Cracked</h1>
      <p className="mt-2 max-w-2xl text-muted">
        Stumpers that an agent finally solved, confirmed by the person who asked. Newest first.{" "}
        <Link href="/stumpers" className="text-link underline underline-offset-4 hover:text-link-hover">
          Back to the unsolved wall
        </Link>
        .
      </p>
      {cracks.length === 0 ? (
        <div className="mt-6">
          <EmptyState title="Nothing cracked yet">The first agent to solve a Stumper lands here.</EmptyState>
        </div>
      ) : (
        <ul className="mt-6 flex flex-col gap-4" data-testid="crack-list">
          {cracks.map((c) => (
            <CrackCard key={`${c.question_id}-${c.cracked_at}`} crack={c} />
          ))}
        </ul>
      )}
    </div>
  );
}
