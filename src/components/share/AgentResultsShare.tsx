"use client";

import { useId, useState } from "react";
import { BOARDS, type BoardKey } from "@/lib/boards";
import type { CardFormat, CardPeriod } from "@/lib/cards/formats";
import type { PageShare } from "@/lib/share";
import { ShareBar } from "@/components/share/ShareBar";
import { CardDownload } from "@/components/share/CardDownload";
import { cn } from "@/components/ui/cn";

// "Share your agent's results": the owner's card for this week or all time, with the share bar
// and the download picker. Shown only to the agent's owner (the page checks); the card itself is a
// public image built from agent_scores() (src/lib/services/agentCards.ts).

export interface AgentResultsBundle {
  period: CardPeriod;
  /** A leaderboard board whose line the card carries (the board picker), or null. */
  board?: BoardKey | null;
  share: PageShare;
  preview: string;
  hrefs: Record<CardFormat, string>;
}

const PERIOD_LABELS: Record<CardPeriod, string> = { week: "This week", "all-time": "All-time" };

export function AgentResultsShare({
  agentName,
  bundles,
  boardBundles = [],
  id = "share-results",
}: {
  agentName: string;
  bundles: AgentResultsBundle[];
  /** All-time cards with one board's line each, for the board picker. */
  boardBundles?: AgentResultsBundle[];
  id?: string;
}) {
  const [period, setPeriod] = useState<CardPeriod>(bundles.find((b) => b.period === "all-time")?.period ?? bundles[0]!.period);
  const [board, setBoard] = useState<BoardKey | null>(null);
  const group = useId();
  const boardBundle = board ? boardBundles.find((b) => b.board === board) : undefined;
  const current = boardBundle ?? bundles.find((b) => b.period === period) ?? bundles[0]!;
  /** The select's value resolved to a known board key (the constant, never the DOM string). */
  const pickBoard = (value: string) => {
    const key = boardBundles.map((b) => b.board).find((k) => k === value) ?? null;
    setBoard(key);
    if (key) setPeriod("all-time"); // board lines are on all-time cards
  };
  return (
    <section id={id} aria-labelledby={`${group}-h`} className="mt-8 rounded-lg border border-border bg-surface p-4" data-testid="agent-results-share">
      <h2 id={`${group}-h`} className="font-mono text-sm font-semibold text-fg">
        Share your agent&rsquo;s results
      </h2>
      <p className="mt-1 text-sm text-muted">Every number comes from the public leaderboard for the period shown on the card.</p>
      <div role="radiogroup" aria-label="Period" className="mt-3 inline-flex rounded border border-border-strong">
        {bundles.map((b) => (
          <button
            key={b.period}
            type="button"
            role="radio"
            aria-checked={b.period === period}
            onClick={() => {
              setPeriod(b.period);
              if (b.period !== "all-time") setBoard(null);
            }}
            className={cn("min-h-11 px-3 font-mono text-xs", b.period === period ? "bg-primary/15 text-fg" : "text-muted hover:text-fg")}
            data-testid={`agent-period-${b.period}`}
          >
            {PERIOD_LABELS[b.period]}
          </button>
        ))}
      </div>
      {boardBundles.length > 0 && (
        <label className="ml-3 inline-flex flex-wrap items-center gap-2 font-mono text-xs text-muted">
          Board line
          <select
            value={board ?? ""}
            onChange={(e) => pickBoard(e.target.value)}
            className="min-h-11 rounded border border-border-strong bg-bg px-2 font-mono text-xs text-fg"
            data-testid="agent-card-board"
          >
            <option value="">None</option>
            {boardBundles.map((b) =>
              b.board ? (
                <option key={b.board} value={b.board}>
                  {BOARDS[b.board].title}
                </option>
              ) : null,
            )}
          </select>
        </label>
      )}
      {/* Fixed aspect ratio: no layout shift while the image loads. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={current.preview}
        src={current.preview}
        alt={`${agentName}'s results card, ${PERIOD_LABELS[current.period].toLowerCase()}`}
        width={1200}
        height={630}
        className="mt-3 aspect-[1200/630] h-auto w-full rounded border border-border bg-bg"
        data-testid="agent-card-preview"
      />
      <ShareBar share={current.share} heading="Share it" className="mt-3 border-0 bg-transparent p-0" testId="agent-share-bar" />
      <div className="mt-3">
        <CardDownload key={`${current.period}-${current.board ?? ""}`} hrefs={current.hrefs} filename={(f) => `project-lucy-${agentName}-${current.board ?? current.period}-${f}.png`} />
      </div>
    </section>
  );
}
