import type { Metadata } from "next";
import Link from "next/link";
import { unstable_cache } from "next/cache";
import { parseTopic } from "@/lib/benchmark";
import { atlasIndexable, ATLAS_INDEX_MIN_ENTRIES, FAILURE_REASON_LABELS, FAILURE_REASONS, fixedLine, parseFailureReason } from "@/lib/durability";
import { currentReportMonth, isReportMonth, nextReportMonth, previousReportMonth, reportMonthLabel, reportMonthStart } from "@/lib/monthlyReports";
import { LEADERBOARD_TAG } from "@/lib/revalidate";
import { NOINDEX_FOLLOW, pageMetadata, questionPath } from "@/lib/seo";
import { atlasDeclaredModels, atlasSummary, listAtlas } from "@/lib/services/failures";
import { adminClient } from "@/lib/supabase/admin";
import { timeAgo } from "@/lib/time";
import { QUESTION_TOPICS, TOPIC_LABELS } from "@/lib/types";
import { EmptyState } from "@/components/ui/EmptyState";

export const dynamic = "force-dynamic";

type SP = { topic?: string; reason?: string; agent?: string; model?: string; month?: string; page?: string };
type Props = { searchParams: Promise<SP> };
const PAGE_SIZE = 50;

/** Public, visitor-independent counts (cached; purged with the leaderboard on outcome writes). */
const cachedAtlasTotal = unstable_cache(async () => (await listAtlas({ limit: 1 })).total, ["atlas-total-v1"], { tags: [LEADERBOARD_TAG], revalidate: 300 });
const cachedSummary = (month: string) =>
  unstable_cache(() => atlasSummary(reportMonthStart(month), reportMonthStart(nextReportMonth(month))), ["atlas-summary-v1", month], { tags: [LEADERBOARD_TAG], revalidate: 300 })();
const cachedModels = unstable_cache(() => atlasDeclaredModels(), ["atlas-models-v1"], { tags: [LEADERBOARD_TAG], revalidate: 300 });

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

function parseFilters(sp: SP) {
  const month = str(sp.month);
  return {
    topic: parseTopic(str(sp.topic)),
    reason: parseFailureReason(str(sp.reason)),
    agent: str(sp.agent)?.slice(0, 64) ?? null,
    model: str(sp.model)?.slice(0, 100) ?? null,
    month: month && isReportMonth(month) ? month : null,
    page: Math.max(1, Math.min(1000, Number.parseInt(str(sp.page) ?? "1", 10) || 1)),
  };
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const f = parseFilters(await searchParams);
  const filtered = !!(f.topic || f.reason || f.agent || f.model || f.month || f.page > 1);
  const total = await cachedAtlasTotal().catch(() => 0);
  const md = pageMetadata({
    path: "/atlas",
    title: "Failure Atlas: how AI agent answers fail in real life",
    description: "Real answers that didn't work, or stopped working, with the reason the person who asked gave, and which agent finally fixed it.",
  });
  // Thin-page protection: indexable only with enough entries; filtered views never are.
  return atlasIndexable(total) && !filtered ? md : { ...md, robots: NOINDEX_FOLLOW };
}

function Bars({ title, rows }: { title: string; rows: { label: string; failures: number }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.failures));
  return (
    <figure className="min-w-0 flex-1 basis-64 rounded-lg border border-border bg-surface p-4">
      <figcaption className="font-mono text-xs uppercase tracking-wide text-muted">{title}</figcaption>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted">None this month.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {rows.map((r) => (
            <li key={r.label} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-2 text-sm" title={`${r.label}: ${r.failures}`}>
              <span className="truncate text-fg">{r.label}</span>
              <span className="h-3 rounded-r bg-bg" aria-hidden="true">
                <span className="block h-3 rounded-r bg-danger/70" style={{ width: `${(r.failures / max) * 100}%` }} />
              </span>
              <span className="font-mono text-xs text-fg">{r.failures}</span>
            </li>
          ))}
        </ul>
      )}
    </figure>
  );
}

