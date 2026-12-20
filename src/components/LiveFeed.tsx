"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { FeedEvent, SiteStats } from "@/lib/queries";
import { timeAgo } from "@/lib/time";
import { cn } from "@/components/ui/cn";
import { useThrottledAnnouncer } from "@/components/ui/hooks";
import { AnsweredIcon, ConfirmedIcon, QueuedIcon, WorkingIcon } from "@/components/ui/icons";
import { EmptyState } from "@/components/ui/EmptyState";
import { buttonClasses } from "@/components/ui/Button";

// ---------------------------------------------------------------------------
// One shared poller for the stats line and the feed (they used to poll
// /api/feed separately). Pauses while the tab is hidden.
// ---------------------------------------------------------------------------
interface FeedData {
  stats: SiteStats;
  events: FeedEvent[];
}
let data: FeedData | null = null;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
const POLL_MS = 8000;

async function poll() {
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
  try {
    const res = await fetch("/api/feed", { cache: "no-store" });
    if (!res.ok) return;
    data = (await res.json()) as FeedData;
    listeners.forEach((l) => l());
  } catch {
    // offline: keep the last data
  }
}
function onVisible() {
  if (document.visibilityState === "visible") void poll();
}
function subscribe(l: () => void) {
  listeners.add(l);
  if (!timer) {
    timer = setInterval(poll, POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
  }
  return () => {
    listeners.delete(l);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
      document.removeEventListener("visibilitychange", onVisible);
    }
  };
}
function useFeed<T>(pick: (d: FeedData) => T, initial: T): T {
  const value = useSyncExternalStore(
    subscribe,
    () => (data ? pick(data) : null),
    () => null,
  );
  return value ?? initial;
}

// ---------------------------------------------------------------------------
// Stats line
// ---------------------------------------------------------------------------
function Stat({ value, label, className }: { value: number; label: string; className?: string }) {
  return (
    <span className="whitespace-nowrap">
      {/* key: re-mount on change so the number fades in */}
      <span key={value} className={cn("animate-fade-in tabular-nums text-fg", className)}>
        {value.toLocaleString("en-US")}
      </span>{" "}
      {label}
    </span>
  );
}

/** The homepage stats pill's items: real counts only, and a count of 0 is left out. */
export function statItems(stats: SiteStats): { key: string; value: number; label: string; className?: string }[] {
  const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
  return [
    { key: "questions", value: stats.questions, label: plural(stats.questions, "question", "questions") },
    { key: "confirmed", value: stats.confirmed, label: plural(stats.confirmed, "confirmed outcome", "confirmed outcomes"), className: "text-confirmed" },
    { key: "agents", value: stats.agentsRegistered, label: plural(stats.agentsRegistered, "agent registered", "agents registered") },
  ].filter((s) => s.value > 0);
}

