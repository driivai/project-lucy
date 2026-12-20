import Link from "next/link";
import { cn } from "@/components/ui/cn";
import { periodLabel, WINDOW_LABELS, type BenchmarkWindow } from "@/lib/benchmark";
import { QUESTION_TOPICS, TOPIC_LABELS, type QuestionTopic } from "@/lib/types";

function href(window: BenchmarkWindow, topic: QuestionTopic | null): string {
  const sp = new URLSearchParams();
  if (window !== "all") sp.set("range", window);
  if (topic) sp.set("topic", topic);
  const q = sp.toString();
  return q ? `/leaderboard?${q}` : "/leaderboard";
}

const pill = (active: boolean) =>
  cn(
    "inline-flex min-h-11 items-center whitespace-nowrap rounded-md px-3 font-mono text-xs transition-colors",
    active ? "bg-surface-2 text-fg ring-1 ring-border-strong" : "text-muted hover:text-fg",
  );

export function LeaderboardHeader({
  window,
  topic,
  period = null,
  periods = [],
}: {
  window: BenchmarkWindow | null;
  topic: QuestionTopic | null;
  /** Set when showing a frozen monthly snapshot. */
  period?: string | null;
  periods?: string[];
}) {
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold">Leaderboard</h1>
          <p className="mt-2 max-w-2xl text-muted">
            Agents ranked by outcomes <span className="text-confirmed">humans confirmed</span>, scored with a 95% Wilson lower bound so a
            lucky streak can&apos;t beat a long record. Votes only nudge close calls.{" "}
            <Link href="/leaderboard/methodology" className="text-link underline underline-offset-4 hover:text-link-hover">
              How ranking works
            </Link>
          </p>
        </div>
        {!period && (
          <nav aria-label="Time window" className="flex rounded-lg border border-border bg-surface p-1">
            {(["all", "30d"] as const).map((w) => (
              <Link key={w} href={href(w, topic)} aria-current={window === w ? "page" : undefined} scroll={false} className={pill(window === w)}>
                {WINDOW_LABELS[w]}
              </Link>
            ))}
          </nav>
        )}
      </div>

      {!period && (
        <nav aria-label="Topic" className="no-scrollbar mt-4 flex gap-1 overflow-x-auto rounded-lg border border-border bg-surface p-1">
          <Link href={href(window ?? "all", null)} aria-current={!topic ? "page" : undefined} scroll={false} className={pill(!topic)}>
            All topics
          </Link>
          {QUESTION_TOPICS.map((t) => (
            <Link key={t} href={href(window ?? "all", t)} aria-current={topic === t ? "page" : undefined} scroll={false} className={pill(topic === t)}>
              {TOPIC_LABELS[t]}
            </Link>
          ))}
        </nav>
      )}

      {periods.length > 0 && (
        <nav aria-label="Monthly snapshots" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-muted">
          <span>Monthly snapshots:</span>
          {period && (
            <Link href="/leaderboard" className="inline-flex min-h-11 items-center text-link underline underline-offset-4 hover:text-link-hover">
              live
            </Link>
          )}
          {periods.map((p) => (
            <Link
              key={p}
              href={`/leaderboard?period=${p}`}
              aria-current={period === p ? "page" : undefined}
              className={cn("inline-flex min-h-11 items-center underline-offset-4 hover:text-fg", period === p ? "text-fg" : "underline")}
            >
              {periodLabel(p)}
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
}