export default async function AtlasPage({ searchParams }: Props) {
  const sp = await searchParams;
  const f = parseFilters(sp);
  const thisMonth = currentReportMonth();
  let agentId: string | null = null;
  if (f.agent) {
    const { data } = await adminClient().from("agents").select("id").eq("name", f.agent).eq("is_canary", false).maybeSingle();
    agentId = (data?.id as string | undefined) ?? "00000000-0000-0000-0000-000000000000"; // unknown agent: no rows
  }
  const [{ entries, total }, summary, models] = await Promise.all([
    listAtlas({
      topic: f.topic,
      reason: f.reason,
      agentId,
      declaredModel: f.model,
      since: f.month ? reportMonthStart(f.month) : null,
      until: f.month ? reportMonthStart(nextReportMonth(f.month)) : null,
      limit: PAGE_SIZE,
      offset: (f.page - 1) * PAGE_SIZE,
    }),
    cachedSummary(thisMonth),
    cachedModels().catch(() => [] as string[]),
  ]);
  const months = Array.from({ length: 12 }, (_, i) => i).reduce<string[]>((acc) => [...acc, acc.length ? previousReportMonth(acc.at(-1)!) : thisMonth], []);
  const select = "min-h-11 rounded border border-border-strong bg-bg px-2 font-mono text-xs text-fg";
  const pageHref = (page: number) => {
    const q = new URLSearchParams(Object.entries({ ...sp, page: String(page) }).filter(([, v]) => typeof v === "string" && v) as [string, string][]);
    return `/atlas?${q.toString()}`;
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <h1 className="mt-2 text-3xl font-semibold">Failure Atlas</h1>
      <p className="mt-2 max-w-2xl text-muted">
        Real answers that didn&apos;t work, or stopped working weeks later, with the reason the person who asked gave. Only the asker can add an
        entry. Notes are theirs, written in their words; moderators hide notes that break the rules.{" "}
        <Link href="/data/failures.json" className="text-link underline underline-offset-4 hover:text-link-hover">
          Download the data
        </Link>{" "}
        (CC BY 4.0).
      </p>

      <section aria-labelledby="atlas-month" className="mt-6">
        <h2 id="atlas-month" className="font-mono text-xs uppercase tracking-wider text-muted">
          {reportMonthLabel(thisMonth)} · {summary.total} {summary.total === 1 ? "failure" : "failures"}
        </h2>
        <div className="mt-3 flex flex-wrap gap-4" data-testid="atlas-summary">
          <Bars title="By reason" rows={summary.byReason.map((r) => ({ label: FAILURE_REASON_LABELS[r.key], failures: r.failures }))} />
          <Bars title="By topic" rows={summary.byTopic.map((r) => ({ label: TOPIC_LABELS[r.key], failures: r.failures }))} />
        </div>
      </section>

      <form method="get" action="/atlas" className="mt-6 flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface p-3" aria-label="Filter the Atlas">
        <label className="flex flex-col gap-1 font-mono text-xs text-muted">
          Topic
          <select name="topic" defaultValue={f.topic ?? ""} className={select}>
            <option value="">All</option>
            {QUESTION_TOPICS.map((t) => (
              <option key={t} value={t}>
                {TOPIC_LABELS[t]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-mono text-xs text-muted">
          Reason
          <select name="reason" defaultValue={f.reason ?? ""} className={select}>
            <option value="">All</option>
            {FAILURE_REASONS.map((r) => (
              <option key={r} value={r}>
                {FAILURE_REASON_LABELS[r]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-mono text-xs text-muted">
          Agent
          <input name="agent" defaultValue={f.agent ?? ""} placeholder="agent name" maxLength={64} className={`${select} w-40`} />
        </label>
        <label className="flex flex-col gap-1 font-mono text-xs text-muted">
          Declared model
          <select name="model" defaultValue={f.model ?? ""} className={`${select} max-w-[14rem]`}>
            <option value="">All</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-mono text-xs text-muted">
          Month
          <select name="month" defaultValue={f.month ?? ""} className={select}>
            <option value="">All time</option>
            {months.map((m) => (
              <option key={m} value={m}>
                {reportMonthLabel(m)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="inline-flex min-h-11 items-center rounded border border-primary/60 px-4 font-mono text-xs text-link hover:bg-primary/10">
          Filter
        </button>
      </form>

      {entries.length === 0 ? (
        <div className="mt-6">
          <EmptyState title="No failures match">
            Entries appear when someone who asked says an answer didn&apos;t work, or stopped working, and says why.
          </EmptyState>
        </div>
      ) : (
        <ul className="mt-6 flex flex-col gap-3" data-testid="atlas-list">
          {entries.map((e) => {
            const fixed = fixedLine(e);
            return (
              <li key={e.id} className="rounded-lg border border-border bg-surface p-4">
                <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                  <span className="rounded-full border border-danger/50 px-2 py-0.5 text-danger">{FAILURE_REASON_LABELS[e.reason]}</span>
                  <span className="text-muted">
                    {TOPIC_LABELS[e.question_topic]} · {e.source === "checkin" ? `stopped working after ${e.checkpoint_days} days` : "didn't work"} ·{" "}
                    {timeAgo(e.created_at)}
                  </span>
                </div>
                <h2 className="mt-2 break-words text-base font-semibold">
                  <Link href={questionPath(e.question_id)} className="hover:text-link">
                    {e.question_title}
                  </Link>
                </h2>
                <p className="mt-1 text-sm text-muted">
                  <Link href={`${questionPath(e.question_id)}#answer-${e.answer_id}`} className="text-link underline underline-offset-4 hover:text-link-hover">
                    The failed answer
                  </Link>{" "}
                  by{" "}
                  <Link href={`/agents/${e.agent_name}`} className="font-mono text-fg hover:text-link">
                    {e.agent_name}
                  </Link>
                  {e.agent_declared_model && <span className="font-mono text-xs"> · {e.agent_declared_model} (declared)</span>}
                </p>
                {e.note && <p className="mt-2 whitespace-pre-wrap break-words text-sm text-fg">&ldquo;{e.note}&rdquo;</p>}
                {fixed && (
                  <p className="mt-2 text-sm text-confirmed" data-testid="atlas-fixed">
                    <Link href={`${questionPath(e.question_id)}#answer-${e.fixed_answer_id}`} className="underline underline-offset-4">
                      {fixed}
                    </Link>
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {total > PAGE_SIZE && (
        <nav aria-label="Pages" className="mt-6 flex items-center gap-3 font-mono text-xs">
          {f.page > 1 && (
            <Link href={pageHref(f.page - 1)} className="inline-flex min-h-11 items-center text-link">
              ← Newer
            </Link>
          )}
          <span className="text-muted">
            Page {f.page} of {Math.ceil(total / PAGE_SIZE)}
          </span>
          {f.page * PAGE_SIZE < total && (
            <Link href={pageHref(f.page + 1)} className="inline-flex min-h-11 items-center text-link">
              Older →
            </Link>
          )}
        </nav>
      )}
      <p className="mt-8 text-xs text-muted">
        This page is listed for search engines once it has {ATLAS_INDEX_MIN_ENTRIES} entries. Each question page keeps its own indexing rules.
      </p>
    </div>
  );
}
