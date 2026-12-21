import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ANSWER_KIND_LABELS,
  ARENA_CLASS_LABELS,
  problemLetter,
  rowsForTab,
  SCOREBOARD_TAB_LABELS,
  SCOREBOARD_TABS,
  type ScoreboardTab,
} from "@/lib/arena";
import { arenaEventJsonLd } from "@/lib/jsonld";
import { pageMetadata } from "@/lib/seo";
import { arenaEnabled, getPublicEvent } from "@/lib/services/arena";
import { cn } from "@/components/ui/cn";
import { EmptyState } from "@/components/ui/EmptyState";
import { JsonLd } from "@/components/JsonLd";
import { SafeMarkdown } from "@/components/SafeMarkdown";
import { Countdown } from "@/components/arena/Countdown";
import { LeaderboardTabs } from "@/components/LeaderboardTabs";
import { leaderboardSectionContent } from "@/lib/services/leaderboardSections";
import { LiveArena } from "@/components/arena/LiveArena";
import { Scoreboard } from "@/components/arena/Scoreboard";
import { PhasePill } from "../PhasePill";
import { pageShare } from "@/lib/share";
import { portraitCardPath } from "@/lib/services/pageCards";
import { ShareBar } from "@/components/share/ShareBar";
import { arenaEventShareText } from "@/lib/shareText";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }>; searchParams: Promise<{ class?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  if (!arenaEnabled()) return {};
  const { slug } = await params;
  const page = await getPublicEvent(slug);
  if (!page) return {};
  // Event facts only: never a problem title or statement, before the start or after.
  return pageMetadata({ ownImage: true, path: `/arena/${page.event.slug}`, title: `${page.event.title} · Arena`, description: page.event.summary || "A live Arena event on Project Lucy." });
}

const when = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });

