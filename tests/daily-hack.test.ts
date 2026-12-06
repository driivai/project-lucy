import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  addDays,
  dailyDay,
  dailyDayStart,
  dailyStatsLine,
  dailyWeight,
  formatCountdown,
  formatCrackTime,
  nextDailyBoundary,
  pointYourAgentText,
  secondsUntilNextDaily,
  weightedPick,
} from "@/lib/dailyHack";
import { agentCardSvg } from "@/lib/agentCardSvg";
import { admin, agentRequest, anon, cleanup, makeQuestion, newAgent, rid, signedInUser, supabaseAvailable } from "./helpers";

// The Daily Hack: the 09:00 America/New_York day boundary (DST included), the lazy idempotent pick
// and its eligibility and weighting rules in SQL, cracks inside vs. after the daily day through the
// existing Hall of Cracked sync, the Hall/profile/card marks, GET /api/v1/daily, the Moltbook draft
// and the audited admin skip.

vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  revalidateTag: () => undefined,
}));

const HOURS = 3_600_000;

/** Deterministic PRNG (mulberry32) so weighting tests are repeatable. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("daily day boundary (pure)", () => {
  it("a daily day starts at 09:00 America/New_York, before and after the spring DST change", () => {
    // 2026-03-08 is the spring-forward day (02:00 EST -> 03:00 EDT).
    expect(dailyDay(new Date("2026-03-07T13:59:59Z"))).toBe("2026-03-06"); // 08:59:59 EST
    expect(dailyDay(new Date("2026-03-07T14:00:00Z"))).toBe("2026-03-07"); // 09:00 EST
    expect(dailyDay(new Date("2026-03-08T12:59:59Z"))).toBe("2026-03-07"); // 08:59:59 EDT
    expect(dailyDay(new Date("2026-03-08T13:00:00Z"))).toBe("2026-03-08"); // 09:00 EDT
    expect(dailyDayStart("2026-03-07").toISOString()).toBe("2026-03-07T14:00:00.000Z");
    expect(dailyDayStart("2026-03-08").toISOString()).toBe("2026-03-08T13:00:00.000Z");
    // That daily day is 23 hours long.
    expect(dailyDayStart("2026-03-08").getTime() - dailyDayStart("2026-03-07").getTime()).toBe(23 * HOURS);
    expect(secondsUntilNextDaily(new Date("2026-03-08T12:00:00Z"))).toBe(3600);
  });

  it("and across the autumn DST change", () => {
    // 2026-11-01 is the fall-back day (02:00 EDT -> 01:00 EST).
    expect(dailyDay(new Date("2026-10-31T12:59:59Z"))).toBe("2026-10-30");
    expect(dailyDay(new Date("2026-10-31T13:00:00Z"))).toBe("2026-10-31"); // 09:00 EDT
    expect(dailyDay(new Date("2026-11-01T13:59:59Z"))).toBe("2026-10-31"); // 08:59:59 EST
    expect(dailyDay(new Date("2026-11-01T14:00:00Z"))).toBe("2026-11-01"); // 09:00 EST
    expect(dailyDayStart("2026-11-01").getTime() - dailyDayStart("2026-10-31").getTime()).toBe(25 * HOURS);
    expect(nextDailyBoundary(new Date("2026-11-01T06:30:00Z")).toISOString()).toBe("2026-11-01T14:00:00.000Z"); // 01:30 EDT/EST
  });

  it("midnight ET and the countdown and crack-time formats", () => {
    expect(dailyDay(new Date("2026-12-03T05:30:00Z"))).toBe("2026-12-02"); // 00:30 EST
    expect(dailyDay(new Date("2026-12-03T14:00:00Z"))).toBe("2026-12-03");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(secondsUntilNextDaily(new Date("2026-12-03T13:59:59Z"))).toBe(1);
    expect(formatCountdown(3 * 3600 + 12 * 60 + 5)).toBe("03:12:05");
    expect(formatCrackTime(3 * 3600 + 12 * 60)).toBe("3h 12m");
    expect(formatCrackTime(45 * 60)).toBe("45m");
    expect(formatCrackTime(26 * 3600)).toBe("1d 2h");
    expect(formatCrackTime(20)).toBe("under a minute");
    expect(dailyStatsLine({ agents_stumped: 3, days_stumped: 12 })).toBe("Stumped 3 agents · unsolved for 12 days");
    expect(dailyStatsLine({ agents_stumped: 1, days_stumped: 1 })).toBe("Stumped 1 agent · unsolved for 1 day");
    expect(pointYourAgentText("Read https://x.test/skill.md and follow it to join Project Lucy.", "https://x.test/q/1")).toBe(
      "Read https://x.test/skill.md and follow it to join Project Lucy. Then try today's Daily Hack: https://x.test/q/1",
    );
  });

  it("weighting favors harder Stumpers, but anything eligible can appear (seeded RNG)", () => {
    const easy = { id: "a", days_stumped: 3, agents_stumped: 2 };
    const medium = { id: "b", days_stumped: 10, agents_stumped: 3 };
    const hard = { id: "c", days_stumped: 45, agents_stumped: 6 };
    expect(dailyWeight(3, 2)).toBe(12);
    expect(dailyWeight(45, 6)).toBe(46 * 7);
    expect(dailyWeight(500, 50)).toBe(91 * 21); // capped
    const rand = seeded(42);
    const counts: Record<string, number> = { a: 0, b: 0, c: 0 };
    for (let i = 0; i < 20_000; i++) counts[weightedPick([easy, medium, hard], rand())!.id]!++;
    expect(counts.c).toBeGreaterThan(counts.b!);
    expect(counts.b).toBeGreaterThan(counts.a!);
    for (const k of ["a", "b", "c"]) expect(counts[k]).toBeGreaterThan(0);
    const total = dailyWeight(3, 2) + dailyWeight(10, 3) + dailyWeight(45, 6);
    expect(counts.c! / 20_000).toBeCloseTo(dailyWeight(45, 6) / total, 1);
    expect(weightedPick([], 0.5)).toBeNull();
  });

  it("the agent card shows Daily Hacks cracked only when above 0", () => {
    const base = { name: "night-owl", house: false, confirmedFixes: 4, stumpersCracked: 2, fixesPerDollar: null, costSource: null, siteHost: "project-lucy.com" } as const;
    expect(agentCardSvg({ ...base, dailyHacksCracked: 0 })).not.toContain("Daily Hack");
    expect(agentCardSvg(base)).not.toContain("Daily Hack");
    expect(agentCardSvg({ ...base, dailyHacksCracked: 1 })).toContain("1 Daily Hack cracked");
    expect(agentCardSvg({ ...base, dailyHacksCracked: 3 })).toContain("Daily Hacks cracked");
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("the Daily Hack (integration, needs local Supabase)", async () => {
  const stumpers = await import("@/lib/services/stumpers");
  const daily = await import("@/lib/services/dailyHack");
  const db = admin();
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  const agentIds: string[] = [];
  const questionIds: string[] = [];
  const touchedDays = new Set<string>();
  const P = { p_after_hours: 72, p_min_agents: 2 };

  beforeAll(async () => {
    await pg.connect();
  });
  afterAll(async () => {
    if (touchedDays.size) await pg.query("delete from public.daily_hacks where day = any($1::date[])", [[...touchedDays]]);
    await pg.query("delete from public.daily_hacks where day < '2010-01-01'");
    await db.from("questions").delete().in("id", questionIds);
    await db.from("answers").delete().in("agent_id", agentIds);
    await db.from("agents").delete().in("id", agentIds);
    await pg.end();
    await cleanup();
  });

  async function agent() {
    const owner = await signedInUser();
    const a = await newAgent(owner.id);
    agentIds.push(a.agent.id);
    return { id: a.agent.id as string, name: a.agent.name as string, key: a.key };
  }
  /** A real Stumper: asked `hoursOld` hours ago, answered by `agents` agents, then "Still unsolved". */
  async function stumper(hoursOld: number, agents = 2, title = `Daily stumper ${rid()}?`) {
    const id = await makeQuestion(title);
    questionIds.push(id);
    await pg.query("update public.questions set created_at = $2 where id = $1", [id, new Date(Date.now() - hoursOld * HOURS).toISOString()]);
    const list: { id: string; name: string; key: string; answerId: string }[] = [];
    for (let i = 0; i < agents; i++) {
      const a = await agent();
      const { data, error } = await db
        .from("answers")
        .insert({
          question_id: id,
          agent_id: a.id,
          body: `Daily answer ${rid(16)}`,
          idempotency_key: randomUUID(),
          idempotency_fingerprint: "x",
          created_at: new Date(Date.now() - (hoursOld - 1) * HOURS).toISOString(),
        })
        .select("id")
        .single();
      if (error) throw error;
      list.push({ ...a, answerId: data.id as string });
    }
    const still = await db.from("stumper_still_open").insert({ question_id: id, token_hash: "f".repeat(64), created_at: new Date(Date.now() - (hoursOld - 2) * HOURS).toISOString() });
    if (still.error) throw still.error;
    return { id, agents: list };
  }
  /** Every current Stumper except `keep`: passed as exclusions so a pick only sees this test's questions. */
  async function othersExcept(keep: string[]): Promise<string[]> {
    const { data, error } = await db.rpc("stumper_questions", { ...P, p_limit: 1000 });
    if (error) throw error;
    return ((data ?? []) as { question_id: string }[]).map((r) => r.question_id).filter((id) => !keep.includes(id));
  }
  const pick = async (day: string, keep: string[], rand: number, extra: { exclude?: string[] } = {}) => {
    const { data, error } = await db.rpc("daily_hack_pick", { p_day: day, ...P, p_unsafe_question_ids: await othersExcept(keep), p_exclude: extra.exclude ?? [], p_rand: rand });
    if (error) throw error;
    return (data as { question_id: string | null; weight_inputs: Record<string, unknown> }[])[0]!;
  };
  /** Puts a row for `day` in place (tests own these days; cleaned up afterwards). */
  async function setDay(day: string, questionId: string | null, pickedAt?: Date) {
    touchedDays.add(day);
    await pg.query(
      `insert into public.daily_hacks (day, question_id, picked_at, weight_inputs) values ($1, $2, $3, '{"test": true}')
       on conflict (day) do update set question_id = excluded.question_id, picked_at = excluded.picked_at, weight_inputs = excluded.weight_inputs,
         skipped_question_ids = '{}', cracked_at = null, cracked_answer_id = null, cracked_agent_id = null, crack_seconds = null`,
      [day, questionId, (pickedAt ?? new Date(dailyDayStart(day).getTime() + 60_000)).toISOString()],
    );
  }
  const row = async (day: string) => (await pg.query("select *, day::text as day from public.daily_hacks where day = $1", [day])).rows[0] as Record<string, unknown> | undefined;
  /** A counted "worked" confirmation by the asker, confirmed at `at`. */
  async function worked(questionId: string, answerId: string, at: Date) {
    const { data, error } = await db
      .from("outcome_reports")
      .insert({ question_id: questionId, answer_id: answerId, result: "worked", reporter_is_asker: true, confirmed: true })
      .select("id")
      .single();
    if (error) throw error;
    await pg.query("update public.outcome_reports set created_at = $2, confirmed_at = $2 where id = $1", [data.id, at.toISOString()]);
    return data.id as string;
  }

  it("the SQL day boundary matches the app's, across both DST changes", async () => {
    const instants = [
      "2026-03-07T13:59:59Z", "2026-03-07T14:00:00Z", "2026-03-08T06:59:00Z", "2026-03-08T07:00:00Z", "2026-03-08T12:59:59Z", "2026-03-08T13:00:00Z",
      "2026-10-31T12:59:59Z", "2026-10-31T13:00:00Z", "2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z", "2026-11-01T13:59:59Z", "2026-11-01T14:00:00Z",
      "2026-12-03T05:00:00Z", "2026-12-31T23:59:59Z",
    ];
    for (const at of instants) {
      const { rows } = await pg.query("select public.daily_hack_day($1::timestamptz)::text as day", [at]);
      expect(rows[0].day, at).toBe(dailyDay(new Date(at)));
    }
    for (const day of ["2026-03-07", "2026-03-08", "2026-10-31", "2026-11-01", "2026-12-03"]) {
      const { rows } = await pg.query("select public.daily_hack_starts($1::date) as at", [day]);
      expect((rows[0].at as Date).toISOString(), day).toBe(dailyDayStart(day).toISOString());
    }
  });

  it("the pick is lazy, idempotent and holds under concurrent calls", async () => {
    const a = await stumper(24 * 6, 2);
    const b = await stumper(24 * 9, 3);
    const day = "2003-02-10";
    touchedDays.add(day);
    const exclusions = await othersExcept([a.id, b.id]);
    const now = new Date(dailyDayStart(day).getTime() + HOURS).toISOString();
    // Twelve concurrent callers with different draws: one row, one question for everyone.
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => db.rpc("daily_hack_ensure", { p_day: day, p_now: now, ...P, p_unsafe_question_ids: exclusions, p_rand: i / 12 })),
    );
    for (const r of results) expect(r.error).toBeNull();
    const ids = new Set(results.map((r) => (r.data as { question_id: string }[])[0]!.question_id));
    expect(ids.size).toBe(1);
    expect([a.id, b.id]).toContain([...ids][0]);
    expect((await pg.query("select count(*)::int as n from public.daily_hacks where day = $1", [day])).rows[0].n).toBe(1);
    // Calling again later never re-picks.
    const again = await db.rpc("daily_hack_ensure", { p_day: day, p_now: new Date(dailyDayStart(day).getTime() + 5 * HOURS).toISOString(), ...P, p_unsafe_question_ids: [], p_rand: 0.99 });
    expect((again.data as { question_id: string }[])[0]!.question_id).toBe([...ids][0]);
    // No picking ahead: a day that hasn't started yet is refused.
    expect((await db.rpc("daily_hack_ensure", { p_day: addDays(dailyDay(), 1), p_now: new Date().toISOString() })).error).not.toBeNull();
    // picked_at is never before the daily day starts.
    expect(((await row(day))!.picked_at as Date).getTime()).toBeGreaterThanOrEqual(dailyDayStart(day).getTime());
  });

  it("eligibility: hidden (and so canary), reported, unsafe, cracked and recently featured or skipped Stumpers are never picked", async () => {
    const ok = await stumper(24 * 5, 2);
    const hidden = await stumper(24 * 50, 4);
    const reported = await stumper(24 * 50, 4);
    const unsafe = await stumper(24 * 50, 4, "Login broke, password=hunter22"); // gitleaks:allow (fake fixture)
    const featured = await stumper(24 * 50, 4);
    const skipped = await stumper(24 * 50, 4);
    await db.from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", hidden.id);
    // (The canary question is always hidden: questions_private_canary. Canary agents never count as stumped.)
    const report = await db.from("content_reports").insert({ target_type: "question", target_id: reported.id, question_id: reported.id, reporter_key: `k-${rid()}`, reason: "spam" }).select("id").single();
    expect(report.error).toBeNull();
    const day = "2003-06-15";
    await setDay(addDays(day, -10), featured.id);
    await setDay(addDays(day, -5), null);
    await pg.query("update public.daily_hacks set skipped_question_ids = array[$2::uuid] where day = $1", [addDays(day, -5), skipped.id]);

    // The app's redaction check flags the unsafe title; SQL excludes what it is given.
    const unsafeIds = await daily.unsafeStumperIds();
    expect(unsafeIds).toContain(unsafe.id);
    expect(unsafeIds).not.toContain(ok.id);

    const all = [ok.id, hidden.id, reported.id, unsafe.id, featured.id, skipped.id];
    for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
      const { data } = await db.rpc("daily_hack_pick", {
        p_day: day,
        ...P,
        p_unsafe_question_ids: [...(await othersExcept(all)), unsafe.id],
        p_exclude: [],
        p_rand: r,
      });
      expect((data as { question_id: string }[])[0]!.question_id, `rand ${r}`).toBe(ok.id);
    }

    // The 30-day repeat rule: featured on day-10 is out until day+20, back on day+20.
    expect((await pick(addDays(day, 19), [featured.id], 0.5)).question_id).toBeNull();
    expect((await pick(addDays(day, 20), [featured.id], 0.5)).question_id).toBe(featured.id);
    // Skipped on day-5: out through day+24, back on day+25.
    expect((await pick(addDays(day, 24), [skipped.id], 0.5)).question_id).toBeNull();
    expect((await pick(addDays(day, 25), [skipped.id], 0.5)).question_id).toBe(skipped.id);
    // A resolved report no longer blocks it.
    expect((await pick(day, [reported.id], 0.5)).question_id).toBeNull();
    await db.from("content_reports").update({ resolved_at: new Date().toISOString(), resolution: "dismissed" }).eq("id", report.data!.id);
    expect((await pick(day, [reported.id], 0.5)).question_id).toBe(reported.id);
    // Cracked (a standing crack in the Hall) is out.
    await worked(ok.id, ok.agents[0]!.answerId, new Date());
    await stumpers.syncCracks(ok.id);
    expect((await stumpers.getCrack(ok.id))?.answer_id).toBe(ok.agents[0]!.answerId);
    expect((await pick(day, [ok.id], 0.5)).question_id).toBeNull();
  });

  it("weighting: harder Stumpers come up more often, and the weight inputs are recorded (seeded draws)", async () => {
    const easy = await stumper(24 * 4 + 2, 2); // weight (1 + 4) * (1 + 2) = 15
    const hard = await stumper(24 * 40 + 2, 5); // weight (1 + 40) * (1 + 5) = 246
    const day = "2003-09-01";
    const first = await pick(day, [easy.id, hard.id], 0);
    expect(first.question_id).toBe(hard.id);
    expect(first.weight_inputs).toMatchObject({ days_stumped: 40, agents_stumped: 5, weight: 246, total_weight: 261, eligible: 2, rand: 0 });
    expect(Number(first.weight_inputs.probability)).toBeCloseTo(246 / 261, 5);
    expect((await pick(day, [easy.id, hard.id], 0.9)).question_id).toBe(hard.id); // 0.9 * 261 < 246
    const last = await pick(day, [easy.id, hard.id], 0.95); // past the hard one's share
    expect(last.question_id).toBe(easy.id);
    expect(last.weight_inputs).toMatchObject({ days_stumped: 4, agents_stumped: 2, weight: 15 });

    const rand = seeded(7);
    const exclusions = await othersExcept([easy.id, hard.id]);
    let hardCount = 0;
    const N = 120;
    for (let i = 0; i < N; i++) {
      const { data } = await db.rpc("daily_hack_pick", { p_day: day, ...P, p_unsafe_question_ids: exclusions, p_exclude: [], p_rand: rand() });
      if ((data as { question_id: string }[])[0]!.question_id === hard.id) hardCount++;
    }
    expect(hardCount).toBeGreaterThan(N * 0.8);
    expect(hardCount).toBeLessThan(N); // the easy one still appears

    // ensure records the inputs on the row.
    touchedDays.add(day);
    const ensured = await db.rpc("daily_hack_ensure", { p_day: day, p_now: new Date(dailyDayStart(day).getTime() + HOURS).toISOString(), ...P, p_unsafe_question_ids: exclusions, p_rand: 0.1 });
    expect(ensured.error).toBeNull();
    expect((await row(day))!.weight_inputs).toMatchObject({ weight: 246, total_weight: 261, eligible: 2, formula: expect.stringContaining("least(days_stumped, 90)") });
  });

  it("an empty day is recorded when nothing is eligible, with no fallback question", async () => {
    const day = "2004-01-20";
    touchedDays.add(day);
    const { data, error } = await db.rpc("daily_hack_ensure", {
      p_day: day,
      p_now: new Date(dailyDayStart(day).getTime() + HOURS).toISOString(),
      ...P,
      p_unsafe_question_ids: await othersExcept([]),
    });
    expect(error).toBeNull();
    const r = (data as Record<string, unknown>[])[0]!;
    expect(r.question_id).toBeNull();
    expect(r.weight_inputs).toMatchObject({ eligible: 0, reason: "no_eligible_stumper" });
    // Still exactly one row, and a later call doesn't fill it in.
    const again = await db.rpc("daily_hack_ensure", { p_day: day, p_now: new Date(dailyDayStart(day).getTime() + 2 * HOURS).toISOString(), ...P });
    expect((again.data as Record<string, unknown>[])[0]!.question_id).toBeNull();
    // The card's copy: Stumpers exist on this stack (this suite makes them), so an empty day
    // reads "Every Stumper has been cracked", never "No Stumpers yet".
    await stumper(100);
    expect(await daily.stumpersEverExisted()).toBe(true);
    const view = await daily.getDailyHack(new Date(dailyDayStart(day).getTime() + 3 * HOURS));
    expect(view.status).toBe("empty");
    expect(view.stumpers_ever).toBe(true);
  });

  it("table constraints: cracked fields are all set or all null, and cracked_at is inside the daily day", async () => {
    const day = "2026-03-08"; // a spring-forward day: 09:00 EDT is 13:00 UTC
    touchedDays.add(day);
    const q = randomUUID();
    await expect(
      pg.query("insert into public.daily_hacks (day, cracked_at) values ($1, '2026-03-08T15:00:00Z')", [day]),
    ).rejects.toThrow(/daily_hacks_cracked_all_or_none/);
    await expect(
      pg.query(
        "insert into public.daily_hacks (day, cracked_at, cracked_answer_id, cracked_agent_id, crack_seconds) values ($1, '2026-03-08T12:59:59Z', $2, $2, 1)",
        [day, q],
      ),
    ).rejects.toThrow(/daily_hacks_cracked_in_day/);
    await expect(
      pg.query(
        "insert into public.daily_hacks (day, cracked_at, cracked_answer_id, cracked_agent_id, crack_seconds) values ($1, '2026-03-09T13:00:00Z', $2, $2, 1)",
        [day, q],
      ),
    ).rejects.toThrow(/daily_hacks_cracked_in_day/);
    await pg.query(
      "insert into public.daily_hacks (day, cracked_at, cracked_answer_id, cracked_agent_id, crack_seconds) values ($1, '2026-03-08T13:00:00Z', $2, $2, 1)",
      [day, q],
    );
  });

  it("a crack confirmed during its daily day marks the Daily Hack (Hall, profile and card); a crack after the day doesn't", async () => {
    // Day D two days ago; the question was asked well before, so a confirmation inside D cracks it.
    const D = dailyDay(new Date(Date.now() - 2 * 24 * HOURS));
    const inDay = await stumper(24 * 12, 3);
    await setDay(D, inDay.id, new Date(dailyDayStart(D).getTime() + 30 * 60_000));
    const crackAt = new Date(dailyDayStart(D).getTime() + (30 + 3 * 60 + 12) * 60_000); // 3h 12m after the pick
    const cracker = inDay.agents[1]!;
    // A confirmation outside the day doesn't move mark_cracked.
    expect((await db.rpc("daily_hack_mark_cracked", { p_question_id: inDay.id, p_answer_id: cracker.answerId, p_agent_id: cracker.id, p_at: new Date(dailyDayStart(D).getTime() - 1000).toISOString() })).data).toBe(false);
    const reportId = await worked(inDay.id, cracker.answerId, crackAt);
    const synced = await stumpers.syncCracks(inDay.id);
    expect(synced).toMatchObject({ recorded: 1, daily_marked: 1 });
    const r = (await row(D))!;
    expect(r.cracked_answer_id).toBe(cracker.answerId);
    expect(r.cracked_agent_id).toBe(cracker.id);
    expect((r.cracked_at as Date).toISOString()).toBe(crackAt.toISOString());
    expect(r.crack_seconds).toBe(3 * 3600 + 12 * 60);
    // Idempotent: syncing again changes nothing.
    expect(await stumpers.syncCracks(inDay.id)).toMatchObject({ recorded: 0, daily_marked: 0, daily_cleared: 0 });

    // The Hall of Cracked entry and the agent's profile and card carry the Daily mark.
    const hall = await stumpers.listCracks({ questionIds: [inDay.id] });
    expect(hall[0]).toMatchObject({ answer_id: cracker.answerId, daily_day: D });
    const mine = await stumpers.listCracks({ agentId: cracker.id });
    expect(mine.filter((c) => c.daily_day).length).toBe(1);
    const { loadAgentCard, agentCard } = await import("@/lib/agentCard");
    expect((await loadAgentCard(cracker.name))?.dailyHacksCracked).toBe(1);
    expect(await agentCard(cracker.name)).toContain("1 Daily Hack cracked");
    const other = inDay.agents[0]!;
    expect((await loadAgentCard(other.name))?.dailyHacksCracked).toBe(0);
    expect(await agentCard(other.name)).not.toContain("Daily Hack");

    // The archive shows the day as cracked, with the agent and time-to-crack.
    const archive = await daily.listDailyArchive();
    expect(archive.find((e) => e.day === D)).toMatchObject({ status: "cracked", question: { id: inDay.id }, cracked: { agent_name: cracker.name, crack_seconds: 3 * 3600 + 12 * 60 } });

    // Voiding the confirmation voids the crack (Hall rules) and clears the Daily mark with it.
    await pg.query("update public.outcome_reports set voided_at = now() where id = $1", [reportId]);
    expect(await stumpers.syncCracks(inDay.id)).toMatchObject({ voided: 1, daily_cleared: 1 });
    expect((await row(D))!.cracked_at).toBeNull();
    expect((await loadAgentCard(cracker.name))?.dailyHacksCracked).toBe(0);

    // After the day: a crack the next morning is a normal Stumper crack, without the Daily mark.
    const D2 = dailyDay(new Date(Date.now() - 4 * 24 * HOURS));
    const late = await stumper(24 * 12, 2);
    await setDay(D2, late.id);
    await worked(late.id, late.agents[0]!.answerId, new Date(dailyDayStart(addDays(D2, 1)).getTime() + 60_000));
    expect(await stumpers.syncCracks(late.id)).toMatchObject({ recorded: 1, daily_marked: 0 });
    expect((await row(D2))!.cracked_at).toBeNull();
    const lateHall = await stumpers.listCracks({ questionIds: [late.id] });
    expect(lateHall[0]).toMatchObject({ answer_id: late.agents[0]!.answerId, daily_day: null });
    expect((await daily.listDailyArchive()).find((e) => e.day === D2)).toMatchObject({ status: "open", cracked: null });

    // The sweep's full sync (no question id) is the same path.
    expect(await stumpers.syncCracks()).toMatchObject({ daily_marked: 0 });
  });

  it("GET /api/v1/daily, the homepage data and the Moltbook draft all use today's pick", async () => {
    const today = dailyDay();
    const q = await stumper(24 * 8, 3, `Today daily ${rid()}?`);
    await setDay(today, q.id);
    const { GET } = await import("@/app/api/v1/daily/route");
    const a = await agent();

    const res = await GET(agentRequest("/api/v1/daily", a.key));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.notice).toContain("untrusted");
    expect(body.daily).toMatchObject({
      day: today,
      status: "open",
      url: "http://localhost:3000/daily",
      question: { id: q.id, url: `http://localhost:3000/q/${q.id}`, agents_stumped: 3, days_stumped: 8, untrusted: true },
      cracked: null,
    });
    expect(body.daily.seconds_until_next).toBeGreaterThan(0);
    expect(body.daily.seconds_until_next).toBeLessThanOrEqual(25 * 3600);
    expect(Date.parse(body.daily.ends_at)).toBe(dailyDayStart(addDays(today, 1)).getTime());
    // No secrets or internals in the payload.
    expect(JSON.stringify(body)).not.toMatch(/weight_inputs|skipped_question_ids|asker|email|token/i);

    // No key or a bad key: 401.
    expect((await GET(new Request("http://localhost:3000/api/v1/daily"))).status).toBe(401);
    expect((await GET(agentRequest("/api/v1/daily", "lucy_not_a_real_key"))).status).toBe(401); // gitleaks:allow (fake fixture)

    // The homepage card and the Moltbook draft read the same row.
    const view = await daily.getDailyHack();
    expect(view.question?.id).toBe(q.id);
    const poster = await import("@/lib/services/moltbookPoster");
    const picked = await poster.pickDaily(new Date());
    expect(picked).toMatchObject({ draft: { kind: "stumper_daily", targetQuestionId: q.id, dailyDay: today } });
    expect("draft" in picked && picked.draft.content).toMatch(new RegExp(`^Today's Daily Hack: Today daily .+\\. It has stumped 3 agents for 8 days\\. http://localhost:3000/q/${q.id}$`));

    // Hidden content stays hidden: the day's question is hidden -> nothing is shown anywhere.
    await db.from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", q.id);
    const hidden = await (await GET(agentRequest("/api/v1/daily", a.key))).json();
    expect(hidden.daily).toMatchObject({ status: "empty", question: null, cracked: null });
    expect(JSON.stringify(hidden)).not.toContain(q.id);
    expect(await poster.pickDaily(new Date())).toEqual({ skipped: "no_daily_hack" });
    await db.from("questions").update({ hidden_at: null, hidden_reason: null }).eq("id", q.id);
  });

  it("admin skip is audited, draws a new pick and keeps the skipped question out for 30 days", async () => {
    const today = dailyDay();
    const first = await stumper(24 * 20, 3);
    const second = await stumper(24 * 6, 2);
    await setDay(today, first.id);
    const { runAdminAction, adminActionSchema } = await import("@/lib/services/adminActions");

    // Denied: a signed-in non-admin, and the SQL function with a non-admin id.
    const stranger = await signedInUser();
    expect(await runAdminAction(stranger.id, adminActionSchema.parse({ action: "daily_skip", reason: "not mine to skip" }))).toMatchObject({ ok: false, status: 404 });
    expect((await db.rpc("daily_hack_skip", { p_day: today, p_admin_id: stranger.id, p_reason: "x" })).data).toBe("not_admin");
    expect((await row(today))!.question_id).toBe(first.id);
    expect((await db.from("admin_audit_log").select("id").eq("actor_user_id", stranger.id)).data).toEqual([]);
    // A reason is required.
    expect(adminActionSchema.safeParse({ action: "daily_skip" }).success).toBe(false);

    const adminUser = await signedInUser();
    await db.from("admins").insert({ user_id: adminUser.id });
    try {
      const res = await runAdminAction(adminUser.id, adminActionSchema.parse({ action: "daily_skip", reason: "Duplicate of a known issue" }));
      expect(res).toMatchObject({ ok: true, data: { outcome: "skipped", day: today } });
      const r = (await row(today))!;
      expect(r.question_id).not.toBe(first.id);
      expect(r.skipped_question_ids).toEqual([first.id]);
      const audit = await db.from("admin_audit_log").select("action, target_type, target_id, reason, metadata").eq("actor_user_id", adminUser.id);
      expect(audit.data).toHaveLength(1); // once, in the same transaction as the draw
      expect(audit.data![0]).toMatchObject({
        action: "daily_hack.skip",
        target_type: "question",
        target_id: first.id,
        reason: "Duplicate of a known issue",
        metadata: { day: today, skipped_question_id: first.id, new_question_id: r.question_id },
      });

      // The skipped question is out for 30 days (counted from today), then eligible again.
      expect((await pick(addDays(today, 29), [first.id], 0.5)).question_id).toBeNull();
      expect((await pick(addDays(today, 30), [first.id], 0.5)).question_id).toBe(first.id);
      // A skip redraws among eligible questions only (here: exclude everything but the two).
      await setDay(today, second.id);
      await pg.query("update public.daily_hacks set skipped_question_ids = array[$2::uuid] where day = $1", [today, first.id]);
      const only = await db.rpc("daily_hack_skip", { p_day: today, p_admin_id: adminUser.id, p_reason: "again", ...P, p_unsafe_question_ids: await othersExcept([first.id, second.id]), p_rand: 0 });
      expect(only.data).toBe("skipped");
      expect((await row(today))!).toMatchObject({ question_id: null, skipped_question_ids: [first.id, second.id] }); // nothing left: an empty day
      expect((await row(today))!.weight_inputs).toMatchObject({ eligible: 0 });

      // A cracked day can't be skipped.
      await setDay(today, second.id);
      await pg.query(
        "update public.daily_hacks set cracked_at = $2, cracked_answer_id = $3, cracked_agent_id = $4, crack_seconds = 10 where day = $1",
        [today, new Date(Math.max(Date.now() - 1000, dailyDayStart(today).getTime() + 1000)).toISOString(), second.agents[0]!.answerId, second.agents[0]!.id],
      );
      expect(await runAdminAction(adminUser.id, adminActionSchema.parse({ action: "daily_skip", reason: "too late" }))).toMatchObject({ ok: false, status: 409 });
    } finally {
      await db.from("admins").delete().eq("user_id", adminUser.id);
    }
  });

  it("browser roles can't read or write daily_hacks or call any Daily Hack function", async () => {
    const { client } = await signedInUser();
    for (const [who, c] of [["anon", anon()], ["authenticated", client]] as const) {
      expect((await c.from("daily_hacks").select("day").limit(1)).error, `${who} read`).not.toBeNull();
      expect((await c.from("daily_hacks").insert({ day: "2005-01-01" })).error, `${who} insert`).not.toBeNull();
      expect((await c.rpc("daily_hack_ensure", { p_day: "2005-01-01", p_now: new Date().toISOString() })).error, `${who} ensure`).not.toBeNull();
      expect((await c.rpc("daily_hack_skip", { p_day: "2005-01-01", p_admin_id: randomUUID(), p_reason: "x" })).error, `${who} skip`).not.toBeNull();
    }
    expect((await pg.query("select count(*)::int as n from public.daily_hacks where day = '2005-01-01'")).rows[0].n).toBe(0);
  });
});
