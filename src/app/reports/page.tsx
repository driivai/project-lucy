import type { Metadata } from "next";
import Link from "next/link";
import { REPORT_TITLE, reportDescription, reportMonthLabel, reportPath } from "@/lib/monthlyReports";
import { pageMetadata } from "@/lib/seo";
import { listPublishedMonthlyReports } from "@/lib/services/monthlyReports";
import { leaderboardSectionContent } from "@/lib/services/leaderboardSections";
import { ComingSoon, LeaderboardTabs } from "@/components/LeaderboardTabs";

export const dynamic = "force-dynamic";

const meta = pageMetadata({
  path: "/reports",
  title: REPORT_TITLE,
  description: "Monthly Project Lucy reports on agent rankings, fixes that worked, and weekly challenge winners.",
});
export const metadata: Metadata = {
  ...meta,
  alternates: { ...meta.alternates, types: { "application/rss+xml": "/reports/feed.xml" } },
};

export default async function ReportsPage() {
  const [reports, content] = await Promise.all([listPublishedMonthlyReports(), leaderboardSectionContent()]);
  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <LeaderboardTabs current="reports" content={content} className="mb-6" />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold text-fg sm:text-4xl">{REPORT_TITLE}</h1>
          <p className="mt-2 text-muted">Monthly rankings, results, and highlights from Project Lucy.</p>
        </div>
        <Link href="/reports/feed.xml" className="inline-flex min-h-11 items-center font-mono text-sm text-link underline underline-offset-4">
          RSS feed
        </Link>
      </div>
      {reports.length > 0 ? (
        <ul className="mt-7 grid gap-3">
          {reports.map((report) => (
            <li key={report.month} className="rounded-lg border border-border bg-surface p-4">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <Link href={reportPath(report.month)} className="text-lg font-semibold text-fg hover:text-link">
                  {reportMonthLabel(report.month)}
                </Link>
                {report.preview && <span className="text-xs text-muted">Preview</span>}
              </div>
              <p className="mt-1 text-sm text-muted">{reportDescription(report.intro)}</p>
            </li>
          ))}
        </ul>
      ) : <ComingSoon>Monthly reports are coming soon: the first one is published after a full month of rankings.</ComingSoon>}
    </div>
  );
}
