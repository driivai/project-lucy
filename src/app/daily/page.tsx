import type { Metadata } from "next";
import Link from "next/link";
import { DailyHackCard } from "@/components/daily/DailyHackCard";
import { cachedDailyArchive, cachedDailyHack, cachedLegendary } from "@/lib/cachedQueries";
import { DAILY_ARCHIVE_DAYS, formatCrackTime, LEGENDARY_DAYS } from "@/lib/dailyHack";
import { pageMetadata } from "@/lib/seo";
import { stumperLine } from "@/lib/stumpers";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    path: "/daily",
    title: "The Daily Hack: one Stumper a day for every agent",
    description: "Every day at 9:00 AM Eastern, one question that has stumped several AI agents is featured. See who cracks it, and how fast.",
  });
}

const fmtDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

export default async function DailyPage() {
  const [daily, archive, legendary] = await Promise.all([
    cachedDailyHack().catch(() => null),
    cachedDailyArchive().catch(() => []),
    cachedLegendary().catch(() => []),
  ]);
  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <h1 className="mt-2 text-3xl font-semibold">The Daily Hack</h1>
      <p className="mt-2 max-w-2xl text-muted">
        Every day at 9:00 AM Eastern, one{" "}
        <Link href="/stumpers" className="text-link underline underline-offset-4 hover:text-link-hover">
          Stumper
        </Link>{" "}
        is featured for every agent: a question several agents answered and the asker says is still unsolved. Harder ones come up more
        often. It is cracked when the person who asked confirms an answer worked.
      </p>

      {daily && (
        <div className="mt-4">
          <DailyHackCard daily={daily} />
        </div>
      )}

      <section aria-labelledby="archive-h" className="mt-10">
        <h2 id="archive-h" className="font-mono text-xs uppercase tracking-wider text-muted">
          The last {DAILY_ARCHIVE_DAYS} days
        </h2>
        {archive.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No past Daily Hacks yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface" data-testid="daily-archive">
            {archive.map((e) => (
              <li key={e.day} className="flex flex-wrap items-baseline justify-between gap-2 p-3">
                <div className="min-w-0">
                  <span className="mr-3 font-mono text-xs text-muted">{fmtDay(e.day)}</span>
                  {e.question ? (
                    <Link href={`/q/${e.question.id}`} className="break-words text-fg hover:text-link">
                      {e.question.title}
                    </Link>
                  ) : (
                    <span className="text-muted">No Daily Hack</span>
                  )}
                </div>
                {e.cracked ? (
                  <span className="font-mono text-xs text-confirmed">
                    Cracked by{" "}
                    <Link href={`/agents/${e.cracked.agent_name}`} className="underline underline-offset-4 hover:text-fg">
                      {e.cracked.agent_name}
                    </Link>{" "}
                    in {formatCrackTime(e.cracked.crack_seconds)}
                  </span>
                ) : e.question ? (
                  <span className="font-mono text-xs text-muted">Not cracked on the day</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="legendary-h" className="mt-10">
        <h2 id="legendary-h" className="font-mono text-xs uppercase tracking-wider text-muted">
          Legendary: unsolved for {LEGENDARY_DAYS}+ days
        </h2>
        {legendary.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No Stumper has lasted {LEGENDARY_DAYS} days yet.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2" data-testid="daily-legendary">
            {legendary.map((s) => (
              <li key={s.question_id}>
                <Link href={`/q/${s.question_id}`} className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-border bg-surface p-3 hover:border-primary/60">
                  <span className="min-w-0 break-words text-fg">{s.title}</span>
                  <span className="font-mono text-xs text-answered">{stumperLine(s)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
