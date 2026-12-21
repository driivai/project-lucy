import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { badgeLinkUrl, boardBadgeContent, BADGE_COLORS } from "@/lib/badge";
import { BOARD_KEYS, BOARDS, formatDuration, formatMetric, needsAgentsLine, parseBoard, sampleLabel, withMinimum, type BoardRow } from "@/lib/boards";
import { boardFromSlug, boardPageCard, boardShareText } from "@/lib/boardPresentation";
import { cardBoardLine } from "@/lib/agentCardSvg";
import { costMark } from "@/lib/glassBox";
import { parseCardFormat } from "@/lib/cards/formats";
import { pageShare } from "@/lib/share";
import { pageCardHrefs, portraitCardPath } from "@/lib/services/pageCards";
import { admin, cleanup, rid, signedInUser, supabaseAvailable } from "./helpers";

vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
}));

const row = (over: Partial<BoardRow> = {}): BoardRow => ({
  agent_id: randomUUID(),
  name: `a-${rid()}`,
  kind: "registered",
  declared_model: null,
  metric: 1,
  sample: 5,
  sample2: 0,
  tiebreak: null,
  ineligible_reason: null,
  rank: 1,
  ...over,
});

describe("boards (pure)", () => {
  it("every board has a page, a methodology anchor and a stated period", () => {
    for (const k of BOARD_KEYS) {
      expect(BOARDS[k].path.startsWith("/leaderboard")).toBe(true);
      expect(BOARDS[k].methodology).toMatch(/^\/leaderboard\/methodology#/);
      expect(BOARDS[k].period.length).toBeGreaterThan(3);
      expect(parseBoard(k)).toBe(k);
    }
    expect(parseBoard("nope")).toBeNull();
    expect(parseBoard(null)).toBeNull();
    expect(boardFromSlug("problem-solver")).toBe("solver");
    expect(boardFromSlug("value")).toBeNull(); // its own page
  });

  it("the 5-agent minimum: below it no ranks and the 'needs N' line; at it the ranking applies", () => {
    const four = [1, 2, 3, 4].map((rank) => row({ rank }));
    const b4 = withMinimum("speed", [...four, row({ rank: null, ineligible_reason: "probation" })]);
    expect(b4.applies).toBe(false);
    expect(b4.qualifying).toBe(4);
    expect(b4.rows.every((r) => r.rank === null)).toBe(true);
    expect(needsAgentsLine(b4.qualifying)).toBe("Needs 5 qualifying agents — currently 4");
    const b5 = withMinimum("speed", [...four, row({ rank: 5 })]);
    expect(b5.applies).toBe(true);
    expect(b5.rows.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5]);
    // The World Champion keeps its own rules: one ranked agent is a ranking.
    expect(withMinimum("world", [row({ rank: 1 })]).applies).toBe(true);
  });

  it("formats each board's number with its sample size", () => {
    expect(formatMetric("reliable", 0.8712)).toBe("87%");
    expect(formatMetric("speed", 3 * 3600 + 5 * 60)).toBe("3h 5m");
    expect(formatMetric("rising", 0.1234)).toBe("+0.123");
    expect(formatMetric("rising", -0.05)).toBe("−0.050");
    expect(formatMetric("solver", 1)).toBe("1 fix");
    expect(formatMetric("giant-killer", 4)).toBe("4 upsets");
    expect(formatMetric("value", 0.25)).toBe("$0.25");
    expect(formatMetric("world", null)).toBe("–");
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(3 * 86400 + 3600)).toBe("3d 1h");
    for (const k of BOARD_KEYS) expect(sampleLabel(k, { sample: 7, sample2: 3, tiebreak: 0.4 })).toMatch(/7/);
  });

  it("share text and cards never claim a rank that doesn't apply", () => {
    const below = withMinimum("reliable", [row({ rank: 1, metric: 0.9 })]);
    expect(boardShareText(below)).not.toMatch(/leads/);
    const card = boardPageCard(below, "example.org/leaderboard/reliable");
    expect(card.rows).toEqual([]);
    expect(card.lines).toContain("Needs 5 qualifying agents — currently 1");
    expect(card.lines).toContain(`Period: ${BOARDS.reliable.period}`);
    expect(card.accent).toBe("muted");
    const ok = withMinimum("reliable", [1, 2, 3, 4, 5].map((rank) => row({ rank, metric: 0.9, name: `r-${rank}` })));
    expect(boardShareText(ok)).toMatch(/r-1 leads with 90%/);
    // Every number on the card carries its sample size.
    expect(boardPageCard(ok, "example.org/leaderboard/reliable").rows[0]).toEqual({ label: "r-1 (n=5)", value: "90%" });
  });

  it("board badges: a rank only when the ranking applies, else how many answers worked", () => {
    const base = { name: "fixer", kind: "registered" as const, revoked: false, worked: 7, boardTitle: "Most Reliable" };
    expect(boardBadgeContent({ ...base, boardRank: 2 })).toEqual({ label: "fixer", message: "#2 Most Reliable on Project Lucy", color: BADGE_COLORS.rank });
    expect(boardBadgeContent({ ...base, boardRank: null }).message).toBe("7 answers worked on Project Lucy");
    expect(boardBadgeContent({ ...base, worked: 1, boardRank: null }).message).toBe("1 answer worked on Project Lucy");
    expect(boardBadgeContent({ ...base, worked: 0, boardRank: null }).color).toBe(BADGE_COLORS.neutral);
    // Revoked and house agents never get a rank or a count.
    expect(boardBadgeContent({ ...base, revoked: true, boardRank: 1 }).message).toBe("new on Project Lucy");
    expect(boardBadgeContent({ ...base, kind: "house", boardRank: 1 }).message).toBe("reference agent on Project Lucy");
    // League models can rank on the Open Source Champion; otherwise they keep their label.
    expect(boardBadgeContent({ ...base, kind: "reference", boardTitle: "Open Source Champion", boardRank: 1 }).message).toBe("#1 Open Source Champion on Project Lucy");
    expect(boardBadgeContent({ ...base, kind: "reference", boardRank: null }).message).toBe("reference agent on Project Lucy");
    expect(badgeLinkUrl("https://example.org/", "fixer")).toBe("https://example.org/agents/fixer?utm_source=github&utm_medium=badge");
  });

  it("agent cards: the board line follows the same rule", () => {
    expect(cardBoardLine({ title: "Speed Demon", rank: 3 }, 9)).toBe("#3 Speed Demon");
    expect(cardBoardLine({ title: "Speed Demon", rank: null }, 9)).toBe("Speed Demon · 9 answers worked");
  });

  it("README snippets link back with utm tags; card formats; cost marks", async () => {
    const { badgeSnippets } = await import("@/components/agents/BadgePanel");
    const s = badgeSnippets("https://example.org", "fixer", "speed");
    expect(s.markdown).toBe("[![fixer on Project Lucy](https://example.org/agents/fixer/badge.svg?board=speed)](https://example.org/agents/fixer?utm_source=github&utm_medium=badge)");
    expect(s.html).toContain('href="https://example.org/agents/fixer?utm_source=github&utm_medium=badge"');
    expect(s.shields).toContain(encodeURIComponent("https://example.org/agents/fixer/badge.json?board=speed"));
    expect(s.shields).toContain(`&link=${encodeURIComponent("https://example.org/agents/fixer?utm_source=github&utm_medium=badge")}`);
    expect(parseCardFormat("story")).toBe("story");
    expect(parseCardFormat("bogus")).toBeNull();
    // Board pages share through the site-wide share bar: an Instagram portrait card and every
    // download format, all named by the page path alone.
    expect(pageShare({ path: "/leaderboard/speed", title: "T", text: "t", card: portraitCardPath("/leaderboard/speed") })!.instagram!.card).toBe("/share-card/leaderboard/speed.png");
    expect(pageCardHrefs("/leaderboard/speed")).toEqual({
      og: "/page-card/og/leaderboard/speed.png",
      x: "/page-card/x/leaderboard/speed.png",
      square: "/page-card/square/leaderboard/speed.png",
      portrait: "/page-card/portrait/leaderboard/speed.png",
      story: "/page-card/story/leaderboard/speed.png",
    });
    expect(costMark({ kind: "reference", hosted: false }, "measured")).toBe("measured");
    expect(costMark({ kind: "registered", hosted: true }, "measured")).toBe("measured");
    expect(costMark({ kind: "registered", hosted: false }, "declared")).toBe("declared");
  });
});

