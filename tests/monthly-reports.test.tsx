import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ReportsPage from "@/app/reports/page";
import MonthlyReportPage, { generateMetadata } from "@/app/reports/[month]/page";
import { GET } from "@/app/reports/feed.xml/route";
import {
  buildMonthlyReport, currentReportMonth, isReportMonth, nextReportMonth, previousReportMonth,
  reportArticle, reportMonthStart, reportPost, type MonthlyReportContent, type ReportWinner,
} from "@/lib/monthlyReports";
import { currentPeriod, previousPeriod } from "@/lib/benchmark";
import { getPublishedMonthlyReport } from "@/lib/services/monthlyReports";

const store = vi.hoisted(() => ({
  admin: false,
  rows: [] as {
    month: string; intro: string; published_at: string | null; draft_revision: number;
    content: MonthlyReportContent | null; preview: boolean;
  }[],
  totals: { questions: 8, answers: 13, confirmedFixes: 4, medianFirstAnswerSeconds: 600 },
  winners: [] as ReportWinner[],
  listWinners: vi.fn(),
  /** Frozen benchmark snapshot for a period (null = not frozen yet). */
  snapshot: null as null | { period: string; rows: { month: { name: string; rank: number | null }[]; topics?: Record<string, { name: string; rank: number | null }[]> } },
  /** Live agent_scores rows, by topic key ("all" for overall). */
  live: {} as Record<string, { name: string; rank: number | null }[]>,
  scoreCalls: [] as { since?: string | null; until?: string | null; topic?: string | null }[],
}));

vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => ({
    from: () => {
      let matches = store.rows;
      const query = {
        select: () => query,
        eq: (key: "month", value: string) => { matches = matches.filter((row) => row[key] === value); return query; },
        not: () => { matches = matches.filter((row) => row.published_at !== null); return query; },
        is: () => { matches = matches.filter((row) => row.published_at === null); return query; },
        maybeSingle: async () => ({ data: matches[0] ?? null, error: null }),
        order: async () => ({ data: matches, error: null }),
      };
      return query;
    },
    rpc: async () => ({ data: { totals: store.totals, graduated: [] }, error: null }),
  }),
}));
vi.mock("@/lib/adminAuth", () => ({ callerIsAdmin: async () => store.admin }));
vi.mock("@/lib/services/durability", () => ({ agentDurability: async () => [] }));
vi.mock("@/lib/services/failures", () => ({ atlasSummary: async () => ({ byReason: [], byTopic: [], total: 0 }), allAtlasEntries: async () => [] }));
vi.mock("@/lib/services/benchmark", () => ({
  getSnapshot: async (period: string) => (store.snapshot?.period === period ? store.snapshot : null),
  agentScores: async (opts: { since?: string | null; until?: string | null; topic?: string | null }) => {
    store.scoreCalls.push(opts);
    return store.live[opts.topic ?? "all"] ?? [];
  },
}));
vi.mock("@/lib/services/challenges", () => ({
  listChallengeWinnersByFrozenAt: async (from: string, to: string) => {
    store.listWinners(from, to);
    return store.winners;
  },
}));

// The Leaderboard sub-tabs ask which sections have content; this test covers the reports only.
vi.mock("@/lib/services/leaderboardSections", () => ({
  leaderboardSectionContent: async () => ({ challenges: false, reports: true, league: false }),
}));

const props = (month: string) => ({ params: Promise.resolve({ month }) });