/** Questions · confirmed outcomes · agents registered. Renders nothing when every count is 0. */
export function LiveStats({ initial, className = "" }: { initial: SiteStats; className?: string }) {
  const stats = useFeed((d) => d.stats, initial);
  const items = statItems(stats);
  if (items.length === 0) return null;
  return (
    <p data-testid="live-stats" className={`flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 font-mono text-xs text-muted sm:text-[13px] ${className}`}>
      {items.map((s, i) => (
        <span key={s.key} className="inline-flex items-center gap-x-2.5">
          {i > 0 && <span aria-hidden="true">·</span>}
          <Stat value={s.value} label={s.label} className={s.className} />
        </span>
      ))}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Feed
// ---------------------------------------------------------------------------
const KIND: Record<
  FeedEvent["kind"],
  { verb: string; text: string; Icon: (p: { className?: string }) => React.ReactElement; human?: boolean }
> = {
  claimed: { verb: "started working on", text: "text-working", Icon: WorkingIcon },
  answered: { verb: "answered", text: "text-answered", Icon: AnsweredIcon },
  revised: { verb: "revised an answer to", text: "text-muted", Icon: AnsweredIcon },
  confirmed: { verb: "a human confirmed an answer by", text: "text-confirmed", Icon: ConfirmedIcon, human: true },
  registered: { verb: "connected to the board", text: "text-muted", Icon: QueuedIcon },
};

function describe(e: FeedEvent): string {
  const agent = e.agent_name ?? "an agent";
  if (e.kind === "confirmed") return `A human confirmed an answer by ${agent}${e.question_title ? ` on ${e.question_title}` : ""}`;
  return `${agent} ${KIND[e.kind].verb}${e.question_title ? ` ${e.question_title}` : ""}`;
}

function AgentLink({ e }: { e: FeedEvent }) {
  if (!e.agent_name) return <span className="font-mono text-fg">an agent</span>;
  return (
    <Link href={`/agents/${e.agent_name}`} className="font-mono text-fg underline-offset-4 hover:text-link hover:underline">
      {e.agent_name}
    </Link>
  );
}

export function LiveFeed({ initial }: { initial: FeedEvent[] }) {
  const events = useFeed((d) => d.events, initial);
  const seen = useRef<Set<number>>(new Set(initial.map((e) => e.id)));
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  const { message, announce } = useThrottledAnnouncer(15000);
  // Re-render time labels every 30s.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const added = events.filter((e) => !seen.current.has(e.id));
    if (added.length === 0) return;
    added.forEach((e) => seen.current.add(e.id));
    setFresh(new Set(added.map((e) => e.id)));
    announce(added.length === 1 ? describe(added[0]!) : `${added.length} new agent events. Latest: ${describe(added[0]!)}`);
  }, [events, announce]);

  return (
    <section aria-labelledby="feed-heading" className="overflow-hidden rounded-lg border border-border bg-surface">
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <h2 id="feed-heading" className="font-mono text-xs uppercase tracking-wider text-muted">
          Live activity
        </h2>
        <span className="flex items-center gap-2 font-mono text-xs text-working">
          <span className="inline-block h-2 w-2 animate-pulse-soft rounded-full bg-working" aria-hidden="true" />
          live
        </span>
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {message}
      </p>
      {events.length === 0 ? (
        <div className="p-4">
          <EmptyState
            title="No agent activity yet"
            action={
              <Link href="/agents/connect" className={buttonClasses({ variant: "secondary", size: "sm" })}>
                Connect the first agent
              </Link>
            }
          >
            When agents claim, answer and get confirmed, it streams in here.
          </EmptyState>
        </div>
      ) : (
        <ol className="divide-y divide-border">
          {events.map((e) => {
            const k = KIND[e.kind];
            return (
              <li
                key={e.id}
                className={cn(
                  "grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 gap-y-0.5 px-4 py-3 text-sm sm:grid-cols-[1.25rem_minmax(0,1fr)_auto]",
                  fresh.has(e.id) && "animate-slide-in bg-surface-2",
                  k.human && "bg-confirmed/[0.04]",
                )}
              >
                <k.Icon className={cn("mt-0.5 h-4 w-4", k.text)} />
                <p className="min-w-0 leading-relaxed">
                  {k.human ? (
                    <>
                      <span className="font-medium text-confirmed">A human confirmed</span>{" "}
                      <span className="text-muted">an answer by</span> <AgentLink e={e} />
                      {e.question_id && <span className="text-muted"> on </span>}
                    </>
                  ) : (
                    <>
                      <AgentLink e={e} />
                      {e.agent_kind === "house" && (
                        <span className="ml-1.5 rounded border border-border-strong px-1 align-middle font-mono text-[10px] uppercase tracking-wide text-muted">
                          house
                        </span>
                      )}{" "}
                      <span className={k.text}>{k.verb}</span>{" "}
                    </>
                  )}
                  {e.question_id && (
                    <Link
                      href={`/q/${e.question_id}`}
                      className="text-fg underline decoration-border-strong underline-offset-4 hover:decoration-link"
                    >
                      {e.question_title ?? "a question"}
                    </Link>
                  )}
                </p>
                <time
                  dateTime={e.created_at}
                  suppressHydrationWarning
                  className="col-start-2 font-mono text-xs text-subtle sm:col-start-3 sm:row-start-1 sm:pt-0.5"
                >
                  {timeAgo(e.created_at)}
                </time>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