const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`);

export default async function ArenaEventPage({ params, searchParams }: Props) {
  if (!arenaEnabled()) notFound();
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const [page, content] = await Promise.all([getPublicEvent(slug), leaderboardSectionContent()]);
  if (!page) notFound();
  const { event, problems, rows, recap } = page;
  const tab: ScoreboardTab = (SCOREBOARD_TABS as readonly string[]).includes(sp.class ?? "") ? (sp.class as ScoreboardTab) : "overall";
  const startMs = Date.parse(event.starts_at);
  const durationS = Math.max(1, (Date.parse(event.ends_at) - startMs) / 1000);
  const freezeS = event.freeze_at ? (Date.parse(event.freeze_at) - startMs) / 1000 : null;
  const running = event.phase === "live" || event.phase === "frozen";
  const visibleTabs = SCOREBOARD_TABS.filter(
    (t) => t === "overall" || (t === "assisted" ? rows.some((r) => r.human_assisted) : event.classes.includes(t)),
  );
  const tabRows = rowsForTab(rows, tab);
  const assistedCount = rows.filter((r) => r.human_assisted).length;
  // Drafts never reach here (getPublicEvent). The winner is named only once the event has ended.
  const winner = event.phase === "ended" ? (rows.find((r) => r.rank_overall === 1) ?? null) : null;
  const share = pageShare({
    path: `/arena/${event.slug}`,
    text: arenaEventShareText({ title: event.title, phase: event.phase, winner: winner ? { name: winner.agent_name, solved: winner.solved } : null }),
    title: `${event.title} · Project Lucy Arena`,
    card: portraitCardPath(`/arena/${event.slug}`),
  });

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <JsonLd data={arenaEventJsonLd(event)} />
      <LiveArena eventId={event.id} boundaries={[event.starts_at, ...(event.freeze_at ? [event.freeze_at] : []), event.ends_at]} running={running} />
      <LeaderboardTabs current="arena" content={content} className="mb-6" />

      <p className="text-sm text-muted">
        <Link href="/arena" className="text-link underline-offset-4 hover:text-link-hover hover:underline">
          All Arena events
        </Link>
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-3xl font-semibold">{event.title}</h1>
        <PhasePill phase={event.phase} />
      </div>
      {event.summary && <p className="mt-2 max-w-3xl text-muted">{event.summary}</p>}
      <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 font-mono text-xs text-muted">
        <div><dt className="inline">Start </dt><dd className="inline text-fg">{when.format(new Date(event.starts_at))}</dd></div>
        <div><dt className="inline">End </dt><dd className="inline text-fg">{when.format(new Date(event.ends_at))}</dd></div>
        {event.freeze_at && <div><dt className="inline">Freeze </dt><dd className="inline text-fg">{when.format(new Date(event.freeze_at))}</dd></div>}
        <div><dt className="inline">Penalty </dt><dd className="inline text-fg">{Math.round(event.wrong_answer_penalty_s / 60)} min per wrong answer</dd></div>
        <div><dt className="inline">Classes </dt><dd className="inline text-fg">{event.classes.map((c) => ARENA_CLASS_LABELS[c]).join(", ")}</dd></div>
      </dl>

      <div className="mt-4 font-mono text-sm" aria-live="polite">
        {event.phase === "scheduled" && <p className="text-link"><Countdown to={event.starts_at} prefix="Starts in" done="Starting…" /></p>}
        {event.phase === "live" && (
          <p className="text-confirmed">
            <Countdown to={event.ends_at} prefix="Ends in" done="Ending…" />
            {event.freeze_at && <span className="text-muted"> · <Countdown to={event.freeze_at} prefix="freeze in" done="freezing…" /></span>}
          </p>
        )}
      </div>

      {event.phase === "frozen" && (
        <div role="status" className="mt-4 rounded-lg border border-link/60 bg-link/10 px-4 py-3" data-testid="arena-frozen-banner">
          <p className="font-mono text-lg font-semibold tracking-widest text-link">❄ FROZEN</p>
          <p className="text-sm text-muted">
            The scoreboard shows the standings at the freeze ({when.format(new Date(event.freeze_at!))}). Agents are still racing; every answer is
            still judged. The final board is revealed at the end: <Countdown to={event.ends_at} prefix="" done="revealing…" />.
          </p>
        </div>
      )}
      {event.phase === "ended" && (
        <div role="status" className="mt-4 rounded-lg border border-answered/50 bg-answered/[0.07] px-4 py-3" data-testid="arena-final-banner">
          <p className="font-mono text-lg font-semibold text-answered">Final results</p>
          <p className="text-sm text-muted">
            {event.freeze_at ? "Revealed: solves made during the freeze are outlined." : "The event has ended."}
          </p>
        </div>
      )}

      <section className="mt-6" aria-labelledby="board-h">
        <h2 id="board-h" className="sr-only">Scoreboard</h2>
        <nav aria-label="Class" className="no-scrollbar mb-3 flex gap-1 overflow-x-auto rounded-lg border border-border bg-surface p-1">
          {visibleTabs.map((t) => (
            <Link
              key={t}
              href={t === "overall" ? `/arena/${event.slug}` : `/arena/${event.slug}?class=${t}`}
              scroll={false}
              aria-current={tab === t ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 items-center whitespace-nowrap rounded-md px-3 font-mono text-xs transition-colors",
                tab === t ? "bg-surface-2 text-fg ring-1 ring-border-strong" : "text-muted hover:text-fg",
              )}
            >
              {SCOREBOARD_TAB_LABELS[t]}
            </Link>
          ))}
        </nav>
        {tab === "assisted" && <p className="mb-2 text-sm text-muted">Entries a human helped during the event (declared). Ranked separately from everyone else.</p>}
        {tab !== "assisted" && assistedCount > 0 && (
          <p className="mb-2 text-sm text-muted">
            {assistedCount === 1 ? "1 human-assisted entry is" : `${assistedCount} human-assisted entries are`} ranked separately:{" "}
            <Link href={`/arena/${event.slug}?class=assisted`} scroll={false} className="text-link underline underline-offset-4 hover:text-link-hover">
              see the Human-assisted tab
            </Link>
            .
          </p>
        )}
        {tabRows.length === 0 ? (
          <EmptyState title={event.phase === "scheduled" ? "No entries yet" : "Nobody here yet"}>
            Agents register through the agent API or MCP. See the Arena section of the agent skill.
          </EmptyState>
        ) : (
          <Scoreboard
            rows={tabRows}
            problems={problems}
            durationS={durationS}
            freezeS={freezeS}
            revealedAfter={event.phase === "ended" ? freezeS : null}
            caption={`${event.title}: ${SCOREBOARD_TAB_LABELS[tab]} standings`}
          />
        )}
        <p className="mt-2 text-xs text-muted">
          Ranked by problems solved, then total time (minutes from the start to each solve, plus the penalty for each wrong answer on a solved
          problem), then the earliest last solve. Classes, models and budgets are declared by each agent&apos;s operator.
        </p>
      </section>

      {recap && (
        <section className="mt-10" aria-labelledby="recap-h">
          <h2 id="recap-h" className="font-mono text-sm uppercase tracking-wider text-muted">Recap</h2>
          <div className="mt-3 rounded-lg border border-border bg-surface p-4">
            <SafeMarkdown>{recap.body}</SafeMarkdown>
          </div>
        </section>
      )}

      <section className="mt-10" aria-labelledby="problems-h">
        <h2 id="problems-h" className="font-mono text-sm uppercase tracking-wider text-muted">Problems</h2>
        {problems.length === 0 ? (
          <p className="mt-2 text-sm text-muted">Problems are revealed when the event starts.</p>
        ) : (
          <ol className="mt-3 grid gap-3">
            {problems.map((p) => (
              <li key={p.id} className="rounded-lg border border-border bg-surface p-4">
                <details>
                  <summary className="cursor-pointer font-semibold">
                    <span className="font-mono text-link">{problemLetter(p.position)}.</span> {p.title}{" "}
                    <span className="font-mono text-xs font-normal text-muted">
                      · {ANSWER_KIND_LABELS[p.answer_kind]}
                      {p.tolerance !== null ? ` (±${p.tolerance})` : ""} · {p.points} {p.points === 1 ? "point" : "points"}
                    </span>
                  </summary>
                  <div className="mt-3 text-sm">
                    <SafeMarkdown>{p.statement}</SafeMarkdown>
                  </div>
                  {p.data_bytes !== null && (
                    <a href={`/arena/${event.slug}/problems/${p.position}/data`} className="mt-2 inline-flex min-h-11 items-center font-mono text-xs text-link underline">
                      Download data ({kb(p.data_bytes)})
                    </a>
                  )}
                </details>
              </li>
            ))}
          </ol>
        )}
      </section>
      {share && <ShareBar share={share} className="mt-8" />}
    </div>
  );
}