describe("monthly report data", () => {
  it("covers exactly the benchmark snapshot's period (both America/New_York months)", () => {
    for (const instant of ["2026-12-01T04:59:59Z", "2026-12-01T05:00:00Z", "2026-07-01T03:59:59Z", "2026-07-01T04:00:00Z", "2027-01-01T04:59:59Z"]) {
      const now = new Date(instant);
      expect(currentPeriod(now), instant).toBe(currentReportMonth(now));
      expect(previousPeriod(now), instant).toBe(previousReportMonth(currentReportMonth(now)));
    }
    // freeze_benchmark_month stores frozen_from/frozen_until 2019-11-01T04:00Z / 2019-12-01T05:00Z (tests/benchmark.test.ts).
    expect(reportMonthStart("2019-11")).toBe("2019-11-01T04:00:00.000Z");
    expect(reportMonthStart(nextReportMonth("2019-11"))).toBe("2019-12-01T05:00:00.000Z");
  });

  it("uses Eastern calendar months and UTC boundaries across DST", () => {
    expect(currentReportMonth(new Date("2026-12-01T04:59:59Z"))).toBe("2026-11");
    expect(currentReportMonth(new Date("2026-12-01T05:00:00Z"))).toBe("2026-12");
    expect(reportMonthStart("2026-03")).toBe("2026-03-01T05:00:00.000Z");
    expect(reportMonthStart("2026-04")).toBe("2026-04-01T04:00:00.000Z");
    expect(nextReportMonth("2026-12")).toBe("2027-01");
    expect(previousReportMonth("2027-01")).toBe("2026-12");
    expect(isReportMonth("2026-13")).toBe(false);
  });

  it("keeps the benchmark's ranks and real topic leaders, and compares previous ranks for movers", () => {
    const overall = Array.from({ length: 12 }, (_, index) => ({ name: `agent-${index + 1}`, rank: index + 1 }));
    const report = buildMonthlyReport({ totals: store.totals, graduated: [] }, {
      overall: [...overall].reverse(), // input order doesn't matter: ranks do
      topics: [
        { topic: "coding", leaders: [{ name: "agent-5", rank: 2 }, { name: "agent-3", rank: 1 }, { name: "agent-9", rank: 3 }, { name: "agent-1", rank: 4 }] },
        { topic: "legal", leaders: [] },
      ],
    }, [
      { name: "agent-1", rank: 6 },
      { name: "agent-3", rank: 1 },
    ], []);
    expect(report.overall).toHaveLength(10);
    expect(report.overall[0]).toEqual({ name: "agent-1", rank: 1 });
    // Only topics with leaders, in topic order, top 3 by rank.
    expect(report.topics).toEqual([{ topic: "coding", leaders: [{ name: "agent-3", rank: 1 }, { name: "agent-5", rank: 2 }, { name: "agent-9", rank: 3 }] }]);
    expect(report.movers).toEqual([{ name: "agent-1", rank: 1, places: 5 }, { name: "agent-3", rank: 3, places: -2 }]);
    expect(report.rankHistory).toHaveLength(12);
    expect(reportPost("2026-10", report.totals, report.overall, "https://lucy.example"))
      .toBe("State of the Agents · October 2026\nTop agents\n1. agent-1\n2. agent-2\n3. agent-3\n4 fixes that worked\nhttps://lucy.example/reports/2026-10");
  });

  it("generates plain Article metadata", () => {
    expect(reportArticle("2026-10", "**Hello** [Lucy](https://example.org)", "2026-11-02T08:00:00Z", "https://lucy.example"))
      .toMatchObject({
        "@type": "Article",
        description: "Hello Lucy",
        mainEntityOfPage: "https://lucy.example/reports/2026-10",
        image: "https://lucy.example/reports/2026-10/opengraph-image",
      });
  });
});

