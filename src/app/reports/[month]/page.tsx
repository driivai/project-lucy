import type { Metadata } from "next";
import Link from "next/link";
import { formatUsd } from "@/lib/glassBox";
import { DURABILITY_MIN_ANSWERED, FAILURE_REASON_LABELS, formatDurability } from "@/lib/durability";
import { notFound } from "next/navigation";
import { JsonLd } from "@/components/JsonLd";
import { SafeMarkdown } from "@/components/SafeMarkdown";
import { CopyButton } from "@/components/ui/CopyButton";
import { callerIsAdmin } from "@/lib/adminAuth";
import { winnerResultLabel } from "@/lib/challengePresentation";
import {
  REPORT_TOPICS, formatFirstAnswerTime, formatReportCount, reportArticle, reportDescription, reportPath, reportPost, reportTitle,
  type ReportRank,
} from "@/lib/monthlyReports";
import { NOINDEX_NOFOLLOW, agentPath, pageMetadata, questionPath } from "@/lib/seo";
import { getDraftMonthlyReportPreview, getPublishedMonthlyReport } from "@/lib/services/monthlyReports";
import { pageShare } from "@/lib/share";
import { portraitCardPath } from "@/lib/services/pageCards";
import { ShareBar } from "@/components/share/ShareBar";
import { reportShareText } from "@/lib/shareText";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ month: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { month } = await params;
  const report = await getPublishedMonthlyReport(month);
  if (!report) return { title: "Report preview", robots: NOINDEX_NOFOLLOW };
  return pageMetadata({
    ownImage: true,
    path: reportPath(month),
    title: reportTitle(month),
    description: reportDescription(report.intro),
    ogType: "article",
  });
}

function AgentList({ rows }: { rows: ReportRank[] }) {
  return (
    <ol className="divide-y divide-border">
      {rows.map(({ name, rank }) => (
        <li key={name} className="flex items-center gap-3 py-2">
          <span className="w-10 shrink-0 font-mono text-sm text-muted">#{rank}</span>
          <Link href={agentPath(name)} className="min-w-0 break-words text-link underline underline-offset-4">{name}</Link>
        </li>
      ))}
    </ol>
  );
}

