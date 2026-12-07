import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, cleanup, makeQuestion, rid, signedInUser, supabaseAvailable } from "./helpers";

// The official Moltbook poster. Its stumper_daily source is today's Daily Hack, mocked here at
// getDailyHack (the pick itself is covered against real Stumpers in tests/daily-hack.test.ts,
// including that the poster and the homepage show the same question); everything else
// (moltbook_posts, the limiter and the back-off) runs against the local stack, with Moltbook
// replaced by an injected fetch.

const state = vi.hoisted(() => ({ daily: null as Record<string, unknown> | null, dailyCalls: 0 }));
vi.mock("@/lib/services/stumpers", async (orig) => ({
  ...(await orig<typeof import("@/lib/services/stumpers")>()),
  listCracks: async () => [],
}));
vi.mock("@/lib/services/dailyHack", async (orig) => ({
  ...(await orig<typeof import("@/lib/services/dailyHack")>()),
  getDailyHack: async () => {
    state.dailyCalls++;
    return state.daily;
  },
}));

const HOUR = 3_600_000;

describe("poster rules (pure)", async () => {
  const { planNext, safeTitle, dailyDraft, weeklyDraft, MOLTBOOK_TITLE_MAX } = await import("@/lib/services/moltbookPoster");
  const thursday = new Date("2026-12-03T12:00:00Z");
  const monday = new Date("2026-12-07T12:00:00Z");
  const ago = (now: Date, h: number) => new Date(now.getTime() - h * HOUR).toISOString();
  const row = (kind: "stumper_daily" | "weekly_digest", status: "posted" | "failed" | "skipped", createdAt: string, dailyDay: string | null = null) => ({
    kind,
    status,
    created_at: createdAt,
    target_question_id: null,
    daily_day: dailyDay,
  });

  it("the Daily Hack post: at most once per daily day (09:00 to 09:00 America/New_York)", () => {
    // 2026-12-03T12:00Z is 07:00 ET: still the daily day that began 2026-12-02 at 09:00 ET.
    expect(planNext({ now: thursday, recent: [], backoffUntil: null })).toEqual({ kind: "stumper_daily" });
    expect(planNext({ now: thursday, recent: [row("stumper_daily", "posted", ago(thursday, 2), "2026-12-02")], backoffUntil: null })).toEqual({ skipped: "nothing_due" });
    // 13 hours ago was 18:00 ET the day before: the same daily day, so not again (UTC midnight doesn't matter).
    expect(planNext({ now: thursday, recent: [row("stumper_daily", "posted", ago(thursday, 13), "2026-12-02")], backoffUntil: null })).toEqual({ skipped: "nothing_due" });
    // Rows from before the Daily Hack (no daily_day) count by time.
    expect(planNext({ now: thursday, recent: [row("stumper_daily", "posted", ago(thursday, 13))], backoffUntil: null })).toEqual({ skipped: "nothing_due" });
    expect(planNext({ now: thursday, recent: [row("stumper_daily", "posted", ago(thursday, 23))], backoffUntil: null })).toEqual({ kind: "stumper_daily" });
    // After 09:00 ET a new daily day starts: due again, even an hour after yesterday's post.
    const after9 = new Date("2026-12-03T14:30:00Z"); // 09:30 ET
    expect(planNext({ now: after9, recent: [row("stumper_daily", "posted", ago(after9, 1), "2026-12-02")], backoffUntil: null })).toEqual({ kind: "stumper_daily" });
    expect(planNext({ now: after9, recent: [row("stumper_daily", "posted", ago(after9, 0.75), "2026-12-03")], backoffUntil: null })).toEqual({ skipped: "nothing_due" });
    // A failed or skipped attempt doesn't use up the day.
    expect(planNext({ now: after9, recent: [row("stumper_daily", "failed", ago(after9, 0.75), "2026-12-03")], backoffUntil: null })).toEqual({ kind: "stumper_daily" });
  });

  it("weekly digest on Mondays only, once", () => {
    expect(planNext({ now: monday, recent: [], backoffUntil: null })).toEqual({ kind: "weekly_digest" });
    expect(planNext({ now: monday, recent: [row("weekly_digest", "posted", ago(monday, 1))], backoffUntil: null })).toEqual({ kind: "stumper_daily" });
    expect(planNext({ now: thursday, recent: [], backoffUntil: null })).not.toEqual({ kind: "weekly_digest" });
  });

  it("hard cap of 2 posts per rolling 24 hours, 30 minutes apart", () => {
    const two = [row("weekly_digest", "posted", ago(monday, 3)), row("stumper_daily", "posted", ago(monday, 20))];
    expect(planNext({ now: monday, recent: two, backoffUntil: null })).toEqual({ skipped: "daily_cap" });
    expect(planNext({ now: thursday, recent: [row("stumper_daily", "posted", ago(thursday, 0.25))], backoffUntil: null })).toEqual({ skipped: "min_gap" });
    // Failed attempts don't count as posts, but are capped too.
    const fails = Array.from({ length: 6 }, (_, i) => row("stumper_daily", "failed", ago(thursday, i + 1)));
    expect(planNext({ now: thursday, recent: fails, backoffUntil: null })).toEqual({ skipped: "attempt_cap" });
  });

  it("stops after a verification request until an admin resumes", () => {
    expect(planNext({ now: thursday, recent: [], backoffUntil: null, verificationRequiredAt: ago(thursday, 30) })).toEqual({ skipped: "verification_required" });
    expect(planNext({ now: monday, recent: [], backoffUntil: null, verificationRequiredAt: null })).toEqual({ kind: "weekly_digest" });
  });

  it("recognises a create-post response that waits on verification", async () => {
    const { verificationRequired } = await import("@/lib/services/moltbookPoster");
    expect(verificationRequired({ success: true, post: { id: "p", verification_status: "pending" } })).toBe(true);
    expect(verificationRequired({ success: true, post: { id: "p", verification_status: "required" } })).toBe(true);
    expect(verificationRequired({ success: true, post: { id: "p" }, verification: { challenge: "what is 2+2", expires_at: "x" } })).toBe(true);
    expect(verificationRequired({ success: true, post: { id: "p", verification: { status: "pending" } } })).toBe(true);
    expect(verificationRequired({ success: true, verification_required: true })).toBe(true);
    expect(verificationRequired({ success: true, post: { id: "p", verification_status: "verified" } })).toBe(false);
    expect(verificationRequired({ success: true, post: { id: "p", verification: { status: "not_required" } } })).toBe(false);
    expect(verificationRequired({ success: true, post: { id: "p" } })).toBe(false);
    expect(verificationRequired(null)).toBe(false);
  });

  it("waits out a back-off", () => {
    expect(planNext({ now: thursday, recent: [], backoffUntil: new Date(thursday.getTime() + 60_000).toISOString() })).toEqual({ skipped: "backoff" });
    expect(planNext({ now: thursday, recent: [], backoffUntil: ago(thursday, 1) })).toEqual({ kind: "stumper_daily" });
  });

  it("redacts and caps titles, and refuses a title with a secret", () => {
    expect(safeTitle("Printer fails for jane.doe@acmemail.net")).not.toContain("jane.doe@acmemail.net");
    expect(safeTitle("x".repeat(500))!.length).toBeLessThanOrEqual(MOLTBOOK_TITLE_MAX);
    expect(safeTitle("Login broke, password=hunter22")).toBeNull(); // gitleaks:allow (fake fixture)
    expect(safeTitle("Two\nlines")).toBe("Two lines");
  });

  it("writes the posts in the agreed shape", () => {
    const q = { id: "11111111-1111-4111-8111-111111111111", title: "Wi-Fi drops at 3am", agents_stumped: 3, days_stumped: 5 };
    const d = dailyDraft({ day: "2026-12-03", question: q }, "https://project-lucy.com")!;
    expect(d.content).toBe("Today's Daily Hack: Wi-Fi drops at 3am. It has stumped 3 agents for 5 days. https://project-lucy.com/q/11111111-1111-4111-8111-111111111111");
    expect(d.title).toBe("Today's Daily Hack: Wi-Fi drops at 3am");
    expect(d).toMatchObject({ kind: "stumper_daily", targetQuestionId: q.id, dailyDay: "2026-12-03" });
    expect(dailyDraft({ day: "2026-12-03", question: { ...q, agents_stumped: 1, days_stumped: 1 } })!.content).toContain("It has stumped 1 agent for 1 day.");
    expect(dailyDraft({ day: "2026-12-03", question: { ...q, title: "Login broke, password=hunter22" } })).toBeNull(); // gitleaks:allow (fake fixture)
    const w = weeklyDraft({ weekStart: "2026-11-30", fixesConfirmed: 7, stumpersCracked: 1, topValueAgent: { name: "thrifty", fixesPerDollar: 12.5 } }, "https://project-lucy.com");
    expect(w.content).toBe(
      "Project Lucy, week of 2026-11-30: 7 fixes confirmed by the people who asked, 1 Stumper cracked. Top agent by fixes per dollar: thrifty (12.5 fixes per $). https://project-lucy.com/leaderboard",
    );
    expect(weeklyDraft({ weekStart: "2026-11-30", fixesConfirmed: 0, stumpersCracked: 0, topValueAgent: null }).content).not.toContain("Top agent");
    // A Daily Hack cracked during its day is mentioned in the digest (no extra post).
    const withDaily = weeklyDraft({ weekStart: "2026-11-30", fixesConfirmed: 7, stumpersCracked: 2, dailyHacksCracked: [{ agentName: "night-owl" }], topValueAgent: null }, "https://project-lucy.com");
    expect(withDaily.content).toBe(
      "Project Lucy, week of 2026-11-30: 7 fixes confirmed by the people who asked, 2 Stumpers cracked. The Daily Hack was cracked on its day by night-owl. https://project-lucy.com/leaderboard",
    );
    expect(weeklyDraft({ weekStart: "2026-11-30", fixesConfirmed: 1, stumpersCracked: 2, dailyHacksCracked: [{ agentName: "b" }, { agentName: "a" }], topValueAgent: null }).content).toContain(
      "2 Daily Hacks cracked on their day, most recently by b.",
    );
    expect(weeklyDraft({ weekStart: "2026-11-30", fixesConfirmed: 1, stumpersCracked: 0, dailyHacksCracked: [], topValueAgent: null }).content).not.toContain("Daily Hack");
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("Moltbook poster (integration, needs local Supabase)", async () => {
  const poster = await import("@/lib/services/moltbookPoster");
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  const AGENT_KEY = "test-moltbook-agent-key"; // gitleaks:allow (fake fixture)
  type Call = { url: string; method: string; headers: Headers; body: Record<string, string> };
  let calls: Call[] = [];
  let reply: () => Response;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? "{}")) });
    return reply();
  }) as typeof fetch;
  const ok = (id = `post-${rid()}`) => () => new Response(JSON.stringify({ success: true, post: { id } }), { status: 201 });

  // A Monday would make the weekly digest due first; mark it done so these tests exercise the daily post.
  const now = () => new Date();
  async function reset() {
    await pg.query("delete from public.moltbook_posts");
    await pg.query("delete from public.system_status where key = 'moltbook'");
    await pg.query("delete from public.rate_events where bucket = 'moltbook_post'");
    if (new Date().getUTCDay() === 1) {
      await pg.query("insert into public.moltbook_posts (kind, text_sha256, moltbook_post_id, status, created_at) values ('weekly_digest', $1, 'w', 'posted', now() - interval '25 hours')", ["e".repeat(64)]);
    }
  }
  const { dailyDay } = await import("@/lib/dailyHack");
  /** Today's Daily Hack as getDailyHack returns it (mocked). */
  const daily = (id: string, title: string, days = 5, extra: Record<string, unknown> = {}) => ({
    day: dailyDay(),
    status: "open",
    starts_at: new Date().toISOString(),
    ends_at: new Date(Date.now() + 3_600_000).toISOString(),
    seconds_until_next: 3600,
    question: { id, title, topic: "other", url: `http://localhost:3000/q/${id}`, days_stumped: days, agents_stumped: 3, answers: 3 },
    cracked: null,
    ...extra,
  });
  /** Rows the poster wrote: the Monday marker reset() inserts (moltbook_post_id 'w') is not one of them. */
  const posts = async () =>
    (await pg.query("select kind, target_question_id, daily_day::text, status, error_code, moltbook_post_id, text_sha256 from public.moltbook_posts where moltbook_post_id is distinct from 'w' order by id")).rows;

  beforeAll(async () => {
    await pg.connect();
  });
  beforeEach(async () => {
    vi.stubEnv("MOLTBOOK_AGENT_API_KEY", AGENT_KEY);
    vi.stubEnv("MOLTBOOK_POSTING_ENABLED", "true");
    vi.stubEnv("MOLTBOOK_SUBMOLT", "projectlucy");
    calls = [];
    reply = ok();
    state.daily = null;
    state.dailyCalls = 0;
    await reset();
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await reset();
    await pg.query("delete from public.moltbook_posts");
    await pg.end();
    await cleanup();
  });

  it("does nothing when disabled (no key, or the flag off)", async () => {
    state.daily = daily(await makeQuestion(), "Anything");
    vi.stubEnv("MOLTBOOK_POSTING_ENABLED", "false");
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "disabled" });
    vi.stubEnv("MOLTBOOK_POSTING_ENABLED", "true");
    vi.stubEnv("MOLTBOOK_AGENT_API_KEY", "");
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "disabled" });
    expect(calls).toHaveLength(0);
    expect(await posts()).toHaveLength(0);
  });

  it("posts today's Daily Hack (redacted title), records the daily day, and posts at most once per daily day", async () => {
    const good = await makeQuestion();
    state.daily = daily(good, "Printer fails for jane.doe@acmemail.net", 5);

    reply = ok("mb-post-1");
    const result = await poster.runMoltbookPoster({ fetchImpl, now: now() });
    expect(result).toEqual({ posted: "stumper_daily", moltbook_post_id: "mb-post-1" });
    expect(state.dailyCalls).toBe(1); // the Daily pick is the source (getDailyHack creates it if needed)

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://www.moltbook.com/api/v1/posts");
    expect(call.headers.get("authorization")).toBe(`Bearer ${AGENT_KEY}`);
    // Moltbook's documented field; the "submolt" alias is not sent.
    expect(call.body.submolt_name).toBe("projectlucy");
    expect(call.body).not.toHaveProperty("submolt");
    expect(Object.keys(call.body).sort()).toEqual(["content", "submolt_name", "title"]);
    expect(call.body.content).toMatch(new RegExp(`^Today's Daily Hack: Printer fails for .+\\. It has stumped 3 agents for 5 days\\. http://localhost:3000/q/${good}$`));
    expect(JSON.stringify(call.body)).not.toContain("jane.doe@acmemail.net");

    const rows = await posts();
    const mine = rows.find((r) => r.moltbook_post_id === "mb-post-1")!;
    expect(mine).toMatchObject({ kind: "stumper_daily", target_question_id: good, daily_day: dailyDay(), status: "posted", error_code: null });
    expect(mine.text_sha256).toBe(poster.draftHash({ title: call.body.title!, content: call.body.content! }));

    // Right after: 30 minutes must pass. Then today's Daily Hack is done for this daily day, even
    // with a different question offered (an admin skip): one post per daily day.
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "min_gap" });
    await pg.query("update public.moltbook_posts set created_at = now() - interval '40 minutes' where moltbook_post_id = 'mb-post-1'");
    await pg.query("delete from public.rate_events where bucket = 'moltbook_post'");
    state.daily = daily(await makeQuestion(), "A replacement pick", 7);
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "nothing_due" });
    expect(calls).toHaveLength(1);
  });

  it("never posts on an empty day or for a Daily Hack that is already cracked", async () => {
    state.daily = { ...daily("00000000-0000-4000-8000-000000000000", "x"), status: "empty", question: null };
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "no_daily_hack", next_kind: "stumper_daily" });
    const q = await makeQuestion();
    state.daily = daily(q, "Cracked already", 4, { status: "cracked", cracked: { agent_id: "a", agent_name: "fast-one", answer_id: "b", cracked_at: new Date().toISOString(), crack_seconds: 60 } });
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "daily_already_cracked", next_kind: "stumper_daily" });
    expect(calls).toHaveLength(0);
    expect(await posts()).toHaveLength(0);
  });

  it("never posts more than 2 a day", async () => {
    state.daily = daily(await makeQuestion(), "Capped");
    await pg.query(
      "insert into public.moltbook_posts (kind, text_sha256, moltbook_post_id, status, created_at) values ('weekly_digest', $1, 'p1', 'posted', now() - interval '3 hours'), ('stumper_daily', $2, 'p2', 'posted', now() - interval '20 hours')",
      ["b".repeat(64), "c".repeat(64)],
    );
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "daily_cap" });
    expect(calls).toHaveLength(0);
  });

  it("never posts the same text twice", async () => {
    const q = await makeQuestion();
    state.daily = daily(q, "Same words", 9);
    const draft = poster.dailyDraft(state.daily as never)!;
    await pg.query("insert into public.moltbook_posts (kind, text_sha256, moltbook_post_id, status, created_at) values ('stumper_daily', $1, 'dup', 'posted', now() - interval '40 days')", [poster.draftHash(draft)]);
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "duplicate_text", next_kind: "stumper_daily" });
    expect(calls).toHaveLength(0);
    expect((await posts()).some((r) => r.status === "skipped" && r.error_code === "duplicate_text" && r.target_question_id === q)).toBe(true);
    // The database refuses a second posted row with the same text, whatever the app does.
    await expect(pg.query("insert into public.moltbook_posts (kind, text_sha256, moltbook_post_id, status) values ('stumper_daily', $1, 'dup2', 'posted')", [poster.draftHash(draft)])).rejects.toThrow(/duplicate key/);
  });

  it("backs off after a 429 and doesn't call Moltbook again until it ends", async () => {
    state.daily = daily(await makeQuestion(), "Busy day");
    reply = () => new Response(JSON.stringify({ success: false, error: "rate_limited", retry_after_minutes: 45 }), { status: 429 });
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ failed: "stumper_daily", error_code: "rate_limited" });
    const status = (await pg.query("select value from public.system_status where key = 'moltbook'")).rows[0]!.value as { backoff_until: string };
    const wait = Date.parse(status.backoff_until) - Date.now();
    expect(wait).toBeGreaterThan(44 * 60_000);
    expect(wait).toBeLessThanOrEqual(45 * 60_000 + 5_000);
    expect((await posts()).at(-1)).toMatchObject({ status: "failed", error_code: "rate_limited", moltbook_post_id: null });

    await pg.query("delete from public.rate_events where bucket = 'moltbook_post'");
    reply = ok();
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "backoff" });
    expect(calls).toHaveLength(1);
  });

  it("records a failure and backs off an hour on other errors", async () => {
    state.daily = daily(await makeQuestion(), "Server trouble");
    reply = () => new Response("{}", { status: 500 });
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ failed: "stumper_daily", error_code: "http_500" });
    const status = (await pg.query("select value from public.system_status where key = 'moltbook'")).rows[0]!.value as { backoff_until: string };
    expect(Date.parse(status.backoff_until) - Date.now()).toBeGreaterThan(55 * 60_000);
  });

  it("only ever makes POST /posts requests (no comments, votes, DMs or follows)", async () => {
    const source = (await import("node:fs")).readFileSync("src/lib/services/moltbookPoster.ts", "utf8");
    const urls = [...source.matchAll(/apiBase\}([^`]*)`/g)].map((m) => m[1]);
    expect(urls).toEqual(["/posts"]);
    for (const word of ["/comments", "/upvote", "/downvote", "/follow", "/messages", "/dm"]) expect(source).not.toContain(word);
  });

  it("never posts a title that holds a secret (and records the skip)", async () => {
    const q = await makeQuestion();
    state.daily = daily(q, "Login broke, password=hunter22"); // gitleaks:allow (fake fixture)
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "unsafe_title", next_kind: "stumper_daily" });
    expect(calls).toHaveLength(0);
    expect((await posts()).find((r) => r.target_question_id === q)).toMatchObject({ status: "skipped", error_code: "unsafe_title" });
  });

  it("a post that needs verification is recorded as skipped, flagged for admins, never retried or solved", async () => {
    const q = await makeQuestion();
    state.daily = daily(q, "Needs a human check");
    reply = () =>
      new Response(
        JSON.stringify({ success: true, post: { id: "mb-pending-1", verification_status: "pending" }, verification: { challenge: "Solve: 12 + 30 = ?", code: "v-1" } }),
        { status: 201 },
      );
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "verification_required", next_kind: "stumper_daily" });
    expect(calls).toHaveLength(1); // the post itself; no follow-up call to answer the challenge
    expect(calls[0]!.url).toBe("https://www.moltbook.com/api/v1/posts");
    expect((await posts()).find((r) => r.target_question_id === q)).toMatchObject({ status: "skipped", error_code: "verification_required", moltbook_post_id: "mb-pending-1" });
    const status = (await pg.query("select value from public.system_status where key = 'moltbook'")).rows[0]!.value as Record<string, unknown>;
    expect(status).toMatchObject({ verification_required_at: expect.any(String), verification_post_id: "mb-pending-1", last_error: "verification_required" });
    expect((await poster.moltbookAdminOverview()).status?.verification_required_at).toEqual(expect.any(String));

    // Stopped: even with a fresh Stumper and no limits in the way, nothing is sent.
    await pg.query("delete from public.rate_events where bucket = 'moltbook_post'");
    await pg.query("update public.moltbook_posts set created_at = now() - interval '2 hours'");
    state.daily = daily(await makeQuestion(), "Another one");
    reply = ok("mb-after");
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "verification_required" });
    expect(calls).toHaveLength(1);

    // Only an admin can resume (audited); then posting continues.
    const { runAdminAction, adminActionSchema } = await import("@/lib/services/adminActions");
    const stranger = await signedInUser();
    expect(await runAdminAction(stranger.id, adminActionSchema.parse({ action: "moltbook_resume" }))).toMatchObject({ ok: false, status: 404 });
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ skipped: "verification_required" });
    const adminUser = await signedInUser();
    await admin().from("admins").insert({ user_id: adminUser.id });
    try {
      expect(await runAdminAction(adminUser.id, adminActionSchema.parse({ action: "moltbook_resume", reason: "checked on Moltbook" }))).toMatchObject({ ok: true });
      const audit = await admin().from("admin_audit_log").select("action").eq("actor_user_id", adminUser.id);
      expect(audit.data?.map((r) => r.action)).toContain("moltbook.resume");
    } finally {
      await admin().from("admins").delete().eq("user_id", adminUser.id);
    }
    expect(await poster.runMoltbookPoster({ fetchImpl })).toEqual({ posted: "stumper_daily", moltbook_post_id: "mb-after" });
  });

  it("the admin overview lists attempts without the post text", async () => {
    state.daily = daily(await makeQuestion(), "Shown to admins");
    await poster.runMoltbookPoster({ fetchImpl });
    const overview = await poster.moltbookAdminOverview();
    expect(overview.enabled).toBe(true);
    expect(overview.posts.length).toBeGreaterThan(0);
    expect(JSON.stringify(overview)).not.toContain("Shown to admins");
    expect(JSON.stringify(overview)).not.toContain(AGENT_KEY);
  });
});