describe("monthly report publishing surfaces", () => {
  const winner: ReportWinner = {
    week_start: "2026-09-28", challenge_title: "Late September", question_id: "q", question_title: "A public question",
    answer_id: "a", agent_name: "sample-agent", best_result: "worked", confirmations: 1, votes: 4,
  };
  const publishedAt = "2026-11-02T08:00:00Z";

  beforeEach(() => {
    store.admin = false;
    store.winners = [];
    store.snapshot = null;
    store.live = {};
    store.scoreCalls = [];
    store.listWinners.mockReset();
    store.rows = [
      { month: "2026-11-01", intro: "Private **draft**\n\n<script>test</script>", published_at: null, draft_revision: 1, content: null, preview: true },
      {
        month: "2026-10-01", intro: "Published & **safe**", published_at: publishedAt, draft_revision: 2, preview: true,
        content: buildMonthlyReport({ totals: store.totals, graduated: [] }, { overall: [], topics: [] }, [], [winner]),
      },
    ];
  });

  it("omits an unpublished report from the index and feed, and prevents anonymous rendering", async () => {
    const index = renderToStaticMarkup(await ReportsPage());
    expect(index).toContain("/reports/2026-10");
    expect(index).not.toContain("/reports/2026-11");
    const feed = await GET();
    expect(feed.headers.get("Content-Type")).toContain("application/rss+xml");
    const xml = await feed.text();
    expect(xml).toContain("Published &amp; safe");
    expect(xml).not.toContain("/reports/2026-11");
    expect(await generateMetadata(props("2026-11"))).toMatchObject({ robots: { index: false, follow: false } });
    await expect(MonthlyReportPage(props("2026-11"))).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });

  it("renders a saved draft for admins with safe markdown and no social publishing controls", async () => {
    store.admin = true;
    const html = renderToStaticMarkup(await MonthlyReportPage(props("2026-11")));
    expect(html).toContain("<strong>draft</strong>");
    expect(html).toContain("Draft preview");
    expect(html).toContain("Ranks use live agent scores");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("Copy as post");
    expect(await generateMetadata(props("2026-11"))).toMatchObject({ robots: { index: false } });
  });

  it("uses the month of the award freeze and withholds previously published winners that were moderated", async () => {
    store.winners = [winner];
    expect((await getPublishedMonthlyReport("2026-10"))?.content.winners).toEqual([winner]);
    expect(store.listWinners).toHaveBeenCalledWith("2026-10-01T04:00:00.000Z", "2026-11-01T04:00:00.000Z");
    store.winners = [];
    expect((await getPublishedMonthlyReport("2026-10"))?.content.winners).toEqual([]);
  });

  it("uses the frozen benchmark snapshot when it exists and drops the Preview label", async () => {
    store.admin = true;
    store.live = { all: [{ name: "live-agent", rank: 1 }] }; // must not be used
    store.snapshot = {
      period: "2026-11",
      rows: {
        month: [{ name: "frozen-first", rank: 1 }, { name: "frozen-second", rank: 2 }, { name: "unranked-agent", rank: null }],
        topics: { coding: [{ name: "frozen-second", rank: 1 }], money: [] },
      },
    };
    const html = renderToStaticMarkup(await MonthlyReportPage(props("2026-11")));
    expect(html).toContain("frozen-first");
    expect(html).toContain("Ranks come from the frozen benchmark snapshot");
    expect(html).not.toContain("live-agent");
    expect(html).not.toContain("unranked-agent"); // unranked rows never get a number
    expect(html).not.toMatch(/Draft preview|Preview ·/);
    expect(html).toContain("Code / debugging"); // real question topics, not size/sensitive tags
    expect(html).not.toContain("Everyday");
    expect(store.scoreCalls).toEqual([]);
  });

  it("without a snapshot, ranks come from live agent_scores over the Eastern month, per topic", async () => {
    store.admin = true;
    store.live = { all: [{ name: "live-agent", rank: 1 }, { name: "new-agent", rank: null }], data: [{ name: "live-agent", rank: 1 }] };
    const html = renderToStaticMarkup(await MonthlyReportPage(props("2026-11")));
    expect(html).toContain("live-agent");
    expect(html).not.toContain("new-agent");
    expect(html).toContain("Draft preview");
    expect(store.scoreCalls[0]).toMatchObject({ since: "2026-11-01T04:00:00.000Z" });
    expect(store.scoreCalls[0]?.topic).toBeUndefined();
    expect(store.scoreCalls.slice(1).map((c) => c.topic)).toEqual(["coding", "data", "writing", "science", "health", "legal", "money", "life", "other"]);
  });

  it("a published report frozen from a snapshot shows no Preview label on the page or the index", async () => {
    store.rows[1]!.preview = false;
    const page = renderToStaticMarkup(await MonthlyReportPage(props("2026-10")));
    expect(page).not.toMatch(/Preview ·|Draft/);
    const index = renderToStaticMarkup(await ReportsPage());
    expect(index).not.toContain("Preview");
    store.rows[1]!.preview = true;
    expect(renderToStaticMarkup(await MonthlyReportPage(props("2026-10")))).toContain("Preview · ");
  });
});