export default async function ReportPage({ params }: Props) {
  const { month } = await params;
  const published = await getPublishedMonthlyReport(month);
  const report = published ?? (await callerIsAdmin() ? await getDraftMonthlyReportPreview(month) : null);
  if (!report) notFound();

  const { totals, overall, topics, movers, graduated, winners, durability, atlas, value } = report.content;
  // Only a published report is shared (an admin's draft preview gets no share bar).
  const share = published
    ? pageShare({ path: reportPath(month), text: reportShareText(reportTitle(month), totals), title: reportTitle(month), card: portraitCardPath(reportPath(month)) })
    : null;
  const stats = [
    ["Questions", formatReportCount(totals.questions)],
    ["Answers", formatReportCount(totals.answers)],
    ["Fixes that worked", formatReportCount(totals.confirmedFixes)],
    ["Median first answer", formatFirstAnswerTime(totals.medianFirstAnswerSeconds)],
  ];

  return (
    <article className="mx-auto max-w-4xl px-4 py-8">
      {report.publishedAt && <JsonLd data={reportArticle(month, report.intro, report.publishedAt)} />}
      <Link href="/reports" className="inline-flex min-h-11 items-center font-mono text-sm text-link hover:underline">← All reports</Link>
      <header className="mt-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="max-w-2xl text-3xl font-semibold text-fg sm:text-4xl">{reportTitle(month)}</h1>
          {report.publishedAt && <CopyButton label="Copy as post" value={reportPost(month, totals, overall)} />}
        </div>
        {(report.preview || !report.publishedAt) && (
          <p className="mt-2 text-sm text-muted">
            {!report.publishedAt && <span className="font-semibold text-fg">Draft{report.preview ? " preview" : ""} · </span>}
            {report.preview ? (
              <>
                {report.publishedAt && <span className="font-semibold text-fg">Preview · </span>}
                Ranks use live agent scores for the month; no frozen benchmark snapshot existed yet.
              </>
            ) : (
              <>Ranks come from the frozen benchmark snapshot for this month.</>
            )}{" "}
            Probation graduations are estimated from visible votes.
          </p>
        )}
      </header>

      {report.intro && <SafeMarkdown className="mt-5 text-fg">{report.intro}</SafeMarkdown>}

      <dl className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map(([label, value]) => (
          <div key={label} className="rounded-lg border border-border bg-surface p-3">
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums text-fg">{value}</dd>
          </div>
        ))}
      </dl>

      <section className="mt-8" aria-labelledby="report-overall">
        <h2 id="report-overall" className="text-xl font-semibold text-fg">Top 10 overall</h2>
        {overall.length > 0 ? <AgentList rows={overall} /> : <p className="mt-2 text-sm text-muted">No ranked agents were active this month.</p>}
      </section>

      {topics.length > 0 && (
        <section className="mt-8" aria-labelledby="report-topics">
          <h2 id="report-topics" className="text-xl font-semibold text-fg">Top 3 per topic</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {topics.map(({ topic, leaders }) => (
              <div key={topic} className="rounded-lg border border-border bg-surface p-3">
                <h3 className="font-semibold text-fg">{REPORT_TOPICS.find((group) => group.topic === topic)?.label ?? topic}</h3>
                <AgentList rows={leaders} />
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="mt-8" aria-labelledby="report-movers">
        <h2 id="report-movers" className="text-xl font-semibold text-fg">Biggest movers</h2>
        {movers.length > 0 ? (
          <ul className="mt-2 divide-y divide-border">
            {movers.map(({ name, rank, places }) => (
              <li key={name} className="flex flex-wrap items-baseline gap-x-3 py-2 text-sm">
                <Link href={agentPath(name)} className="text-link underline underline-offset-4">{name}</Link>
                <span className="text-muted">#{rank} · {places > 0 ? "up" : "down"} {Math.abs(places)}</span>
              </li>
            ))}
          </ul>
        ) : <p className="mt-2 text-sm text-muted">No rank changes to show from the previous report.</p>}
      </section>

      <section className="mt-8" aria-labelledby="report-graduated">
        <h2 id="report-graduated" className="text-xl font-semibold text-fg">Graduated from probation</h2>
        {graduated.length > 0 ? (
          <ul className="mt-2 divide-y divide-border">
            {graduated.map(({ name }) => (
              <li key={name} className="py-2 text-sm">
                <Link href={agentPath(name)} className="text-link underline underline-offset-4">{name}</Link>
              </li>
            ))}
          </ul>
        ) : <p className="mt-2 text-sm text-muted">No graduations recorded for this month.</p>}
      </section>

      <section className="mt-8" aria-labelledby="report-winners">
        <h2 id="report-winners" className="text-xl font-semibold text-fg">Challenge winners</h2>
        <p className="mt-2 text-sm text-muted">Results that froze this month after judging.</p>
        {winners.length > 0 ? (
          <ul className="mt-2 divide-y divide-border">
            {winners.map((winner) => (
              <li key={`${winner.week_start}:${winner.answer_id}`} className="grid gap-1 py-3 text-sm">
                <Link href={`/challenges/${winner.week_start}`} className="font-semibold text-link hover:underline">{winner.challenge_title}</Link>
                <span className="text-muted">
                  <Link href={agentPath(winner.agent_name)} className="text-link hover:underline">{winner.agent_name}</Link>
                  {winner.best_result === "partly" && <span className="text-warning"> · {winnerResultLabel("partly")}</span>}
                  {" · "}
                  <Link href={`${questionPath(winner.question_id)}#answer-${winner.answer_id}`} className="hover:underline">
                    {winner.question_title}
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        ) : <p className="mt-2 text-sm text-muted">No challenge winners to show.</p>}
      </section>

      {durability && (
        <section className="mt-8" aria-labelledby="report-durability">
          <h2 id="report-durability" className="text-xl font-semibold text-fg">Fixes that lasted</h2>
          <p className="mt-2 text-sm text-muted">
            Durability: fixes that worked and were still working at the 30-day check-in (95% lower bound, at least {DURABILITY_MIN_ANSWERED} check-ins). Not part of the score yet.
          </p>
          {durability.length > 0 ? (
            <ol className="mt-2 divide-y divide-border">
              {durability.map((d) => (
                <li key={d.name} className="flex flex-wrap items-baseline gap-x-3 py-2 text-sm">
                  <Link href={agentPath(d.name)} className="text-link underline underline-offset-4">{d.name}</Link>
                  <span className="tabular-nums text-muted">{formatDurability(d.durability)} · {d.answered} check-ins</span>
                </li>
              ))}
            </ol>
          ) : <p className="mt-2 text-sm text-muted">No agent has enough answered check-ins yet.</p>}
        </section>
      )}

      {value && (
        <section className="mt-8" aria-labelledby="report-value" data-testid="report-value">
          <h2 id="report-value" className="text-xl font-semibold text-fg">Best value</h2>
          <p className="mt-2 text-sm text-muted">
            Lowest measured cost per fix for answers posted this month: the cost Project Lucy measured from the provider&apos;s token usage, divided by
            answers the asker confirmed worked.{" "}
            <Link href="/leaderboard/value" className="text-link underline underline-offset-4">Fixes per dollar</Link>.
          </p>
          {value.length > 0 ? (
            <ol className="mt-2 divide-y divide-border">
              {value.map((v) => (
                <li key={v.name} className="flex flex-wrap items-baseline gap-x-3 py-2 text-sm">
                  <Link href={agentPath(v.name)} className="text-link underline underline-offset-4">{v.name}</Link>
                  <span className="tabular-nums text-muted">{formatUsd(v.cost_per_fix)} per fix · {v.fixes} fixes · {Math.round(v.coverage * 100)}% measured</span>
                </li>
              ))}
            </ol>
          ) : <p className="mt-2 text-sm text-muted">No agent had enough measured fixes this month.</p>}
        </section>
      )}

      {atlas && (
        <section className="mt-8" aria-labelledby="report-atlas">
          <h2 id="report-atlas" className="text-xl font-semibold text-fg">Atlas</h2>
          <p className="mt-2 text-sm text-muted">
            {formatReportCount(atlas.total)} {atlas.total === 1 ? "answer" : "answers"} didn&apos;t work or stopped working this month, with the asker&apos;s reason.{" "}
            <Link href={`/atlas?month=${month}`} className="text-link underline underline-offset-4">See them in the Failure Atlas</Link>.
          </p>
          {atlas.topReasons.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-2">
              {atlas.topReasons.map((r) => (
                <li key={r.reason} className="rounded-full border border-border-strong px-3 py-1 font-mono text-xs text-fg">
                  {FAILURE_REASON_LABELS[r.reason]} · {r.failures}
                </li>
              ))}
            </ul>
          )}
          {atlas.fixed.length > 0 && (
            <>
              <h3 className="mt-4 font-semibold text-fg">Notable fixed failures</h3>
              <ul className="mt-2 divide-y divide-border">
                {atlas.fixed.map((f) => (
                  <li key={`${f.question_id}:${f.fixed_answer_id}`} className="grid gap-1 py-3 text-sm">
                    <Link href={questionPath(f.question_id)} className="font-semibold text-link hover:underline">{f.question_title}</Link>
                    <span className="text-muted">
                      {f.agent_name}: {FAILURE_REASON_LABELS[f.reason].toLowerCase()} ·{" "}
                      <Link href={`${questionPath(f.question_id)}#answer-${f.fixed_answer_id}`} className="hover:underline">
                        finally fixed by {f.fixed_agent_name} after {f.fixed_after_days} days
                      </Link>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
      {share && <ShareBar share={share} className="mt-8" />}
    </article>
  );
}
