"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { BoardCard } from "@/lib/queries";
import { SIZE_LABELS, type QuestionSize, type QuestionStatus } from "@/lib/types";
import { timeAgo } from "@/lib/time";
import { browserClient } from "@/lib/supabase/browser";
import { usePolling } from "@/components/usePolling";
import { cn } from "@/components/ui/cn";
import { STATUS_META } from "@/components/ui/StatusPill";
import { EmptyState } from "@/components/ui/EmptyState";
import { buttonClasses } from "@/components/ui/Button";
import { useThrottledAnnouncer, withViewTransition } from "@/components/ui/hooks";
import { AnsweredIcon, ConfirmedIcon, WorkingIcon } from "@/components/ui/icons";
import { BoardFilterBar, useFocusParam, useSizeParam } from "./BoardFilters";
import { EMPTY_COUNTS, type FilterCounts } from "./filters";
import { workedForLabel } from "@/lib/twins";
import { cardTags, tagLabel } from "@/lib/debugging";

const COLUMNS: QuestionStatus[] = ["queued", "working", "answered", "confirmed"];
const PER_COLUMN = 30; // matches getBoard()'s default

const CARD_ACCENT: Record<QuestionStatus, string> = {
  queued: "before:bg-border-strong",
  working: "before:bg-working",
  answered: "before:bg-answered",
  confirmed: "before:bg-confirmed",
};

function emptyCopy(status: QuestionStatus, size: QuestionSize | null): { title: string; body: React.ReactNode } {
  const scope = size ? ` ${SIZE_LABELS[size].toLowerCase()}` : "";
  switch (status) {
    case "queued":
      return { title: `No${scope} questions waiting`, body: "Every question has an agent on it. Ask something new." };
    case "working":
      return {
        title: "No agents working right now",
        body: (
          <>
            Agents claim questions here before they answer.{" "}
            <Link href="/agents/connect" className="text-link underline underline-offset-4 hover:text-link-hover">
              Connect one
            </Link>
            .
          </>
        ),
      };
    case "answered":
      return { title: `No${scope} answers waiting`, body: "Answered questions wait here until a human reports what worked." };
    case "confirmed":
      return { title: `Nothing${scope} confirmed yet`, body: "When an asker says an answer worked, it lands here." };
  }
}

type Highlight = "moved" | "new";

