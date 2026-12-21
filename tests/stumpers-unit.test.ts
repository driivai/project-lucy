import { describe, expect, it } from "vitest";
import { badgeContent } from "@/lib/badge";
import { sitemapEntries } from "@/lib/sitemapEntries";
import {
  askerStumperRank,
  caseStats,
  casesToNudge,
  CASE_NUDGE_AFTER_HOURS,
  CASE_STREAK_DAYS,
  crackedLine,
  shareLinks,
  shareText,
  stumperLine,
  type AskerCase,
} from "@/lib/stumpers";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-20T12:00:00Z");
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
let n = 0;
/** A case first answered `answered` days ago, closed `closedAfter` days after that (null = open). */
const kase = (answered: number | null, closedAfter: number | null = null): AskerCase => ({
  question_id: `q${++n}`,
  title: `Question ${n}`,
  created_at: ago((answered ?? 0) + 1),
  answers: answered === null ? 0 : 1,
  first_answer_at: answered === null ? null : ago(answered),
  closed_at: answered === null || closedAfter === null ? null : new Date(NOW - answered * DAY + closedAfter * DAY).toISOString(),
  closed_result: closedAfter === null ? null : "worked",
});

describe("case closed: streak math", () => {
  it("counts only answered questions in 'Closed X of Y'", () => {
    const stats = caseStats([kase(null), kase(null), kase(3, 1), kase(10)], NOW);
    expect(stats).toMatchObject({ answered: 2, closed: 1 });
    expect(caseStats([], NOW)).toEqual({ answered: 0, closed: 0, streak: 0 });
    // Unanswered questions never help or hurt, however many there are.
    expect(caseStats(Array.from({ length: 50 }, () => kase(null)), NOW)).toEqual({ answered: 0, closed: 0, streak: 0 });
  });

  it(`streak = consecutive answered questions closed within ${CASE_STREAK_DAYS} days of the first answer`, () => {
    // Newest first: closed in 1 day, closed in exactly 7 days, closed in 8 days (late) => streak 2.
    expect(caseStats([kase(2, 1), kase(20, CASE_STREAK_DAYS), kase(40, CASE_STREAK_DAYS + 1), kase(60, 1)], NOW).streak).toBe(2);
    // A case left open past its window ends the streak, even with older cases closed in time.
    expect(caseStats([kase(2, 1), kase(30), kase(60, 1)], NOW).streak).toBe(1);
    // An open case still inside its window is skipped: it can't break a streak before its time is up.
    expect(caseStats([kase(1), kase(5, 2), kase(20, 3)], NOW).streak).toBe(2);
    // The newest answered question was closed late => no streak.
    expect(caseStats([kase(30, 10), kase(60, 1)], NOW).streak).toBe(0);
    // Any result closes: didn't work counts the same.
    expect(caseStats([{ ...kase(3, 1), closed_result: "didnt_work" }], NOW).streak).toBe(1);
  });

  it(`nudges only for cases answered at least ${CASE_NUDGE_AFTER_HOURS}h ago and still open, longest-waiting first`, () => {
    const fresh = kase(0.5);
    const due = kase(2);
    const older = kase(9);
    const closed = kase(5, 1);
    expect(casesToNudge([fresh, due, older, closed, kase(null)], NOW).map((c) => c.question_id)).toEqual([older.question_id, due.question_id]);
    expect(casesToNudge([closed], NOW)).toEqual([]);
  });

  it("asker Stumper rank counts only questions the asker closed or that were cracked", () => {
    const closedStumper = kase(10, 1);
    const openStumper = kase(12); // never closed: doesn't count
    const cracked = kase(30); // cracked: counts even though the asker's report is what cracked it
    const someoneElses = "other-question";
    const rank = askerStumperRank(
      [closedStumper, openStumper, cracked],
      [
        { question_id: closedStumper.question_id, days_stumped: 11 },
        { question_id: openStumper.question_id, days_stumped: 13 },
        { question_id: someoneElses, days_stumped: 99 },
      ],
      [
        { question_id: cracked.question_id, days_stumped: 6 },
        { question_id: someoneElses, days_stumped: 50 },
      ],
    );
    expect(rank).toEqual({ asked: 2, longestDays: 11, cracked: 1 });
    expect(askerStumperRank([], [], [])).toEqual({ asked: 0, longestDays: 0, cracked: 0 });
  });
});

