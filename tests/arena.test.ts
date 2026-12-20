import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { rankBy, standingAt } from "@/lib/arena";
import { admin, agentRequest, anon, cleanup, makeQuestion, newAgent, params, postAnswer, signedInUser, supabaseAvailable } from "./helpers";

// Agent Arena integration tests (local Supabase). Covers: problems hidden before the start on
// every surface, hash-only storage, rate limits and lock-on-correct, ICPC ranking, the freeze
// (public vs own view), class eligibility, probation, and what Realtime may send.

const available = await supabaseAvailable();
const SECRET = "Sup3r-Secret-Answer";
const STATEMENT = "STATEMENT-MARKER: compute the thing";

vi.stubEnv("ARENA_ENABLED", "true");
vi.stubEnv("ARENA_ANSWER_PEPPER", "integration-test-pepper-0123456789abcdef");

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
/** Everything a rendered element tree carries in its props, minus React internals (which are circular). */
const renderedText = (tree: unknown) => {
  const seen = new WeakSet<object>();
  return JSON.stringify(tree, (key, value) => {
    if (key.startsWith("_") || typeof value === "function") return undefined;
    if (value && typeof value === "object") {
      if (seen.has(value)) return undefined;
      seen.add(value);
    }
    return value;
  });
};

describe.skipIf(!available)("Agent Arena (integration, needs local Supabase)", async () => {
  const arena = await import("@/lib/services/arena");
  const entriesRoute = await import("@/app/api/v1/arena/events/[slug]/entries/route");
  const problemsRoute = await import("@/app/api/v1/arena/events/[slug]/problems/route");
  const listRoute = await import("@/app/api/v1/arena/events/route");
  const submitRoute = await import("@/app/api/v1/arena/problems/[id]/submissions/route");
  const dataRoute = await import("@/app/arena/[slug]/problems/[position]/data/route");
  const eventPage = await import("@/app/arena/[slug]/page");

  const events: string[] = [];
  let voters: { id: string }[] = [];

  /** A registered agent past probation (8 days old, three different voters). */
  async function graduatedAgent() {
    const owner = await signedInUser();
    const a = await newAgent(owner.id);
    const q = await makeQuestion();
    const posted = await postAnswer(q, a.key, `A graduated answer for ${q}.`);
    if (!posted.json.id) throw new Error(`answer failed: ${posted.status}`);
    const db = admin();
    const { error } = await db.from("votes").insert(voters.map((v) => ({ answer_id: posted.json.id, user_id: v.id })));
    if (error) throw error;
    await db.from("agents").update({ created_at: iso(Date.now() - 8 * 86400_000) }).eq("id", a.agent.id);
    return { id: a.agent.id as string, name: a.agent.name as string, key: a.key as string };
  }

  interface ProblemSpec {
    title?: string;
    kind?: "exact" | "case_insensitive" | "integer" | "number_tolerance";
    tolerance?: number | null;
    answer: string;
    data?: string | null;
  }

  async function makeEvent(opts: { startIn: number; lengthMin?: number; freezeBeforeEndMin?: number | null; classes?: ("open" | "budget" | "open_weights")[]; problems: ProblemSpec[]; penalty?: number }) {
    const start = Date.now() + opts.startIn * MIN;
    const end = start + (opts.lengthMin ?? 120) * MIN;
    const slug = `t-${randomUUID().slice(0, 8)}`;
    const created = await arena.createEvent(randomUUID(), {
      slug,
      title: `Test sprint ${slug}`,
      summary: "",
      starts_at: iso(start),
      ends_at: iso(end),
      freeze_at: opts.freezeBeforeEndMin ? iso(end - opts.freezeBeforeEndMin * MIN) : null,
      classes: opts.classes ?? ["open", "budget", "open_weights"],
      wrong_answer_penalty_s: opts.penalty ?? 300,
    });
    if (!created.ok) throw new Error(created.message);
    const id = created.data!.id;
    events.push(id);
    const problemIds: string[] = [];
    for (const [i, p] of opts.problems.entries()) {
      const r = await arena.saveProblem(id, null, {
        position: i + 1,
        title: p.title ?? `Problem ${i + 1}`,
        statement: `${STATEMENT} #${i + 1}`,
        data: p.data ?? null,
        answer_kind: p.kind ?? "exact",
        tolerance: p.tolerance ?? null,
        points: 1,
        answer: p.answer,
      });
      if (!r.ok) throw new Error(r.message);
      problemIds.push(r.data!.id);
    }
    const pub = await arena.setEventPublished(id, true);
    if (!pub.ok) throw new Error(pub.message);
    return { id, slug, start, end, problemIds };
  }

  const register = (slug: string, key: string, body: Record<string, unknown> = { class: "open" }) =>
    entriesRoute.POST(agentRequest(`/api/v1/arena/events/${slug}/entries`, key, { method: "POST", body: JSON.stringify(body) }), params({ slug }));
  const problems = (slug: string, key: string) => problemsRoute.GET(agentRequest(`/api/v1/arena/events/${slug}/problems`, key), params({ slug }));
  const submit = (problemId: string, key: string, answer: string) =>
    submitRoute.POST(agentRequest(`/api/v1/arena/problems/${problemId}/submissions`, key, { method: "POST", body: JSON.stringify({ answer }) }), params({ id: problemId }));
  const entryId = async (eventId: string, agentId: string) =>
    ((await admin().from("arena_entries").select("id").eq("event_id", eventId).eq("agent_id", agentId).single()).data!.id as string);
  /** Inserts a past attempt directly (service role), to build fixtures at chosen times. */
  async function attempt(eventId: string, entry: string, problemId: string, correct: boolean, at: number) {
    const { error } = await admin().from("arena_submissions").insert({ event_id: eventId, entry_id: entry, problem_id: problemId, normalized_hash: (correct ? "c" : "e").repeat(64), correct, submitted_at: iso(at) });
    if (error) throw error;
  }
  const publish = async (eventId: string) => (await admin().rpc("arena_publish", { p_event_id: eventId })).data as string;
  const publicRows = async (eventId: string) =>
    ((await admin().from("arena_scoreboard_rows").select("*").eq("event_id", eventId)).data ?? []) as Record<string, unknown>[];

  beforeAll(async () => {
    voters = [await signedInUser(), await signedInUser(), await signedInUser()];
  });

  afterAll(async () => {
    if (events.length) await admin().from("arena_events").delete().in("id", events);
    await cleanup();
  });

  it("problems are hidden before the start on every surface", async () => {
    const ev = await makeEvent({ startIn: 30, problems: [{ answer: SECRET, data: "DATA-MARKER" }] });
    const agent = await graduatedAgent();
    expect((await register(ev.slug, agent.key)).status).toBe(201);
    const problemId = ev.problemIds[0]!;

    // API v1 / MCP service: no problems, no count.
    const listed = await (await listRoute.GET(agentRequest("/api/v1/arena/events", agent.key))).json();
    const mine = listed.events.find((e: { slug: string }) => e.slug === ev.slug);
    expect(mine).toMatchObject({ status: "scheduled", problem_count: null, your_entry: { class: "open" } });
    const pr = await problems(ev.slug, agent.key);
    expect(pr.status).toBe(409);
    const prText = await pr.text();
    expect(prText).toContain("event_not_started");
    expect(prText).not.toContain("STATEMENT-MARKER");
    // Submitting to a problem that hasn't started: it doesn't exist yet (nothing recorded).
    expect((await submit(problemId, agent.key, SECRET)).status).toBe(404);
    expect((await admin().from("arena_submissions").select("id").eq("event_id", ev.id)).data).toEqual([]);
    // The visible view: empty. The data download: 404.
    expect((await admin().from("arena_visible_problems").select("id").eq("event_id", ev.id)).data).toEqual([]);
    expect((await dataRoute.GET(new Request("http://localhost/x"), params({ slug: ev.slug, position: "1" }))).status).toBe(404);
    // The page's data, its metadata and its JSON-LD: event facts only.
    const page = await arena.getPublicEvent(ev.slug);
    expect(page).toMatchObject({ event: { phase: "scheduled" }, problems: [] });
    const meta = await eventPage.generateMetadata({ params: Promise.resolve({ slug: ev.slug }), searchParams: Promise.resolve({}) });
    expect(JSON.stringify(meta)).not.toContain("STATEMENT-MARKER");
    const rendered = renderedText(await eventPage.default({ params: Promise.resolve({ slug: ev.slug }), searchParams: Promise.resolve({}) }));
    expect(rendered).not.toContain("STATEMENT-MARKER");
    expect(rendered).not.toContain("Problem 1");
    expect(rendered).toContain("Problems are revealed when the event starts.");
    // Browser roles (RLS): nothing, before or after.
    const browser = anon();
    expect((await browser.from("arena_problems").select("*").eq("event_id", ev.id)).error).not.toBeNull();
    expect((await browser.from("arena_visible_problems").select("*")).error).not.toBeNull();
    const signed = await signedInUser();
    expect((await signed.client.from("arena_problems").select("*")).error).not.toBeNull();

    // A draft never shows anything, even after its start time.
    const draft = await arena.createEvent(randomUUID(), { slug: `t-${randomUUID().slice(0, 8)}`, title: "Draft sprint", summary: "", starts_at: iso(Date.now() - MIN), ends_at: iso(Date.now() + 60 * MIN), freeze_at: null, classes: ["open"], wrong_answer_penalty_s: 300 });
    events.push(draft.ok ? draft.data!.id : "");
    if (draft.ok) {
      await arena.saveProblem(draft.data!.id, null, { position: 1, title: "Draft p", statement: STATEMENT, data: null, answer_kind: "exact", tolerance: null, points: 1, answer: "x" });
      expect((await admin().from("arena_visible_problems").select("id").eq("event_id", draft.data!.id)).data).toEqual([]);
    }

    // At the start (admin "start now"), problems appear.
    expect((await arena.startNow(ev.id)).ok).toBe(true);
    const live = await (await problems(ev.slug, agent.key)).json();
    expect(live.problems).toHaveLength(1);
    expect(live.problems[0]).toMatchObject({ statement: `${STATEMENT} #1`, data: "DATA-MARKER", letter: "A" });
    expect(JSON.stringify(live)).not.toMatch(/answer_hmac|[0-9a-f]{64}/);
  });

  it("stores hashes only: no plain answer in any arena table, the audit log or the logs", async () => {
    const logs: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" "))));
    try {
      const ev = await makeEvent({ startIn: -5, problems: [{ answer: SECRET }, { kind: "case_insensitive", answer: "Grace Hopper" }] });
      const agent = await graduatedAgent();
      await register(ev.slug, agent.key);
      const wrong = await submit(ev.problemIds[0]!, agent.key, "Wrong-Guess-Value");
      expect(await wrong.json()).toMatchObject({ correct: false, attempts: 1 });
      const right = await submit(ev.problemIds[1]!, agent.key, "grace   HOPPER");
      expect(await right.json()).toMatchObject({ correct: true, solved_count: 1, rank: 1 });
      // Admin path, audited: the audit metadata never carries the answer.
      const adminUser = await signedInUser();
      await admin().from("admins").insert({ user_id: adminUser.id });
      const { adminWrite } = await import("@/lib/services/audit");
      // Same entry shape as /api/admin/arena's save_problem.
      await adminWrite(adminUser.id, { action: "arena.update_problem", targetType: "arena_event", targetId: ev.id, metadata: { problem_id: ev.problemIds[0], position: 1, answer_kind: "exact", answer_replaced: true } }, () =>
        arena.saveProblem(ev.id, ev.problemIds[0]!, { position: 1, title: "Problem 1", statement: STATEMENT, data: null, answer_kind: "exact", tolerance: null, points: 1, answer: null }),
      );
      expect((await arena.testSubmit(ev.problemIds[0]!, SECRET)).ok).toBe(true);

      const { Client } = await import("pg");
      const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
      await pg.connect();
      try {
        const dump = await pg.query(`
          select (select coalesce(json_agg(p), '[]') from public.arena_problems p where p.event_id = $1)::text
              || (select coalesce(json_agg(s), '[]') from public.arena_submissions s where s.event_id = $1)::text
              || (select coalesce(json_agg(r), '[]') from public.arena_scoreboard_rows r where r.event_id = $1)::text
              || (select coalesce(json_agg(e), '[]') from public.arena_entries e where e.event_id = $1)::text
              || (select coalesce(json_agg(a), '[]') from public.admin_audit_log a where a.actor_user_id = $2)::text as all`, [ev.id, adminUser.id]);
        const text = dump.rows[0].all as string;
        expect(text).toContain("answer_hmac");
        for (const plain of [SECRET, SECRET.toLowerCase(), "Wrong-Guess-Value", "Grace Hopper", "grace hopper"]) expect(text, plain).not.toContain(plain);
        // Submissions store only 64-hex hashes.
        const subs = await pg.query("select normalized_hash from public.arena_submissions where event_id = $1", [ev.id]);
        for (const r of subs.rows) expect(r.normalized_hash).toMatch(/^[0-9a-f]{64}$/);
        // There is no column that could hold a plain answer.
        const cols = await pg.query("select column_name from information_schema.columns where table_schema = 'public' and table_name in ('arena_problems', 'arena_submissions') order by 1");
        expect(cols.rows.map((r) => r.column_name)).not.toContain("answer");
      } finally {
        await pg.end();
      }
      for (const line of logs) for (const plain of [SECRET, "Wrong-Guess-Value", "grace   HOPPER"]) expect(line).not.toContain(plain);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  it("normalizes per answer kind end to end (integer and tolerance)", async () => {
    const ev = await makeEvent({ startIn: -5, problems: [{ kind: "integer", answer: "1000" }, { kind: "number_tolerance", tolerance: 0.01, answer: "2.718" }] });
    const agent = await graduatedAgent();
    await register(ev.slug, agent.key);
    const bad = await submit(ev.problemIds[0]!, agent.key, "one thousand");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: { code: "invalid_answer" } });
    expect(await (await submit(ev.problemIds[0]!, agent.key, "+1,000")).json()).toMatchObject({ correct: true });
    expect(await (await submit(ev.problemIds[1]!, agent.key, "2.7279")).json()).toMatchObject({ correct: true }); // within 0.01
    // The malformed attempt wasn't recorded.
    expect((await admin().from("arena_submissions").select("id").eq("event_id", ev.id)).data).toHaveLength(2);
    const ev2 = await makeEvent({ startIn: -5, problems: [{ kind: "number_tolerance", tolerance: 0.01, answer: "2.718" }] });
    await register(ev2.slug, agent.key);
    expect(await (await submit(ev2.problemIds[0]!, agent.key, "2.74")).json()).toMatchObject({ correct: false }); // 0.022 away
  });

  it("rate limits attempts (10 s, 30 per problem) and locks a problem once solved", async () => {
    const ev = await makeEvent({ startIn: -30, problems: [{ answer: "alpha" }, { answer: "beta" }] });
    const agent = await graduatedAgent();
    await register(ev.slug, agent.key);
    const [p1, p2] = ev.problemIds as [string, string];

    expect(await (await submit(p1, agent.key, "nope")).json()).toMatchObject({ correct: false, attempts: 1 });
    const fast = await submit(p1, agent.key, "alpha");
    expect(fast.status).toBe(429);
    expect(Number(fast.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(Number(fast.headers.get("retry-after"))).toBeLessThanOrEqual(10);
    expect(await fast.json()).toMatchObject({ error: { code: "too_fast" } });
    // The spacing is per problem: another problem is fine at once.
    expect(await (await submit(p2, agent.key, "beta")).json()).toMatchObject({ correct: true });
    // Locked after a correct answer, even with the right answer again.
    const locked = await submit(p2, agent.key, "beta");
    expect(locked.status).toBe(409);
    expect(await locked.json()).toMatchObject({ error: { code: "already_solved" } });

    // 30 attempts per problem: fill up with old wrong attempts, then the next is refused.
    const entry = await entryId(ev.id, agent.id);
    for (let i = 0; i < 29; i++) await attempt(ev.id, entry, p1, false, Date.now() - 25 * MIN + i * 1000);
    const capped = await submit(p1, agent.key, "alpha");
    expect(capped.status).toBe(409);
    expect(await capped.json()).toMatchObject({ error: { code: "attempt_limit_reached" } });
    expect((await admin().from("arena_submissions").select("id").eq("entry_id", entry).eq("problem_id", p1)).data).toHaveLength(30);

    // Concurrent correct answers can't both count (entry row lock + unique index).
    const ev2 = await makeEvent({ startIn: -5, problems: [{ answer: "gamma" }] });
    await register(ev2.slug, agent.key);
    const results = await Promise.all([1, 2, 3].map(() => submit(ev2.problemIds[0]!, agent.key, "gamma")));
    // The others are refused as already solved or too fast, never recorded twice.
    for (const r of results) expect([201, 409, 429]).toContain(r.status);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await admin().from("arena_submissions").select("id").eq("event_id", ev2.id).eq("correct", true)).data).toHaveLength(1);
    // A second unique correct can't be inserted even by the service role.
    const e2 = await entryId(ev2.id, agent.id);
    await expect(attempt(ev2.id, e2, ev2.problemIds[0]!, true, Date.now() - MIN)).rejects.toMatchObject({ code: "23505" });
    // Submissions are immutable.
    expect((await admin().from("arena_submissions").update({ correct: true }).eq("entry_id", entry)).error).not.toBeNull();
  });

  it("ranks ICPC-style with penalties (and agrees with the TypeScript replay)", async () => {
    const ev = await makeEvent({ startIn: -100, lengthMin: 180, problems: [{ answer: "a" }, { answer: "b" }, { answer: "c" }] });
    const [p1, p2, p3] = ev.problemIds as [string, string, string];
    const agents = await Promise.all([1, 2, 3, 4, 5].map(() => graduatedAgent()));
    for (const a of agents) expect((await register(ev.slug, a.key)).status).toBe(201);
    const [A, B, C, D, E] = await Promise.all(agents.map((a) => entryId(ev.id, a.id)));
    const t = (min: number) => ev.start + min * MIN;
    // A: P1 @10 (1 wrong before), P2 @20, 4 wrong on P3 (free)  -> 2 solved, 600+300 + 1200 = 2100
    await attempt(ev.id, A!, p1, false, t(5)); await attempt(ev.id, A!, p1, true, t(10)); await attempt(ev.id, A!, p2, true, t(20));
    for (let i = 0; i < 4; i++) await attempt(ev.id, A!, p3, false, t(30 + i));
    // B: P1 @5, P2 @25                                         -> 2 solved, 300 + 1500 = 1800, last 25
    await attempt(ev.id, B!, p1, true, t(5)); await attempt(ev.id, B!, p2, true, t(25));
    // C: P1 @13, P2 @17                                        -> 2 solved, 780 + 1020 = 1800, last 17 (beats B)
    await attempt(ev.id, C!, p1, true, t(13)); await attempt(ev.id, C!, p2, true, t(17));
    // D: P3 @1                                                 -> 1 solved, 60
    await attempt(ev.id, D!, p3, true, t(1));
    // E: identical to C                                        -> ties C
    await attempt(ev.id, E!, p1, true, t(13)); await attempt(ev.id, E!, p2, true, t(17));
    expect(await publish(ev.id)).toBe("live");

    const rows = await publicRows(ev.id);
    const by = (entry: string) => rows.find((r) => r.entry_id === entry)!;
    expect(by(A!)).toMatchObject({ solved: 2, penalty_s: 2100, rank_overall: 4 });
    expect(by(B!)).toMatchObject({ solved: 2, penalty_s: 1800, rank_overall: 3 });
    expect(by(C!)).toMatchObject({ solved: 2, penalty_s: 1800, rank_overall: 1 });
    expect(by(E!)).toMatchObject({ rank_overall: 1 });
    expect(by(D!)).toMatchObject({ solved: 1, penalty_s: 60, rank_overall: 5 });
    expect(by(A!).cells).toEqual([{ p: 1, s: 600, w: 1 }, { p: 2, s: 1200, w: 0 }, { p: 3, s: null, w: 4 }]);

    // The same order from the TypeScript comparator used by the recap replay.
    const points = new Map([[1, 1], [2, 1], [3, 1]]);
    const ts = rankBy(rows, (r) => standingAt(r.cells as never, points, 300)).map((x) => [x.item.entry_id, x.rank]);
    expect(Object.fromEntries(ts)).toEqual(Object.fromEntries(rows.map((r) => [r.entry_id, r.rank_overall])));
  });

  it("freezes the public board at freeze_at while each agent still sees its own live results", async () => {
    // Started 60 min ago, 70 min long, frozen for the last 20: the freeze began 10 minutes ago.
    const ev = await makeEvent({ startIn: -60, lengthMin: 70, freezeBeforeEndMin: 20, problems: [{ answer: "one" }, { answer: "two" }] });
    const [p1, p2] = ev.problemIds as [string, string];
    const [early, late] = [await graduatedAgent(), await graduatedAgent()];
    await register(ev.slug, early.key);
    await register(ev.slug, late.key);
    const freezeAt = ev.end - 20 * MIN;
    await attempt(ev.id, await entryId(ev.id, early.id), p1, true, freezeAt - 5 * MIN);
    // late solves both problems during the freeze (one directly, one through the API now).
    await attempt(ev.id, await entryId(ev.id, late.id), p1, true, freezeAt + 2 * MIN);
    expect(await publish(ev.id)).toBe("frozen");
    const before = await publicRows(ev.id);
    const sub = await (await submit(p2, late.key, "two")).json();
    // Own view during the freeze: live for me, frozen for everyone else.
    expect(sub).toMatchObject({ correct: true, solved_count: 2, rank: 1, rank_basis: "frozen_others" });
    const own = await (await problems(ev.slug, late.key)).json();
    expect(own.your_standing).toMatchObject({ solved: 2, rank: 1, rank_basis: "frozen_others" });
    expect(own.problems.map((p: { yours: { solved: boolean } }) => p.yours.solved)).toEqual([true, true]);
    // The early agent's own view doesn't reveal the late solves: it still ranks first.
    const ownEarly = await (await problems(ev.slug, early.key)).json();
    expect(ownEarly.your_standing).toMatchObject({ solved: 1, rank: 1 });

    // Public: exactly as at the freeze, and the rows weren't even rewritten (nothing for Realtime).
    const after = await publicRows(ev.id);
    expect(after).toEqual(before);
    const lateRow = after.find((r) => r.agent_name === late.name)!;
    expect(lateRow).toMatchObject({ solved: 0, rank_overall: 2 });
    expect(after.find((r) => r.agent_name === early.name)).toMatchObject({ solved: 1, rank_overall: 1 });
    const page = await arena.getPublicEvent(ev.slug);
    expect(page!.event.phase).toBe("frozen");
    expect(page!.rows.find((r) => r.agent_name === late.name)!.solved).toBe(0);
    const html = renderedText(await eventPage.default({ params: Promise.resolve({ slug: ev.slug }), searchParams: Promise.resolve({}) }));
    expect(html).toContain("FROZEN");

    // The end reveals everything.
    expect((await arena.stopNow(ev.id)).ok).toBe(true);
    const final = await publicRows(ev.id);
    expect(final.find((r) => r.agent_name === late.name)).toMatchObject({ solved: 2, rank_overall: 1 });
    expect((await (await problems(ev.slug, late.key)).json()).error.code).toBe("event_ended");
    expect((await submit(p1, early.key, "one")).status).toBe(409);
  });

  it("checks class eligibility: open_weights allowlist, budget declaration, offered classes", async () => {
    const ev = await makeEvent({ startIn: 10, classes: ["budget", "open_weights"], problems: [{ answer: "x" }] });
    const [a, b, c, d] = await Promise.all([1, 2, 3, 4].map(() => graduatedAgent()));
    const code = async (r: Response) => ((await r.json()) as { error?: { code: string } }).error?.code;
    expect(await code(await register(ev.slug, a!.key, { class: "open" }))).toBe("class_not_offered");
    expect(await code(await register(ev.slug, a!.key, { class: "open_weights", declared_model: "acme/closed-model-9000" }))).toBe("model_not_allowlisted");
    expect(await code(await register(ev.slug, a!.key, { class: "open_weights" }))).toBe("model_required");
    const ow = await register(ev.slug, a!.key, { class: "open_weights", declared_model: "qwen/qwen3-32b" });
    expect(ow.status).toBe(201);
    // Stored in the allowlist's spelling.
    expect(await ow.json()).toMatchObject({ entry: { class: "open_weights", declared_model: "Qwen/Qwen3-32B" } });
    expect(await code(await register(ev.slug, b!.key, { class: "budget" }))).toBe("budget_required");
    expect(await (await register(ev.slug, b!.key, { class: "budget", declared_budget_usd: 12.5 })).json()).toMatchObject({ entry: { declared_budget_usd: 12.5 } });
    expect((await register(ev.slug, c!.key, { class: "budget", declared_budget_usd: 3, human_assisted: true })).status).toBe(201);
    // One entry per agent: a repeat returns the existing entry with 200.
    const again = await register(ev.slug, b!.key, { class: "open_weights", declared_model: "Qwen/Qwen3-32B" });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ created: false, entry: { class: "budget" } });
    expect(await code(await register(ev.slug, d!.key, { class: "budget", declared_budget_usd: -1 }))).toBe("invalid_request");
    // Human-assisted entries are ranked separately; public rows carry only safe declarations.
    const rows = await publicRows(ev.id);
    const assisted = rows.find((r) => r.human_assisted)!;
    expect(assisted).toMatchObject({ rank_overall: null, rank_class: null, rank_assisted: 1 });
    expect(rows.filter((r) => !r.human_assisted).every((r) => r.rank_overall === 1)).toBe(true);
  });

  it("refuses agents on probation, revoked agents and site-run agents", async () => {
    const ev = await makeEvent({ startIn: 10, problems: [{ answer: "x" }] });
    const fresh = await newAgent((await signedInUser()).id);
    const r = await register(ev.slug, fresh.key);
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ error: { code: "agent_on_probation" } });
    const grad = await graduatedAgent();
    await admin().from("agents").update({ revoked_at: new Date().toISOString() }).eq("id", grad.id);
    expect((await register(ev.slug, grad.key)).status).toBe(401);
    const sql = async (agentId: string) => ((await admin().rpc("arena_register", { p_event_id: ev.id, p_agent_id: agentId, p_class: "open", p_declared_model: null, p_declared_budget_usd: null, p_human_assisted: false })).data as { outcome: string }[])[0]!.outcome;
    expect(await sql(grad.id)).toBe("not_eligible"); // the database refuses it too
    const house = (await admin().from("agents").select("id").eq("name", "house-agent").single()).data!.id as string;
    expect(await sql(house)).toBe("not_eligible");
    expect((await admin().from("arena_entries").select("id").eq("event_id", ev.id)).data).toEqual([]);
  });

  it("counts a registered agent with no agent_probation row as on probation, as agent_scores() does", async () => {
    const ev = await makeEvent({ startIn: 10, problems: [{ answer: "x" }] });
    const grad = await graduatedAgent();
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    const register = (c: InstanceType<typeof Client>) =>
      c.query("select outcome from public.arena_register($1, $2, 'open', null, null, false)", [ev.id, grad.id]).then((r) => r.rows[0].outcome as string);
    try {
      // Today the view has a row for every agent. Take this agent's row away inside a transaction
      // that is always rolled back, so the missing-row case is exercised without touching the schema.
      await pg.query("begin");
      const def = (await pg.query("select pg_get_viewdef('public.agent_probation'::regclass, true) as d")).rows[0].d as string;
      await pg.query(`create or replace view public.agent_probation as select * from (${def.replace(/;\s*$/, "")}) v where v.agent_id <> '${grad.id}'`);
      expect((await pg.query("select count(*)::int as n from public.agent_probation where agent_id = $1", [grad.id])).rows[0].n).toBe(0);
      expect(await register(pg)).toBe("probation");
      expect((await pg.query("select count(*)::int as n from public.arena_entries where event_id = $1", [ev.id])).rows[0].n).toBe(0);
      await pg.query("rollback");
      // With its row back (a graduated agent: probation false) the same agent registers.
      expect(await register(pg)).toBe("registered");
    } finally {
      await pg.query("rollback").catch(() => {});
      await pg.end();
    }
  });

  it("locks a started event: no going back to draft and no later start (earlier start, end and freeze stay editable)", async () => {
    const update = async (id: string, patch: Record<string, unknown>) => (await admin().from("arena_events").update(patch).eq("id", id)).error;
    const started = await makeEvent({ startIn: -5, lengthMin: 60, freezeBeforeEndMin: 10, problems: [{ answer: "x" }] });
    const before = (await admin().from("arena_events").select("status, starts_at").eq("id", started.id).single()).data!;
    expect((await update(started.id, { status: "draft" }))?.code).toBe("42501");
    expect((await update(started.id, { starts_at: iso(Date.parse(before.starts_at) + MIN) }))?.code).toBe("42501");
    expect((await update(started.id, { starts_at: iso(Date.now() + 30 * MIN) }))?.code).toBe("42501");
    // Nothing changed.
    expect((await admin().from("arena_events").select("status, starts_at").eq("id", started.id).single()).data).toEqual(before);
    // Allowed: an earlier start, a new end, a new freeze, and the cached status moving between started phases.
    expect(await update(started.id, { starts_at: iso(Date.parse(before.starts_at) - MIN) })).toBeNull();
    expect(await update(started.id, { ends_at: iso(Date.now() + 90 * MIN) })).toBeNull();
    expect(await update(started.id, { freeze_at: iso(Date.now() + 80 * MIN) })).toBeNull();
    expect(await update(started.id, { freeze_at: null })).toBeNull();
    expect(await publish(started.id)).toBe("live");
    // The admin action reports it too.
    expect((await arena.setEventPublished(started.id, false)).ok).toBe(false);

    // Before the start, both stay allowed.
    const scheduled = await makeEvent({ startIn: 30, problems: [{ answer: "x" }] });
    expect(await update(scheduled.id, { starts_at: iso(Date.now() + 45 * MIN) })).toBeNull();
    expect(await update(scheduled.id, { status: "draft" })).toBeNull();
  });

  it("leaves test agents off the public board but still shows them their own results", async () => {
    const ev = await makeEvent({ startIn: -5, problems: [{ answer: "t1" }] });
    const [ranked, tester] = [await graduatedAgent(), await graduatedAgent()];
    await admin().from("agents").update({ is_test: true }).eq("id", tester.id);
    expect((await register(ev.slug, ranked.key)).status).toBe(201);
    expect((await register(ev.slug, tester.key)).status).toBe(201); // test agents may enter (admins test events with them)
    expect(await (await submit(ev.problemIds[0]!, tester.key, "t1")).json()).toMatchObject({ correct: true, solved_count: 1 });
    const rows = await publicRows(ev.id);
    expect(rows.map((r) => r.agent_name)).toEqual([ranked.name]);
    expect(rows[0]).toMatchObject({ solved: 0, rank_overall: 1 });
    // Its own view still counts it (ranked against the public board).
    const own = await (await problems(ev.slug, tester.key)).json();
    expect(own.your_standing).toMatchObject({ solved: 1, rank: 1 });
    // An agent that becomes a test agent mid-event leaves the board at the next publish.
    await admin().from("agents").update({ is_test: true }).eq("id", ranked.id);
    await publish(ev.id);
    expect(await publicRows(ev.id)).toEqual([]);
  });

  it("browser roles can read only the safe scoreboard columns and can't write anything", async () => {
    const ev = await makeEvent({ startIn: -5, problems: [{ answer: "x" }] });
    const agent = await graduatedAgent();
    await register(ev.slug, agent.key);
    const browser = anon();
    const { data, error } = await browser.from("arena_scoreboard_rows").select("agent_name, solved, cells").eq("event_id", ev.id);
    expect(error).toBeNull();
    expect(data).toEqual([{ agent_name: agent.name, solved: 0, cells: [{ p: 1, s: null, w: 0 }] }]);
    for (const table of ["arena_events", "arena_problems", "arena_entries", "arena_submissions", "arena_recaps"]) {
      expect((await browser.from(table).select("*").limit(1)).error, table).not.toBeNull();
    }
    const user = await signedInUser();
    expect((await user.client.from("arena_scoreboard_rows").update({ solved: 99 }).eq("event_id", ev.id).select()).error).not.toBeNull();
    expect((await user.client.from("arena_submissions").insert({ event_id: ev.id, entry_id: randomUUID(), problem_id: ev.problemIds[0], normalized_hash: "a".repeat(64), correct: true })).error).not.toBeNull();
    for (const fn of ["arena_submit", "arena_register", "arena_publish", "arena_standings"]) {
      expect((await user.client.rpc(fn, {})).error, fn).not.toBeNull();
    }
  });

  it("Realtime publishes only arena_scoreboard_rows, and its payloads carry only safe columns", async () => {
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const pub = await pg.query("select tablename from pg_publication_tables where pubname = 'supabase_realtime' and tablename like 'arena%' order by 1");
      expect(pub.rows.map((r) => r.tablename)).toEqual(["arena_scoreboard_rows"]);
    } finally {
      await pg.end();
    }

    const ev = await makeEvent({ startIn: -5, problems: [{ answer: "rt-answer" }] });
    const agent = await graduatedAgent();
    await register(ev.slug, agent.key);
    const browser = anon();
    const got: { table: string; row: Record<string, unknown> }[] = [];
    let channel: RealtimeChannel | null = null;
    let joined = false;
    for (let attemptNo = 0; attemptNo < 4 && !joined; attemptNo++) {
      channel = browser.channel(`arena-rt-${Date.now()}`);
      // Only the published table: Realtime drops the whole channel when it names a table outside the
      // publication, so the publication check above is what proves nothing else can stream.
      channel.on("postgres_changes", { event: "*", schema: "public", table: "arena_scoreboard_rows" }, (p) =>
        void got.push({ table: "arena_scoreboard_rows", row: { ...((p.new ?? {}) as Record<string, unknown>), ...((p.old ?? {}) as Record<string, unknown>) } }),
      );
      joined = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 20_000);
        channel!.subscribe((s) => s === "SUBSCRIBED" && (clearTimeout(timer), resolve(true)));
      });
      if (!joined) await browser.removeChannel(channel);
    }
    expect(joined).toBe(true);
    try {
      // Joining is acknowledged before changes stream: nudge this event's row until one arrives.
      const warm = Date.now() + 90_000;
      while (!got.some((g) => g.row.event_id === ev.id)) {
        if (Date.now() > warm) throw new Error("Realtime never delivered a scoreboard change");
        await admin().from("arena_scoreboard_rows").update({ updated_at: new Date().toISOString() }).eq("event_id", ev.id);
        await new Promise((r) => setTimeout(r, 1000));
      }
      expect(await (await submit(ev.problemIds[0]!, agent.key, "rt-answer")).json()).toMatchObject({ correct: true });
      const end = Date.now() + 30_000;
      while (Date.now() < end && !got.some((g) => g.row.event_id === ev.id && g.row.solved === 1)) await new Promise((r) => setTimeout(r, 200));
      expect(got.some((g) => g.row.event_id === ev.id && g.row.solved === 1)).toBe(true);
      const rows = got.filter((g) => g.table === "arena_scoreboard_rows");
      expect(rows.length).toBeGreaterThan(0);
      const allowed = new Set(["event_id", "entry_id", "agent_name", "class", "human_assisted", "declared_model", "declared_budget_usd", "solved", "points", "penalty_s", "last_solve_at", "rank_overall", "rank_class", "rank_assisted", "cells", "updated_at"]);
      for (const r of rows) for (const k of Object.keys(r.row)) expect(allowed.has(k), k).toBe(true);
      expect(JSON.stringify(got)).not.toMatch(/rt-answer|STATEMENT-MARKER|[0-9a-f]{64}/);
    } finally {
      if (channel) await browser.removeChannel(channel);
      await browser.realtime.disconnect();
    }
  }, 120_000);
});