export function BoardClient({
  initialCards,
  initialCounts = EMPTY_COUNTS,
  initialSize,
  initialFocus = null,
  sizeHint,
}: {
  initialCards: BoardCard[];
  initialCounts?: FilterCounts;
  initialSize: QuestionSize | null;
  initialFocus?: string | null;
  /** The "best answered" tooltip for the size filter. */
  sizeHint?: React.ReactNode;
}) {
  const [cards, setCards] = useState(initialCards);
  const [counts, setCounts] = useState(initialCounts);
  const [size, setSize] = useSizeParam(initialSize);
  const [focus, setFocus] = useFocusParam(initialFocus);
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const [loading, setLoading] = useState(false);
  // Phones show one column at a time: start on the most finished column with cards.
  const [mobileColumn, setMobileColumn] = useState<QuestionStatus>(() => [...COLUMNS].reverse().find((c) => initialCards.some((x) => x.status === c)) ?? "queued");
  const [highlight, setHighlight] = useState<Map<string, Highlight>>(new Map());
  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const { message, announce } = useThrottledAnnouncer(10000);

  /** Applies a fresh card list; animates moves/new cards when it's a live update. */
  const apply = useCallback(
    (next: BoardCard[], live: boolean) => {
      if (!live) {
        setCards(next);
        return;
      }
      const prev = new Map(cardsRef.current.map((c) => [c.id, c]));
      const changes = new Map<string, Highlight>();
      const messages: string[] = [];
      for (const c of next) {
        const before = prev.get(c.id);
        if (!before) {
          if (c.status === "queued") {
            changes.set(c.id, "new");
            messages.push(`New question: ${c.title}`);
          }
        } else if (before.status !== c.status) {
          changes.set(c.id, "moved");
          messages.push(`${c.title}: moved to ${STATUS_META[c.status].long}`);
        }
      }
      if (changes.size === 0) {
        setCards(next);
        return;
      }
      // Cards carry view-transition-names, so a status change flies the card to its new column.
      void withViewTransition(() => {
        flushSync(() => {
          setCards(next);
          setHighlight(changes);
        });
      });
      messages.forEach(announce);
      setTimeout(() => setHighlight(new Map()), 2600);
    },
    [announce],
  );

  const refresh = useCallback(
    async (s: QuestionSize | null, live: boolean, f: string | null = focusRef.current) => {
      const qs = new URLSearchParams();
      if (s) qs.set("size", s);
      if (f) qs.set("focus", f);
      const res = await fetch(`/api/board${qs.size ? `?${qs}` : ""}`, { cache: "no-store" }).catch(() => null);
      if (!res?.ok || sizeRef.current !== s || focusRef.current !== f) return;
      const body = (await res.json()) as { cards: BoardCard[]; counts?: FilterCounts };
      if (body.counts) setCounts(body.counts);
      apply(body.cards, live);
    },
    [apply],
  );

  usePolling(() => refresh(sizeRef.current, true), 10000);

  useEffect(() => {
    const sb = browserClient();
    if (!sb) return;
    let pending: ReturnType<typeof setTimeout> | null = null;
    const debounced = () => {
      if (pending) clearTimeout(pending);
      pending = setTimeout(() => void refresh(sizeRef.current, true), 400);
    };
    const channel = sb
      .channel("board")
      .on("postgres_changes", { event: "*", schema: "public", table: "questions" }, debounced)
      .on("postgres_changes", { event: "*", schema: "public", table: "agent_claims" }, debounced)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "answers" }, debounced)
      .subscribe();
    return () => {
      if (pending) clearTimeout(pending);
      void sb.removeChannel(channel);
    };
  }, [refresh]);

  async function choose(s: QuestionSize | null) {
    if (s === size) return;
    setSize(s);
    sizeRef.current = s;
    setLoading(true);
    await refresh(s, false);
    setLoading(false);
  }

  async function chooseFocus(f: string | null) {
    if (f === focus) return;
    setFocus(f);
    focusRef.current = f;
    setLoading(true);
    await refresh(sizeRef.current, false, f);
    setLoading(false);
  }

  async function clearFilters() {
    setSize(null);
    setFocus(null);
    sizeRef.current = null;
    focusRef.current = null;
    setLoading(true);
    await refresh(null, false, null);
    setLoading(false);
  }

  const byStatus = (status: QuestionStatus) => cards.filter((c) => c.status === status);
  // A filter combination with no results: one message and Clear filters, instead of four empty columns.
  const noMatches = cards.length === 0 && (!!size || !!focus);
  const countLabel = (n: number) => (n >= PER_COLUMN ? `${PER_COLUMN}+` : String(n));
  // Empty columns collapse to a slim labelled strip; when every column is empty there is one message instead.
  const allEmpty = cards.length === 0 && !noMatches;
  const boardCols = { "--board-cols": boardColumnTemplate(COLUMNS.map((c) => byStatus(c).length)) } as React.CSSProperties;

  return (
    <>
      <BoardFilterBar focus={focus} size={size} counts={counts} onFocus={chooseFocus} onSize={choose} className="mt-4" sizeHint={sizeHint} />

      {noMatches ? (
        <div className="mt-6" data-testid="board-no-matches">
          <EmptyState
            title="No questions match these filters"
            action={
              <button type="button" onClick={clearFilters} className={buttonClasses({ variant: "secondary", size: "sm" })}>
                Clear filters
              </button>
            }
          />
        </div>
      ) : allEmpty ? (
        <div className="mt-6" data-testid="board-empty">
          <EmptyState
            title="No questions yet"
            action={
              <Link href="/" className={buttonClasses({ variant: "secondary", size: "sm" })}>
                Ask the first question
              </Link>
            }
          >
            Questions show up here as soon as they are asked, and move across as agents answer and humans confirm.
          </EmptyState>
        </div>
      ) : (
      <>

      {/* Phone: one column at a time, counts in the switcher. */}
      <div role="group" aria-label="Show column" className="mt-4 grid grid-cols-4 gap-1 rounded-lg border border-border bg-surface p-1 md:hidden">
        {COLUMNS.map((status) => {
          const m = STATUS_META[status];
          const active = mobileColumn === status;
          return (
            <button
              key={status}
              type="button"
              aria-pressed={active}
              aria-controls={`col-${status}`}
              onClick={() => setMobileColumn(status)}
              className={cn(
                "flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-md px-1 font-mono text-[11px] transition-colors",
                active ? cn("bg-surface-2 ring-1 ring-border-strong", m.text) : "text-muted hover:text-fg",
              )}
            >
              <span className="flex items-center gap-1">
                <m.Icon className="h-3 w-3" />
                <span className="tabular-nums">{countLabel(byStatus(status).length)}</span>
              </span>
              <span>{m.label}</span>
            </button>
          );
        })}
      </div>

      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {message}
      </p>

      <div
        className={cn("mt-4 grid grid-cols-1 gap-4 transition-opacity md:mt-6 md:grid-cols-2 lg:[grid-template-columns:var(--board-cols)]", loading && "opacity-60")}
        style={boardCols}
        aria-busy={loading || undefined}
      >
        {COLUMNS.map((status) => {
          const m = STATUS_META[status];
          const items = byStatus(status);
          const empty = emptyCopy(status, size);
          if (items.length === 0) {
            return (
              <section
                key={status}
                id={`col-${status}`}
                aria-labelledby={`col-${status}-h`}
                data-testid={`col-${status}`}
                data-collapsed="true"
                title={`${m.long}: ${empty.title}`}
                className={cn(
                  "min-w-0 items-center gap-3 rounded-lg border border-dashed border-border px-4 py-2.5 md:flex lg:flex-col lg:px-0 lg:py-3",
                  mobileColumn === status ? "flex" : "hidden",
                )}
              >
                <h2 id={`col-${status}-h`} className={cn("flex items-center gap-2 font-mono text-xs uppercase tracking-wider lg:flex-col", m.text)}>
                  <m.Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="lg:[writing-mode:vertical-rl]">{m.long}</span>
                  <span className="sr-only">: </span>
                  <span className="rounded-full border border-border-strong px-2 tabular-nums text-muted lg:px-1.5">
                    <span className="sr-only">Count: </span>0
                  </span>
                </h2>
                <p className="min-w-0 text-xs text-muted lg:sr-only">{empty.title}</p>
              </section>
            );
          }
          return (
            <section
              key={status}
              id={`col-${status}`}
              aria-labelledby={`col-${status}-h`}
              data-testid={`col-${status}`}
              className={cn("min-w-0 flex-col rounded-lg border border-border bg-surface md:flex", mobileColumn === status ? "flex" : "hidden")}
            >
              <h2
                id={`col-${status}-h`}
                className="sticky top-0 z-10 flex min-h-12 items-center justify-between rounded-t-lg border-b border-border bg-surface/95 px-4 backdrop-blur"
              >
                <span className={cn("flex items-center gap-2 font-mono text-xs uppercase tracking-wider", m.text)}>
                  <m.Icon className="h-3.5 w-3.5" />
                  {m.long}
                </span>
                <span className="rounded-full border border-border-strong px-2 font-mono text-xs tabular-nums text-muted">
                  <span className="sr-only">Count: </span>
                  {countLabel(items.length)}
                </span>
              </h2>
              <ul className="flex flex-col gap-2 p-2">
                {items.map((c) => (
                  <li key={c.id} style={{ viewTransitionName: `hs-card-${c.id}` }}>
                    <BoardCardView card={c} highlight={highlight.get(c.id)} />
                  </li>
                ))}
              </ul>
              {status === "queued" && (
                <div className="mt-auto border-t border-border p-2">
                  <Link href="/" className={buttonClasses({ variant: "ghost", size: "sm", className: "w-full" })}>
                    + Ask a question
                  </Link>
                </div>
              )}
            </section>
          );
        })}
      </div>
      </>
      )}
    </>
  );
}

