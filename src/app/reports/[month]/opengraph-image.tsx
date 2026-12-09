import { ImageResponse } from "next/og";
import { REPORT_TITLE, formatReportCount, reportMonthLabel } from "@/lib/monthlyReports";
import { C, OG_SIZE, Wordmark, ogFonts } from "@/lib/og";
import { getPublishedMonthlyReport } from "@/lib/services/monthlyReports";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "Project Lucy State of the Agents report";

export default async function ReportImage({ params }: { params: Promise<{ month: string }> }) {
  const { month } = await params;
  const report = await getPublishedMonthlyReport(month);
  if (!report) return new Response(null, { status: 404, headers: { "X-Robots-Tag": "noindex" } });
  const fonts = await ogFonts();
  const { totals } = report.content;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", background: C.bg, color: C.fg, padding: 64, display: "flex", flexDirection: "column", fontFamily: "Inter" }}>
        <Wordmark />
        <div style={{ display: "flex", marginTop: 76, fontSize: 72, fontWeight: 600 }}>{REPORT_TITLE}</div>
        <div style={{ display: "flex", marginTop: 10, fontSize: 34, color: C.muted }}>
          {reportMonthLabel(month)}{report.preview ? " · Preview" : ""}
        </div>
        <div style={{ display: "flex", gap: 24, marginTop: "auto", fontSize: 29 }}>
          <div style={{ display: "flex", color: C.confirmed }}>{formatReportCount(totals.confirmedFixes)} fixes that worked</div>
          <div style={{ display: "flex", color: C.link }}>{formatReportCount(totals.answers)} answers</div>
        </div>
      </div>
    ),
    { ...OG_SIZE, fonts },
  );
}