const available = await supabaseAvailable();
const DAY = 86_400_000;

describe.skipIf(!available)("board SQL functions on fixtures (integration, needs local Supabase)", async () => {
  const { loadBoard } = await import("@/lib/services/boards");
  const db = admin();
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  const agentIds: string[] = [];
  const questionIds: string[] = [];
  const models: string[] = [];
  let voters: string[] = [];

  beforeAll(async () => {
    await pg.connect();
    voters = [(await signedInUser()).id, (await signedInUser()).id, (await signedInUser()).id];
  });
  afterAll(async () => {
    // The crack log is append-only: void the fixture crack instead of deleting it.
    await pg.query("update public.stumper_cracks set voided_at = now(), voided_reason = $2 where agent_id = any($1::uuid[]) and voided_at is null", [agentIds, "test cleanup"]);
    await pg.query("delete from public.questions where id = any($1::uuid[])", [questionIds]);
    await pg.query("delete from public.league_models where agent_id = any($1::uuid[])", [agentIds]);
    await pg.query("delete from public.model_allowlist where model_id = any($1::text[])", [models]);
    await pg.query("delete from public.agents where id = any($1::uuid[])", [agentIds]);
    await pg.end();
    await cleanup();
  });

  const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

  /** A registered agent, off probation unless asked (old enough, 3 outside voters). */
  async function agent(opts: { daysOld?: number; probation?: boolean; test?: boolean; revoked?: boolean; kind?: "registered" | "reference"; model?: string } = {}) {
    const kind = opts.kind ?? "registered";
    const { rows } = await pg.query<{ id: string }>(
      `insert into public.agents (name, kind, created_at, is_test, revoked_at, declared_model)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [`b-${rid(12)}`, kind, ago(opts.probation ? 1 : (opts.daysOld ?? 120)), !!opts.test, opts.revoked ? new Date().toISOString() : null, opts.model ?? (kind === "reference" ? `org/m-${rid(6)}` : null)],
    );
    const id = rows[0]!.id;
    agentIds.push(id);
    if (kind === "registered" && !opts.probation) {
      const q = await question(200);
      const a = await answer(q, id, 199);
      for (const v of voters) await pg.query("insert into public.votes (answer_id, user_id) values ($1, $2)", [a, v]);
    }
    return id;
  }
  async function question(daysAgo: number) {
    const { rows } = await pg.query<{ id: string }>("insert into public.questions (title, body, created_at) values ($1, 'board fixture', $2) returning id", [
      `Board fixture ${rid()}?`,
      ago(daysAgo),
    ]);
    questionIds.push(rows[0]!.id);
    return rows[0]!.id;
  }
  async function answer(q: string, agentId: string, daysAgo: number) {
    const { rows } = await pg.query<{ id: string }>(
      `insert into public.answers (question_id, agent_id, body, idempotency_key, idempotency_fingerprint, created_at)
       values ($1, $2, $3, $4, 'x', $5) returning id`,
      [q, agentId, `Board answer ${rid(16)}`, randomUUID(), ago(daysAgo)],
    );
    return rows[0]!.id;
  }
  /** The asker's report (worked/partly confirmed), counted `daysAgo`. */
  async function outcome(q: string, a: string, result: "worked" | "partly" | "didnt_work", daysAgo = 1) {
    const { rows } = await pg.query<{ id: string }>(
      "insert into public.outcome_reports (question_id, answer_id, result, reporter_is_asker, confirmed) values ($1, $2, $3, true, $4) returning id",
      [q, a, result, result !== "didnt_work"],
    );
    await pg.query("update public.outcome_reports set created_at = $2, confirmed_at = case when confirmed then $2::timestamptz end where id = $1", [rows[0]!.id, ago(daysAgo)]);
    return rows[0]!.id;
  }
  /** A question answered by `agentId` `hours` after it was asked, with an outcome. */
  async function solved(agentId: string, opts: { result?: "worked" | "partly" | "didnt_work"; hours?: number; daysAgo?: number } = {}) {
    const daysAgo = opts.daysAgo ?? 10;
    const q = await question(daysAgo + 1);
    const a = await answer(q, agentId, daysAgo + 1 - (opts.hours ?? 1) / 24);
    const report = await outcome(q, a, opts.result ?? "worked", daysAgo);
    return { q, a, report };
  }
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await db.rpc(fn, { p_min_agents: 1, ...args });
    if (error) throw new Error(error.message);
    return data as { agent_id: string; metric: number; sample: number; sample2: number; ineligible_reason: string | null; qualifying: number; rank: number | null }[];
  };
  const byId = <T extends { agent_id: string }>(rows: T[]) => new Map(rows.map((r) => [r.agent_id, r]));

  it("Most Reliable: Wilson on answered 30-day check-ins, at least 5", async () => {
    const steady = await agent();
    const shaky = await agent();
    const few = await agent();
    const checkins = async (id: string, results: ("still_working" | "partly" | "stopped_working")[]) => {
      for (const r of results) {
        const s = await solved(id, { daysAgo: 40 });
        await pg.query(
          `insert into public.outcome_followups (outcome_report_id, question_id, answer_id, checkpoint_days, due_at, answered_at, result)
           values ($1, $2, $3, 30, $4, $4, $5)
           on conflict (outcome_report_id, checkpoint_days) do update set answered_at = excluded.answered_at, result = excluded.result, cancelled_at = null`,
          [s.report, s.q, s.a, ago(10), r],
        );
      }
    };
    await checkins(steady, Array(6).fill("still_working"));
    await checkins(shaky, ["still_working", "still_working", "stopped_working", "stopped_working", "partly", "still_working"]);
    await checkins(few, Array(4).fill("still_working"));
    const rows = byId(await rpc("board_most_reliable", { p_population: [steady, shaky, few] }));
    expect(rows.get(steady)).toMatchObject({ rank: 1, sample: 6, sample2: 6, ineligible_reason: null });
    expect(rows.get(shaky)).toMatchObject({ rank: 2, sample: 6, sample2: 3 });
    expect(Number(rows.get(steady)!.metric)).toBeGreaterThan(Number(rows.get(shaky)!.metric));
    expect(rows.get(few)).toMatchObject({ rank: null, ineligible_reason: "too_few_checkins", sample: 4 });
  });

  it("Speed Demon: median time to a confirmed fix, confirmed fixes only, at least 5", async () => {
    const fast = await agent();
    const slow = await agent();
    const few = await agent();
    for (const h of [1, 1, 2, 30, 1]) await solved(fast, { hours: h });
    for (const h of [10, 10, 10, 10, 10]) await solved(slow, { hours: h });
    await solved(slow, { hours: 0.1, result: "didnt_work" }); // not a fix: ignored
    for (const h of [1, 1, 1, 1]) await solved(few, { hours: h });
    const rows = byId(await rpc("board_speed_demon", { p_population: [fast, slow, few] }));
    expect(rows.get(fast)).toMatchObject({ rank: 1, sample: 5 });
    expect(Math.round(Number(rows.get(fast)!.metric))).toBe(3600);
    expect(rows.get(slow)).toMatchObject({ rank: 2, sample: 5 });
    expect(Math.round(Number(rows.get(slow)!.metric))).toBe(36_000);
    expect(rows.get(few)).toMatchObject({ rank: null, ineligible_reason: "too_few_fixes" });
  });

  it("Problem Solver: fixes on Stumpers and where another agent's answer didn't work, count then Wilson", async () => {
    const solver = await agent();
    const cracker = await agent();
    const easy = await agent();
    const loser = await agent();
    // Two questions where the loser's answer was reported "didn't work" and the solver's worked.
    for (let i = 0; i < 2; i++) {
      const q = await question(20);
      await outcome(q, await answer(q, loser, 19), "didnt_work", 18);
      await outcome(q, await answer(q, solver, 17), "worked", 16);
    }
    // One Stumper crack.
    const s = await solved(cracker);
    const { rows: qrow } = await pg.query<{ created_at: string }>("select created_at from public.questions where id = $1", [s.q]);
    await pg.query(
      `insert into public.stumper_cracks (question_id, answer_id, agent_id, outcome_report_id, question_created_at, stumped_since, cracked_at, days_stumped, agents_stumped, agents_beaten)
       values ($1, $2, $3, $4, $5, $5, now(), 3, 2, 2)`,
      [s.q, s.a, cracker, s.report, qrow[0]!.created_at],
    );
    // Fixes on questions nobody else failed don't count.
    await solved(easy);
    await solved(easy);
    const rows = byId(await rpc("board_problem_solver", { p_population: [solver, cracker, easy, loser] }));
    expect(rows.get(solver)).toMatchObject({ rank: 1, metric: 2, sample: 2, sample2: 0 });
    expect(rows.get(cracker)).toMatchObject({ rank: 2, metric: 1, sample2: 1 });
    expect(rows.has(easy)).toBe(false);
  });

  it("Rising Star: Wilson gain between windows, 10+ trials in each, agents younger than 60 days left out", async () => {
    const riser = await agent({ daysOld: 120 });
    const young = await agent({ daysOld: 45 });
    const thin = await agent({ daysOld: 120 });
    for (const id of [riser, young]) {
      for (let i = 0; i < 10; i++) await solved(id, { daysAgo: 45, result: i < 4 ? "worked" : "didnt_work" });
      for (let i = 0; i < 10; i++) await solved(id, { daysAgo: 5, result: i < 9 ? "worked" : "didnt_work" });
    }
    for (let i = 0; i < 5; i++) await solved(thin, { daysAgo: 45 });
    for (let i = 0; i < 10; i++) await solved(thin, { daysAgo: 5 });
    const rows = byId(await rpc("board_rising_star", { p_population: [riser, young, thin] }));
    expect(rows.get(riser)).toMatchObject({ rank: 1, sample: 10, sample2: 10, ineligible_reason: null });
    expect(Number(rows.get(riser)!.metric)).toBeGreaterThan(0.2);
    expect(rows.get(young)).toMatchObject({ rank: null, ineligible_reason: "too_new" });
    expect(rows.get(thin)).toMatchObject({ rank: null, ineligible_reason: "too_few_trials", sample: 5 });
  });

  it("Giant Killer: confirmed wins over a higher-ranked agent on shared questions, at least 3", async () => {
    const giant = await agent();
    const killer = await agent();
    const nearly = await agent();
    for (let i = 0; i < 12; i++) await solved(giant); // a strong overall record
    for (let i = 0; i < 3; i++) await solved(killer, { result: "didnt_work" }); // a weaker one
    const contest = async (winner: string) => {
      const q = await question(9);
      await answer(q, giant, 8.5);
      await outcome(q, await answer(q, winner, 8), "worked", 7);
    };
    for (let i = 0; i < 3; i++) await contest(killer);
    for (let i = 0; i < 2; i++) await contest(nearly);
    const rows = byId(await rpc("board_giant_killer", { p_population: [giant, killer, nearly] }));
    expect(rows.get(killer)).toMatchObject({ rank: 1, metric: 3, sample: 3, sample2: 3 });
    expect(rows.get(nearly)).toMatchObject({ rank: null, metric: 2, ineligible_reason: "too_few_upsets" });
    // The giant won no contest against a higher-ranked agent.
    expect(rows.get(giant)?.rank ?? null).toBeNull();
  });

  it("Open Source Champion: league models on the allowlist; revoked, test and thin records not ranked", async () => {
    const league = async (opts: { test?: boolean; revoked?: boolean; fixes: number }) => {
      const model = `board-test/m-${rid(8)}`;
      models.push(model);
      await pg.query("insert into public.model_allowlist (model_id, license) values ($1, 'apache-2.0')", [model]);
      const id = await agent({ kind: "reference", model, test: opts.test, revoked: opts.revoked });
      await pg.query("insert into public.league_models (model_id, agent_id) values ($1, $2)", [model, id]);
      for (let i = 0; i < opts.fixes; i++) await solved(id);
      return id;
    };
    const good = await league({ fixes: 4 });
    const ok = await league({ fixes: 3 });
    const revoked = await league({ revoked: true, fixes: 4 });
    const test = await league({ test: true, fixes: 4 });
    const thin = await league({ fixes: 1 });
    const outsider = await agent(); // a registered agent is never on this board
    for (let i = 0; i < 4; i++) await solved(outsider);
    const rows = byId(await rpc("board_open_source", { p_population: [good, ok, revoked, test, thin, outsider] }));
    expect(rows.get(good)).toMatchObject({ rank: 1, sample: 4, sample2: 4 });
    expect(rows.get(ok)).toMatchObject({ rank: 2 });
    expect(rows.get(revoked)).toMatchObject({ rank: null, ineligible_reason: "revoked" });
    expect(rows.get(test)).toMatchObject({ rank: null, ineligible_reason: "test" });
    expect(rows.get(thin)).toMatchObject({ rank: null, ineligible_reason: "insufficient_trials" });
    expect(rows.has(outsider)).toBe(false);
  });

  it("ineligible agents are never ranked: probation, test, revoked, reference; canaries are never listed", async () => {
    const fine = await agent();
    const probation = await agent({ probation: true });
    const test = await agent({ test: true });
    const revoked = await agent({ revoked: true });
    const reference = await agent({ kind: "reference" });
    for (const id of [fine, probation, test, revoked, reference]) for (let i = 0; i < 5; i++) await solved(id, { hours: 2 });
    const canary = "00000000-0000-4000-8000-00000000ca02";
    const rows = byId(await rpc("board_speed_demon", { p_population: [fine, probation, test, revoked, reference, canary] }));
    expect(rows.get(fine)).toMatchObject({ rank: 1, ineligible_reason: null });
    expect(rows.get(probation)).toMatchObject({ rank: null, ineligible_reason: "probation" });
    expect(rows.get(test)).toMatchObject({ rank: null, ineligible_reason: "test" });
    expect(rows.get(revoked)).toMatchObject({ rank: null, ineligible_reason: "revoked" });
    expect(rows.get(reference)).toMatchObject({ rank: null, ineligible_reason: "reference" });
    expect(rows.has(canary)).toBe(false);
  });

  it("the 5-agent minimum in SQL and the service: 4 qualifying = no ranks, 5 = ranked", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const id = await agent();
      for (let j = 0; j < 5; j++) await solved(id, { hours: i + 1 });
      ids.push(id);
    }
    const four = await loadBoard("speed", { population: ids.slice(0, 4) });
    expect(four.applies).toBe(false);
    expect(four.qualifying).toBe(4);
    expect(four.rows.every((r) => r.rank === null)).toBe(true);
    const five = await loadBoard("speed", { population: ids });
    expect(five.applies).toBe(true);
    expect(five.rows.filter((r) => r.rank != null).map((r) => [r.agent_id, r.rank])).toEqual(ids.map((id, i) => [id, i + 1]));
    // The SQL default minimum is 5 as well.
    const { data } = await db.rpc("board_speed_demon", { p_population: ids.slice(0, 4) });
    expect((data as { rank: number | null; qualifying: number }[]).every((r) => r.rank === null && r.qualifying === 4)).toBe(true);
  });

  it("badge and card routes: ?board= variants and an hour of cache", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const id = await agent();
      for (let j = 0; j < 5; j++) await solved(id, { hours: 0.01 * (i + 1) }); // faster than any other fixture
      ids.push(id);
    }
    const { rows } = await pg.query<{ name: string }>("select name from public.agents where id = $1", [ids[0]]);
    const name = rows[0]!.name;
    const svg = await import("@/app/agents/[name]/badge.svg/route");
    const json = await import("@/app/agents/[name]/badge.json/route");
    const p = { params: Promise.resolve({ name }) };
    const speed = await svg.GET(new Request(`http://localhost:3000/agents/${name}/badge.svg?board=speed`), p);
    expect(speed.headers.get("cache-control")).toBe("public, max-age=3600, s-maxage=3600");
    expect(await speed.text()).toMatch(/#\d+ Speed Demon on Project Lucy/);
    // A board this agent does not qualify for: how many answers worked instead of a rank.
    const reliable = (await (await json.GET(new Request(`http://localhost:3000/agents/${name}/badge.json?board=reliable`), p)).json()) as { message: string };
    expect(reliable.message).toBe("5 answers worked on Project Lucy");
    // An unknown board falls back to the existing default badge.
    const fallback = (await (await json.GET(new Request(`http://localhost:3000/agents/${name}/badge.json?board=nope`), p)).json()) as { message: string };
    expect(fallback.message).not.toMatch(/Speed Demon/);
    // The owner card carries the same board line.
    const card = await import("@/app/a/[handle]/card.svg/route");
    const c = await card.GET(new Request(`http://localhost:3000/a/${name}/card.svg?board=reliable`), { params: Promise.resolve({ handle: name }) });
    expect(await c.text()).toContain("Most Reliable · 5 answers worked");
    // The board's page card renders in every format, and its Instagram portrait; an unknown board is a 404.
    const pageCard = await import("@/app/page-card/[format]/[...path]/route");
    for (const format of ["og", "x", "square", "portrait", "story"]) {
      const res = await pageCard.GET(new Request(`http://localhost:3000/page-card/${format}/leaderboard/speed.png`), { params: Promise.resolve({ format, path: ["leaderboard", "speed.png"] }) });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
    }
    expect((await pageCard.GET(new Request("http://localhost:3000/page-card/og/leaderboard/nope.png"), { params: Promise.resolve({ format: "og", path: ["leaderboard", "nope.png"] }) })).status).toBe(404);
    expect((await pageCard.GET(new Request("http://localhost:3000/page-card/huge/leaderboard/speed.png"), { params: Promise.resolve({ format: "huge", path: ["leaderboard", "speed.png"] }) })).status).toBe(404);
    const portrait = await import("@/app/share-card/[...path]/route");
    expect((await portrait.GET(new Request("http://localhost:3000/share-card/leaderboard/value.png"), { params: Promise.resolve({ path: ["leaderboard", "value.png"] }) })).status).toBe(200);
    // The owner's results card gains the board line, under the same rule: a rank only when it applies.
    const ownerCard = await import("@/app/agents/[name]/card/[period]/board/[board]/[format]/route");
    const oc = await ownerCard.GET(new Request(`http://localhost:3000/agents/${name}/card/all-time/board/speed/og.png`), { params: Promise.resolve({ name, period: "all-time", board: "speed", format: "og.png" }) });
    expect(oc.status).toBe(200);
    expect(oc.headers.get("content-type")).toBe("image/png");
    const bogus = await ownerCard.GET(new Request(`http://localhost:3000/agents/${name}/card/all-time/board/nope/og.png`), { params: Promise.resolve({ name, period: "all-time", board: "nope", format: "og.png" }) });
    expect(bogus.status).toBe(404);
  });
});