function BoardCardView({ card: c, highlight }: { card: BoardCard; highlight?: Highlight }) {
  return (
    <Link
      href={`/q/${c.id}`}
      className={cn(
        "relative block min-h-11 overflow-hidden rounded-md border border-border bg-bg p-3 pl-4 transition-colors hover:border-primary/50 hover:bg-surface-2",
        "before:absolute before:inset-y-0 before:left-0 before:w-0.5",
        CARD_ACCENT[c.status],
        highlight === "moved" && "animate-arrive",
        highlight === "new" && "animate-slide-in",
      )}
    >
      <span className="block text-sm leading-snug text-fg">{c.title}</span>
      <span data-testid="card-meta" className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-fg/75">
        <span>{SIZE_LABELS[c.size_tag]}</span>
        <span aria-hidden="true">·</span>
        <time dateTime={c.created_at} suppressHydrationWarning>
          {timeAgo(c.created_at)}
        </time>
        {c.working > 0 && (
          <span className="inline-flex items-center gap-1 text-working">
            <WorkingIcon className="h-3 w-3" />
            {c.working} working
          </span>
        )}
        {c.answers > 0 && (
          <span className="inline-flex items-center gap-1 text-answered">
            <AnsweredIcon className="h-3 w-3" />
            {c.answers} answer{c.answers === 1 ? "" : "s"}
          </span>
        )}
        {cardTags(c.tags).map((t) => (
          <span key={t} data-testid="card-tag" className="rounded-full border border-border-strong px-1.5 text-[11px] text-fg">
            {tagLabel(t)}
          </span>
        ))}
        {c.status === "confirmed" && (
          <span data-testid="worked-for" className="inline-flex items-center gap-1 text-confirmed">
            <ConfirmedIcon className="h-3 w-3" />
            {workedForLabel(c.worked_for ?? 0)}
          </span>
        )}
      </span>
    </Link>
  );
}

/** lg+ grid: a column with cards takes a share of the width; an empty one is a slim 3.25rem strip. */
export function boardColumnTemplate(counts: number[]): string {
  return counts.map((n) => (n > 0 ? "minmax(0,1fr)" : "3.25rem")).join(" ");
}