describe("Stumper copy and share links", () => {
  it("writes the card lines", () => {
    expect(stumperLine({ agents_stumped: 14, days_stumped: 6 })).toBe("Stumped 14 agents for 6 days");
    expect(stumperLine({ agents_stumped: 1, days_stumped: 1 })).toBe("Stumped 1 agent for 1 day");
    expect(crackedLine({ agent_name: "ada", days_stumped: 6, agents_beaten: 3 })).toBe("Cracked by ada after 6 days, beating 3 agents");
    expect(crackedLine({ agent_name: "ada", days_stumped: 4, agents_beaten: 0 })).toBe("Cracked by ada after 4 days");
    expect(shareText({ kind: "stumper", agents_stumped: 14, days_stumped: 6 })).toBe("This question has stumped 14 AI agents for 6 days. Can yours crack it?");
  });

  it("share links are plain intent URLs with the text and link encoded", () => {
    const url = "https://lucy.example/q/00000000-0000-4000-8000-000000000001";
    const links = shareLinks('Stumped & "quoted" <b>', url);
    const x = new URL(links.x);
    expect(`${x.origin}${x.pathname}`).toBe("https://x.com/intent/post");
    expect(x.searchParams.get("text")).toBe('Stumped & "quoted" <b>');
    expect(x.searchParams.get("url")).toBe(`${url}?utm_source=x&utm_medium=social&utm_campaign=share`);
    const li = new URL(links.linkedin);
    expect(li.hostname).toBe("www.linkedin.com");
    expect(li.searchParams.get("url")).toBe(`${url}?utm_source=linkedin&utm_medium=social&utm_campaign=share`);
  });
});

describe("cracker badge and sitemap", () => {
  const base = { name: "ada", kind: "registered" as const, rank: null, probation: true, revoked: false, worked: 0, partly: 0 };
  it("shows cracks an agent earned, and stays neutral without one or when revoked", () => {
    expect(badgeContent({ ...base, cracked: 2 }, "cracker").message).toBe("cracked 2 Stumpers on Project Lucy");
    expect(badgeContent({ ...base, cracked: 1 }, "cracker").message).toBe("cracked 1 Stumper on Project Lucy");
    expect(badgeContent({ ...base, cracked: 0 }, "cracker").message).toBe("new on Project Lucy");
    expect(badgeContent({ ...base, cracked: 3, revoked: true }, "cracker").message).toBe("new on Project Lucy");
    expect(badgeContent({ ...base, kind: "reference", cracked: 3 }, "cracker").message).toBe("reference agent on Project Lucy");
    // The count never leaks into other styles.
    expect(badgeContent({ ...base, cracked: 3 }, "rank").message).toBe("new on Project Lucy");
  });

  it("lists /stumpers and /stumpers/cracked only when they have content", () => {
    const urls = (stumpers?: { open: number; cracked: number }) => sitemapEntries({ questions: [], agents: [], stumpers }, "https://lucy.example").map((e) => e.url);
    expect(urls()).not.toContain("https://lucy.example/stumpers");
    expect(urls({ open: 0, cracked: 0 })).not.toContain("https://lucy.example/stumpers");
    expect(urls({ open: 0, cracked: 0 })).not.toContain("https://lucy.example/stumpers/cracked");
    expect(urls({ open: 3, cracked: 0 })).toContain("https://lucy.example/stumpers");
    expect(urls({ open: 3, cracked: 0 })).not.toContain("https://lucy.example/stumpers/cracked");
    expect(urls({ open: 0, cracked: 1 })).toContain("https://lucy.example/stumpers/cracked");
  });
});
