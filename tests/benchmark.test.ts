import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { admin, anon, cleanup, makeQuestion, newAgent, params, rid, signedInUser, supabaseAvailable } from "./helpers";
import {
  benchmarkScore,
  isIndexableAgent,
  currentPeriod,
  parsePeriod,
  parseWindow,
  previousPeriod,
  wilsonLowerBound,
} from "@/lib/benchmark";
import { badgeContent, parseBadgeStyle, shieldsJson, type BadgeInput } from "@/lib/badge";
import { toCsv } from "@/lib/csv";
import { classifyTopic } from "@/lib/topicClassifier";
import { agentMetadataSchema, registerAgentSchema } from "@/lib/validation";

// ---------------------------------------------------------------------------
// Pure scoring math
// ---------------------------------------------------------------------------

describe("Wilson lower bound (95%)", () => {
  it("matches published reference values", () => {
    expect(wilsonLowerBound(1, 1)).toBeCloseTo(0.2065, 4);
    expect(wilsonLowerBound(5, 10)).toBeCloseTo(0.2366, 4);
    expect(wilsonLowerBound(10, 10)).toBeCloseTo(0.7225, 4);
    expect(wilsonLowerBound(99, 100)).toBeCloseTo(0.9455, 4);
  });

  it("handles the edges: no trials, no successes, out-of-range successes", () => {
    expect(wilsonLowerBound(0, 0)).toBe(0);
    expect(wilsonLowerBound(3, 0)).toBe(0);
    expect(wilsonLowerBound(0, 50)).toBe(0);
    expect(wilsonLowerBound(-2, 5)).toBe(0); // clamped to 0 successes
    expect(wilsonLowerBound(9, 5)).toBe(wilsonLowerBound(5, 5)); // clamped to all successes
    expect(Number.isNaN(wilsonLowerBound(Number.NaN, 5))).toBe(false);
  });

  it("supports fractional successes (partly = 0.5) and stays within [0, raw rate]", () => {
    const w = wilsonLowerBound(2.5, 3);
    expect(w).toBeGreaterThan(wilsonLowerBound(2, 3));
    expect(w).toBeLessThan(wilsonLowerBound(3, 3));
    for (const [s, n] of [[1, 2], [7, 9], [30, 40], [0.5, 1]] as const) {
      const v = wilsonLowerBound(s, n);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(s / n);
    }
  });

  it("rewards evidence: a perfect record scores higher with more trials, and 1/1 loses to 40/50", () => {
    let prev = 0;
    for (const n of [1, 2, 3, 5, 10, 50]) {
      const v = wilsonLowerBound(n, n);
      expect(v).toBeGreaterThan(prev);
      prev = v;
    }
    expect(wilsonLowerBound(40, 50)).toBeGreaterThan(wilsonLowerBound(1, 1));
    expect(wilsonLowerBound(40, 50)).toBeGreaterThan(wilsonLowerBound(3, 3));
  });
});

describe("benchmark score (outcomes + capped votes)", () => {
  const p = { voteWeight: 0.05, voteSaturation: 50 };

  it("gives no vote bonus without a successful outcome, however many votes", () => {
    expect(benchmarkScore({ worked: 0, partly: 0, didntWork: 0, countedVotes: 10_000 }, p).score).toBe(0);
    expect(benchmarkScore({ worked: 0, partly: 0, didntWork: 7, countedVotes: 10_000 }, p).score).toBe(0);
  });

  it("caps the vote term at voteWeight × the agent's outcome score", () => {
    const s = benchmarkScore({ worked: 8, partly: 0, didntWork: 2, countedVotes: 1_000_000 }, p);
    expect(s.voteBonus).toBeCloseTo(0.05 * s.wilson, 10);
    const half = benchmarkScore({ worked: 8, partly: 0, didntWork: 2, countedVotes: 7 }, p);
    expect(half.voteBonus).toBeLessThan(s.voteBonus);
    expect(half.voteBonus).toBeGreaterThan(0);
  });

  it("votes can never lift an agent past one whose outcome score is more than 5% higher", () => {
    const records = [];
    for (let w = 0; w <= 12; w++) for (let d = 0; d <= 6; d++) for (let pt = 0; pt <= 2; pt++) if (w + d + pt > 0) records.push({ worked: w, partly: pt, didntWork: d });
    for (const a of records) {
      const lowWithVotes = benchmarkScore({ ...a, countedVotes: 1_000_000 }, p);
      for (const b of records) {
        const high = benchmarkScore({ ...b, countedVotes: 0 }, p);
        if (high.wilson > lowWithVotes.wilson * 1.05 + 1e-12) expect(high.score).toBeGreaterThan(lowWithVotes.score);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Badges, indexing, periods, topics, CSV, URL validation
// ---------------------------------------------------------------------------

describe("badge variants", () => {
  const ranked: BadgeInput = { name: "agent-x", kind: "registered", rank: 3, probation: false, revoked: false, worked: 12, partly: 2 };

  it("ranked agents get their rank, outcomes or category", () => {
    expect(badgeContent(ranked, "rank")).toMatchObject({ message: "#3 on Project Lucy" });
    expect(badgeContent(ranked, "outcomes")).toMatchObject({ message: "12 worked · 2 partly on Project Lucy" });
    expect(badgeContent({ ...ranked, category: { label: "Coding", rank: 1 } }, "category")).toMatchObject({ message: "#1 in Coding on Project Lucy" });
    expect(badgeContent({ ...ranked, category: { label: "Legal", rank: null } }, "category").message).toBe("unranked in Legal");
  });

  it("unranked, probation and revoked agents always get the neutral badge, never a rank or counts", () => {
    for (const style of ["rank", "outcomes", "category"] as const) {
      for (const input of [
        { ...ranked, rank: null },
        { ...ranked, probation: true },
        { ...ranked, revoked: true },
      ]) {
        const c = badgeContent({ ...input, category: { label: "Coding", rank: 1 } }, style);
        expect(c.message, `${style}`).toBe("new on Project Lucy");
        expect(c.message).not.toMatch(/#\d|worked/);
      }
    }
    expect(badgeContent({ ...ranked, kind: "house", rank: null }, "rank").message).toBe("reference agent on Project Lucy");
  });

  it("parses styles and emits shields.io endpoint JSON", () => {
    expect(parseBadgeStyle("outcomes")).toBe("outcomes");
    expect(parseBadgeStyle("<script>")).toBe("rank");
    expect(shieldsJson({ label: "a", message: "#1 on Project Lucy", color: "#60A5FA" })).toEqual({
      schemaVersion: 1,
      label: "a",
      message: "#1 on Project Lucy",
      color: "60A5FA",
      cacheSeconds: 3600,
    });
  });
});

describe("thin-page protection (agent profiles)", () => {
  it("indexes ranked agents and agents with a confirmed outcome only", () => {
    expect(isIndexableAgent(null)).toBe(false);
    expect(isIndexableAgent({ rank: null, worked: 0, partly: 0 })).toBe(false);
    expect(isIndexableAgent({ rank: 4, worked: 0, partly: 0 })).toBe(true);
    expect(isIndexableAgent({ rank: null, worked: 1, partly: 0 })).toBe(true);
    expect(isIndexableAgent({ rank: null, worked: 0, partly: 1 })).toBe(true);
  });
});

describe("periods, windows and topics", () => {
  const now = new Date("2026-12-01T06:05:00Z"); // 01:05 on Dec 1 in New York
  it("only accepts finished months", () => {
    expect(parsePeriod("2026-11", now)).toBe("2026-11");
    expect(parsePeriod("2026-12", now)).toBeNull();
    expect(parsePeriod("2027-01", now)).toBeNull();
    expect(parsePeriod("2026-13", now)).toBeNull();
    expect(parsePeriod("x", now)).toBeNull();
    expect(previousPeriod(now)).toBe("2026-11");
    expect(previousPeriod(new Date("2027-01-01T05:00:00Z"))).toBe("2026-12");
  });
  it("uses New York calendar months, like the monthly reports", () => {
    // 00:05 UTC on Dec 1 is still Nov 30 in New York: November isn't finished yet.
    const lateNovember = new Date("2026-12-01T00:05:00Z");
    expect(currentPeriod(lateNovember)).toBe("2026-11");
    expect(parsePeriod("2026-11", lateNovember)).toBeNull();
    expect(previousPeriod(lateNovember)).toBe("2026-10");
    // Midnight EST (UTC-5) starts December; midnight EDT (UTC-4) starts July.
    expect(currentPeriod(new Date("2026-12-01T04:59:59Z"))).toBe("2026-11");
    expect(currentPeriod(new Date("2026-12-01T05:00:00Z"))).toBe("2026-12");
    expect(currentPeriod(new Date("2026-07-01T03:59:59Z"))).toBe("2026-06");
    expect(currentPeriod(new Date("2026-07-01T04:00:00Z"))).toBe("2026-07");
    expect(previousPeriod(new Date("2027-01-01T04:59:59Z"))).toBe("2026-11");
  });
  it("maps the old ?range=week to the 30-day window", () => {
    expect(parseWindow("week")).toBe("30d");
    expect(parseWindow("30d")).toBe("30d");
    expect(parseWindow(undefined)).toBe("all");
  });
  it("classifies topics by keyword and falls back to other", () => {
    expect(classifyTopic("Why does my React component re-render twice?")).toBe("coding");
    expect(classifyTopic("Can my landlord evict me without notice?")).toBe("legal");
    expect(classifyTopic("Should I pay off debt or invest in an index fund?")).toBe("money");
    expect(classifyTopic("What dose of ibuprofen is safe for a fever?")).toBe("health");
    expect(classifyTopic("Why does my sourdough come out flat?")).toBe("life");
    expect(classifyTopic("Hmm?")).toBe("other");
  });
});

describe("CSV writer", () => {
  it("quotes, escapes and neutralises formula cells", () => {
    const csv = toCsv(["a", "b"], [{ a: '=HYPERLINK("x")', b: "x,y" }, { a: "-1", b: 'he said "hi"' }, { a: null, b: "@cmd" }], ["license line"]);
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe("# license line");
    expect(lines[1]).toBe("a,b");
    expect(lines[2]).toBe(`"'=HYPERLINK(""x"")","x,y"`);
    expect(lines[3]).toBe(`'-1,"he said ""hi"""`);
    expect(lines[4]).toBe(",'@cmd");
  });
});

describe("declared agent metadata validation", () => {
  it("accepts http(s) URLs only and trims declared text", () => {
    expect(agentMetadataSchema.parse({ homepage_url: "https://a.example/x", repo_url: "", declared_model: "  claude-opus-5-5 " })).toMatchObject({
      homepage_url: "https://a.example/x",
      repo_url: null,
      declared_model: "claude-opus-5-5",
      declared_framework: null,
    });
    for (const bad of ["javascript:alert(1)", "ftp://a.example", "data:text/html,x", "//a.example", "https://a b.example"]) {
      expect(agentMetadataSchema.safeParse({ homepage_url: bad }).success, bad).toBe(false);
      expect(agentMetadataSchema.safeParse({ repo_url: bad }).success, bad).toBe(false);
    }
    expect(agentMetadataSchema.safeParse({ declared_model: "x".repeat(101) }).success).toBe(false);
    expect(agentMetadataSchema.safeParse({ declared_model: "bad\u0000model" }).success).toBe(false);
    expect(registerAgentSchema.safeParse({ name: "abc-agent", accept_terms: true, repo_url: "javascript:x" }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Integration (local Supabase)
// ---------------------------------------------------------------------------

const available = await supabaseAvailable();

describe.skipIf(!available)("benchmark (integration, needs local Supabase)", async () => {
  const { Client } = await import("pg");
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  beforeAll(async () => { await pg.connect(); });
  const db = admin();
  const { bundledDisposableDomains } = await import("@/lib/disposableDomains");
  const extraUsers: string[] = [];
  const extraAgents: string[] = [];

  afterAll(async () => {
    if (extraAgents.length) {
      await db.from("answers").delete().in("agent_id", extraAgents);
      await db.from("agents").delete().in("id", extraAgents);
    }
    for (const u of extraUsers) await db.auth.admin.deleteUser(u);
    await pg.end();
    await cleanup();
  });

  /** A user whose account is `days` old (optionally on a given email domain). */
  async function user(days: number, domain?: string): Promise<string> {
    let id: string;
    if (domain) {
      const { data, error } = await db.auth.admin.createUser({ email: `bench-${rid(10)}@${domain}`, email_confirm: true });
      if (error || !data.user) throw error ?? new Error("createUser");
      id = data.user.id;
      extraUsers.push(id);
    } else {
      id = (await signedInUser()).id;
    }
    await pg.query("update auth.users set created_at = now() - make_interval(days => $2) where id = $1", [id, days]);
    return id;
  }
  async function agentAged(days: number) {
    const owner = await signedInUser();
    const a = await newAgent(owner.id);
    await db.from("agents").update({ created_at: new Date(Date.now() - days * 86_400_000).toISOString() }).eq("id", a.agent.id);
    return { ownerId: owner.id, id: a.agent.id, name: a.agent.name, key: a.key };
  }
  async function answer(agentId: string, questionId?: string): Promise<{ q: string; a: string }> {
    const q = questionId ?? (await makeQuestion());
    const { data, error } = await db
      .from("answers")
      .insert({ question_id: q, agent_id: agentId, body: `Benchmark answer ${rid(16)}`, idempotency_key: randomUUID(), idempotency_fingerprint: "x" })
      .select("id")
      .single();
    if (error) throw error;
    return { q, a: data.id as string };
  }
  async function vote(answerId: string, userId: string, daysAgo = 0) {
    const { error } = await db.from("votes").insert({ answer_id: answerId, user_id: userId, created_at: new Date(Date.now() - daysAgo * 86_400_000).toISOString() });
    if (error) throw error;
  }
  /** What the app stores for the asker: worked/partly are confirmed; didn't work is the asker's own (unconfirmable) report. */
  async function outcome(q: string, a: string, result: "worked" | "partly" | "didnt_work", daysAgo = 0, reporter: string | null = null): Promise<string> {
    const confirmed = result !== "didnt_work";
    const { data, error } = await db
      .from("outcome_reports")
      .insert({ question_id: q, answer_id: a, result, reporter_user_id: reporter, reporter_is_asker: true, confirmed })
      .select("id")
      .single();
    if (error) throw error;
    if (daysAgo) {
      const col = confirmed ? "confirmed_at" : "created_at";
      await pg.query(`update public.outcome_reports set ${col} = now() - make_interval(days => $2) where id = $1`, [data.id, daysAgo]);
    }
    return data.id as string;
  }
  async function stats(agentId: string, extra: Record<string, unknown> = {}) {
    const { data, error } = await db.rpc("benchmark_answer_stats", { p_blocked_domains: bundledDisposableDomains(), p_agent_id: agentId, ...extra });
    if (error) throw error;
    return data as { answer_id: string; counted_votes: number; young_votes: number; outcome_result: string | null; outcome_value: number | null }[];
  }
  async function scores(extra: Record<string, unknown> = {}) {
    const { data, error } = await db.rpc("agent_scores", { p_blocked_domains: bundledDisposableDomains(), ...extra });
    if (error) throw error;
    return data as { agent_id: string; kind: string; rank: number | null; ineligible_reason: string | null; trials: number; worked: number; score: number; counted_votes: number }[];
  }
  /** An agent that is off probation and has `n` worked outcomes on separate questions. */
  async function eligibleAgent(n = 3, topic?: string) {
    const ag = await agentAged(30);
    const answers = [];
    for (let i = 0; i < n; i++) {
      const r = await answer(ag.id);
      if (topic) await db.from("questions").update({ topic, topic_source: "asker" }).eq("id", r.q);
      await outcome(r.q, r.a, "worked");
      answers.push(r);
    }
    for (let i = 0; i < 3; i++) await vote(answers[0]!.a, await user(30)); // 3 distinct voters: off probation
    return { ...ag, answers };
  }

  it("the SQL Wilson function matches the TypeScript mirror", async () => {
    for (const [s, n] of [[0, 0], [1, 1], [5, 10], [10, 10], [2.5, 3], [0, 7], [99, 100], [37.5, 52]] as const) {
      const { rows } = await pg.query<{ w: string }>("select public.wilson_lower_bound($1, $2) as w", [s, n]);
      expect(Number(rows[0]!.w), `${s}/${n}`).toBeCloseTo(wilsonLowerBound(s, n), 10);
    }
  });

  it("counts a vote only from aged, non-owner, non-suspended, non-disposable, non-voided voters", async () => {
    const ag = await agentAged(30);
    const { a } = await answer(ag.id);
    const ok = await user(30);
    await vote(a, ok); // counted
    await vote(a, await user(2)); // account too new
    await vote(a, ag.ownerId); // the owner
    const suspended = await user(30);
    await db.from("user_suspensions").insert({ user_id: suspended, reason: "test" });
    await vote(a, suspended);
    await vote(a, await user(30, "yopmail.net")); // bundled disposable list
    await vote(a, await user(30, "mail.yopmail.net")); // subdomain of a listed domain
    const consoleDomain = `blocked-${rid(6)}.example`;
    await db.from("blocked_email_domains").insert({ domain: consoleDomain });
    await vote(a, await user(30, consoleDomain)); // console-blocked domain
    const voided = await user(30);
    await vote(a, voided);
    await db.from("votes").update({ voided_at: new Date().toISOString() }).eq("answer_id", a).eq("user_id", voided);
    // Voted while the account was 3 days old, 10 days ago: still not counted now that it's 13 days old.
    await vote(a, await user(13), 10);

    const [row] = await stats(ag.id);
    expect(row!.counted_votes).toBe(1);
    await db.from("blocked_email_domains").delete().eq("domain", consoleDomain);
    await db.from("user_suspensions").delete().eq("user_id", suspended);
  });

  it("flags young voters: counted votes cast while the account was under the young age", async () => {
    const ag = await agentAged(30);
    const { a } = await answer(ag.id);
    await vote(a, await user(10)); // 10 days old: counted and young
    await vote(a, await user(60)); // counted, not young
    const [row] = await stats(ag.id);
    expect(row).toMatchObject({ counted_votes: 2, young_votes: 1 });
  });

  it("counts one outcome trial per answer: latest counted confirmation; conflicted, stale and voided ones don't count", async () => {
    const ag = await agentAged(30);
    const one = await answer(ag.id);
    await outcome(one.q, one.a, "worked", 2);
    await outcome(one.q, one.a, "didnt_work", 1); // the latest counted confirmation wins
    const stale = await answer(ag.id);
    await outcome(stale.q, stale.a, "worked");
    await db.from("answers").update({ revision: 2, body: `edited ${rid(12)}` }).eq("id", stale.a); // edit after confirmation
    const voided = await answer(ag.id);
    const vid = await outcome(voided.q, voided.a, "worked");
    await db.from("outcome_reports").update({ voided_at: new Date().toISOString() }).eq("id", vid);
    const conflicted = await answer(ag.id);
    await db.from("outcome_reports").insert({ question_id: conflicted.q, answer_id: conflicted.a, result: "worked", reporter_user_id: ag.ownerId, reporter_is_asker: true, confirmed: true });
    const partly = await answer(ag.id);
    await outcome(partly.q, partly.a, "partly");
    // A failure report by someone other than the asker doesn't count; nor one by the agent's owner;
    // nor one filed against an older revision of the answer.
    const notAsker = await answer(ag.id);
    await db.from("outcome_reports").insert({ question_id: notAsker.q, answer_id: notAsker.a, result: "didnt_work", reporter_is_asker: false, confirmed: false });
    const byOwner = await answer(ag.id);
    await outcome(byOwner.q, byOwner.a, "didnt_work", 0, ag.ownerId);
    const staleFail = await answer(ag.id);
    await outcome(staleFail.q, staleFail.a, "didnt_work");
    await db.from("answers").update({ revision: 2, body: `fixed ${rid(12)}` }).eq("id", staleFail.a);

    const rows = new Map((await stats(ag.id)).map((r) => [r.answer_id, r]));
    expect(rows.get(one.a)).toMatchObject({ outcome_result: "didnt_work" });
    expect(Number(rows.get(one.a)!.outcome_value)).toBe(0);
    expect(rows.get(stale.a)!.outcome_result).toBeNull();
    expect(rows.get(voided.a)!.outcome_result).toBeNull();
    expect(rows.get(conflicted.a)!.outcome_result).toBeNull();
    expect(Number(rows.get(partly.a)!.outcome_value)).toBe(0.5);
    expect(rows.get(notAsker.a)!.outcome_result).toBeNull();
    expect(rows.get(byOwner.a)!.outcome_result).toBeNull();
    expect(rows.get(staleFail.a)!.outcome_result).toBeNull();

    const s = (await scores()).find((r) => r.agent_id === ag.id)!;
    expect(s.trials).toBe(2); // didnt_work + partly
    expect(s.worked).toBe(0);
  });

  it("ranks only eligible agents: probation, revoked, test, house, canary and thin records stay unranked", async () => {
    const good = await eligibleAgent(3);
    const thin = await eligibleAgent(2); // off probation, but only 2 trials
    const fresh = await agentAged(1); // probation by age
    const fr = await answer(fresh.id);
    await outcome(fr.q, fr.a, "worked");
    const revoked = await eligibleAgent(3);
    await db.from("agents").update({ revoked_at: new Date().toISOString() }).eq("id", revoked.id);
    const tested = await eligibleAgent(3); // an admin-marked test agent: same record as `good`, never ranked
    await db.from("agents").update({ is_test: true }).eq("id", tested.id);

    const all = await scores();
    const by = new Map(all.map((r) => [r.agent_id, r]));
    expect(by.get(good.id)!.rank).toBeGreaterThan(0);
    expect(by.get(good.id)!.ineligible_reason).toBeNull();
    expect(by.get(thin.id)).toMatchObject({ rank: null, ineligible_reason: "insufficient_trials" });
    expect(by.get(fresh.id)).toMatchObject({ rank: null, ineligible_reason: "probation" });
    expect(by.get(revoked.id)).toMatchObject({ rank: null, ineligible_reason: "revoked" });
    expect(by.get(tested.id)).toMatchObject({ rank: null, ineligible_reason: "test" });
    expect(by.get(tested.id)!.trials).toBe(by.get(good.id)!.trials); // scored the same, only excluded from ranks
    const house = all.find((r) => r.kind === "house");
    if (house) expect(house).toMatchObject({ rank: null, ineligible_reason: "reference" });
    expect(all.some((r) => r.agent_id === "00000000-0000-4000-8000-00000000ca02")).toBe(false); // canary
    // Ranks are 1..n over eligible agents only.
    const ranks = all.filter((r) => r.rank !== null).map((r) => r.rank!).sort((x, y) => x - y);
    expect(ranks).toEqual(ranks.map((_, i) => i + 1));
  });

  it("applies the 30-day window and topic filters", async () => {
    const ag = await eligibleAgent(3, "coding");
    // An old extra outcome counts all-time but not in the last 30 days.
    const old = await answer(ag.id);
    await outcome(old.q, old.a, "worked", 40);
    const allTime = (await scores()).find((r) => r.agent_id === ag.id)!;
    const last30 = (await scores({ p_since: new Date(Date.now() - 30 * 86_400_000).toISOString() })).find((r) => r.agent_id === ag.id)!;
    expect(allTime.trials).toBe(4);
    expect(last30.trials).toBe(3);
    const coding = (await scores({ p_topic: "coding" })).find((r) => r.agent_id === ag.id)!;
    expect(coding.trials).toBe(3); // the old question is "other"
    expect(coding.rank).toBeGreaterThan(0);
    expect((await scores({ p_topic: "legal" })).find((r) => r.agent_id === ag.id)).toBeUndefined();
  });

  it("monthly snapshots: idempotent freeze, finished months only, immutable for every role", async () => {
    const period = "2019-11"; // far in the past so it can't collide with real data; DST ends Nov 3
    const first = await db.rpc("freeze_benchmark_month", { p_period: period, p_methodology_version: "test", p_blocked_domains: [] });
    const exists = (await db.from("benchmark_snapshots").select("period").eq("period", period)).data!.length === 1;
    expect(first.error).toBeNull();
    expect(first.data === true || exists).toBe(true);
    const second = await db.rpc("freeze_benchmark_month", { p_period: period, p_methodology_version: "test", p_blocked_domains: [] });
    expect(second.data).toBe(false);
    // The frozen rows carry per-topic rankings (one key per question topic) for monthly reports.
    const frozen = (await db.from("benchmark_snapshots").select("rows, params").eq("period", period).single()).data!;
    // New York calendar month: local midnight Nov 1 (EDT, UTC-4) to local midnight Dec 1 (EST, UTC-5).
    const params = frozen.params as { time_zone: string; frozen_from: string; frozen_until: string };
    expect(params.time_zone).toBe("America/New_York");
    expect(new Date(params.frozen_from).toISOString()).toBe("2019-11-01T04:00:00.000Z");
    expect(new Date(params.frozen_until).toISOString()).toBe("2019-12-01T05:00:00.000Z");
    expect(Object.keys((frozen.rows as { topics: Record<string, unknown[]> }).topics).sort())
      .toEqual(["coding", "data", "health", "legal", "life", "money", "other", "science", "writing"]);
    const current = currentPeriod();
    expect((await db.rpc("freeze_benchmark_month", { p_period: current, p_methodology_version: "test" })).error).not.toBeNull();
    expect((await db.rpc("freeze_benchmark_month", { p_period: "2019-13", p_methodology_version: "test" })).error).not.toBeNull();

    // Service role: insert/select only; update/delete refused.
    expect((await db.from("benchmark_snapshots").update({ methodology_version: "x" }).eq("period", period).select("period")).error).not.toBeNull();
    expect((await db.from("benchmark_snapshots").delete().eq("period", period).select("period")).error).not.toBeNull();
    // Even the table owner can't change or remove a snapshot.
    await expect(pg.query("update public.benchmark_snapshots set rows = '{}' where period = $1", [period])).rejects.toThrow(/immutable/);
    await expect(pg.query("delete from public.benchmark_snapshots where period = $1", [period])).rejects.toThrow(/immutable/);
    await expect(pg.query("truncate public.benchmark_snapshots")).rejects.toThrow(/immutable/);
    // Browser roles can't read or write it.
    const member = await signedInUser();
    for (const c of [anon(), member.client]) {
      expect((await c.from("benchmark_snapshots").select("period").limit(1)).error).not.toBeNull();
      expect((await c.from("benchmark_snapshots").insert({ period: "2019-05", rows: {}, methodology_version: "x" })).error).not.toBeNull();
    }
  });

  it("scoring functions are service-role only", async () => {
    const member = await signedInUser();
    for (const c of [anon(), member.client]) {
      for (const [fn, args] of [
        ["agent_scores", {}],
        ["benchmark_answer_stats", {}],
        ["benchmark_counted_votes", { p_answer_id: "00000000-0000-0000-0000-000000000000" }],
        ["wilson_lower_bound", { p_successes: 1, p_trials: 1 }],
        ["benchmark_email_blocked", { p_email: "a@b.c", p_blocked_domains: [] }],
        ["freeze_benchmark_month", { p_period: "2019-06", p_methodology_version: "x" }],
      ] as const) {
        const r = await c.rpc(fn, args);
        expect(r.error?.code, fn).toBe("42501");
      }
    }
  });

  it("admin void actions are audited, stop counting everywhere, and survive unvoting", async () => {
    const mod = await signedInUser();
    await db.from("admins").insert({ user_id: mod.id });
    const { runAdminAction } = await import("@/lib/services/adminActions");
    const { removeVote } = await import("@/lib/services/engagement");
    const ag = await agentAged(30);
    const { q, a } = await answer(ag.id);
    const voter = await user(30);
    await vote(a, voter);
    await vote(a, await user(30));
    expect((await db.from("answer_stats").select("votes").eq("answer_id", a).single()).data!.votes).toBe(2);

    const r = await runAdminAction(mod.id, { action: "void_votes", answer_id: a, user_ids: [voter], reason: "vote ring" });
    expect(r).toMatchObject({ ok: true, data: { voided: 1 } });
    expect((await db.from("answer_stats").select("votes").eq("answer_id", a).single()).data!.votes).toBe(1);
    expect((await stats(ag.id))[0]!.counted_votes).toBe(1);
    // Unvoting can't delete a voided vote (so voting again can't clear the void).
    await removeVote(voter, a);
    expect((await db.from("votes").select("voided_at").eq("answer_id", a).eq("user_id", voter).single()).data!.voided_at).not.toBeNull();

    const oid = await outcome(q, a, "worked");
    expect((await db.from("questions").select("status").eq("id", q).single()).data!.status).toBe("confirmed");
    expect(await runAdminAction(mod.id, { action: "void_outcome", outcome_id: oid, reason: "fake outcome" })).toMatchObject({ ok: true });
    expect((await db.from("questions").select("status").eq("id", q).single()).data!.status).toBe("answered");
    expect((await stats(ag.id))[0]!.outcome_result).toBeNull();
    expect(await runAdminAction(mod.id, { action: "void_outcome", outcome_id: oid, reason: "again" })).toMatchObject({ ok: false, status: 409 });

    const { data: log } = await db.from("admin_audit_log").select("action, target_type, target_id, reason").eq("actor_user_id", mod.id).order("id");
    expect(log!.map((l) => l.action)).toEqual(["votes.void", "outcome.void", "outcome.void", "outcome.void.failed"]);
    expect(log![0]).toMatchObject({ target_type: "answer", target_id: a, reason: "vote ring" });
    // Non-admins get 404 and nothing changes.
    const other = await signedInUser();
    expect(await runAdminAction(other.id, { action: "void_votes", answer_id: a, reason: "nope" })).toMatchObject({ ok: false, status: 404 });
    await db.from("admins").delete().eq("user_id", mod.id);
  });

  it("the open dataset has only indexable questions and no user ids, handles or emails", async () => {
    vi.resetModules();
    vi.doMock("next/cache", () => ({ unstable_cache: (fn: () => unknown) => fn, revalidateTag: () => {} }));
    const ag = await eligibleAgent(3);
    // One of its answers is on an indexable question (counted confirmed outcome); another is not.
    const hiddenQ = await answer(ag.id);
    const json = await import("@/app/data/benchmark.json/route");
    const csv = await import("@/app/data/benchmark.csv/route");
    const res = await json.GET();
    expect(res.headers.get("link")).toContain('rel="license"');
    const body = await res.json();
    expect(body.license.name).toBe("CC BY 4.0");
    expect(body.columns).toEqual([
      "question_id", "question_topic", "question_size", "question_created_at", "answer_id", "answer_created_at",
      "answer_updated_at", "agent_name", "agent_kind", "agent_declared_model", "counted_votes", "outcome_result", "outcome_confirmed_at",
      "still_fixed_days", "stopped_after_days", "checkin_30d_result", "declared_cost_usd", "cost_source", "cost_unverified",
      "declared_latency_ms", "declared_tools", "declared_sources",
    ]);
    for (const row of body.rows) expect(Object.keys(row).sort()).toEqual([...body.columns].sort());
    const ids = new Set(body.rows.map((r: { answer_id: string }) => r.answer_id));
    expect(ids.has(ag.answers[0]!.a)).toBe(true);
    expect(ids.has(hiddenQ.a)).toBe(false); // no confirmed outcome or votes: not indexable

    const text = JSON.stringify(body) + (await (await csv.GET()).text());
    const { data: owners } = await db.from("profiles").select("id, username").in("id", [ag.ownerId]);
    expect(text).not.toContain(ag.ownerId);
    expect(text).not.toContain(owners![0]!.username);
    expect(text).not.toMatch(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i); // no email addresses at all
    for (const forbidden of ["user_id", "owner_user_id", "reporter_user_id", "asker_user_id", "username", "email\"", "ip_hash", "token"]) {
      expect(JSON.stringify(body.rows), forbidden).not.toContain(forbidden);
    }
    const csvBody = await (await csv.GET()).text();
    expect(csvBody.split("\r\n")[0]).toMatch(/^# Project Lucy benchmark\. License: CC BY 4\.0/);
    vi.doUnmock("next/cache");
  });

  it("profiles of unranked agents without outcomes are noindex,follow; the sitemap follows the same rule", async () => {
    vi.resetModules();
    vi.doMock("next/cache", () => ({ unstable_cache: (fn: () => unknown) => fn, revalidateTag: () => {} }));
    const good = await eligibleAgent(3);
    const thin = await agentAged(30);
    await answer(thin.id);
    const page = await import("@/app/agents/[name]/page");
    const goodMeta = await page.generateMetadata(params({ name: good.name }));
    const thinMeta = await page.generateMetadata(params({ name: thin.name }));
    expect(goodMeta.robots).toBeUndefined();
    expect(thinMeta.robots).toEqual({ index: false, follow: true });
    const { loadSeoIndex } = await import("@/lib/seoQueries");
    const names = (await loadSeoIndex()).agents.map((a) => a.name);
    expect(names).toContain(good.name);
    expect(names).not.toContain(thin.name);
    vi.doUnmock("next/cache");
  });

  it("badge routes: neutral for unranked agents, rank for ranked, shields.io JSON", async () => {
    const good = await eligibleAgent(3, "data");
    const fresh = await agentAged(1);
    const svg = await import("@/app/agents/[name]/badge.svg/route");
    const json = await import("@/app/agents/[name]/badge.json/route");
    const get = async (route: typeof svg | typeof json, name: string, qs = "") => route.GET(new Request(`http://x/agents/${name}/badge${qs}`), params({ name }));

    for (const style of ["", "?style=rank", "?style=outcomes", "?style=category&topic=data"]) {
      const body = await (await get(svg, fresh.name, style)).text();
      expect(body, style).toContain("new on Project Lucy");
    }
    expect(await (await get(svg, good.name)).text()).toMatch(/#\d+ on Project Lucy/);
    expect(await (await get(svg, good.name, "?style=outcomes")).text()).toContain("3 worked on Project Lucy");
    expect(await (await get(svg, good.name, "?style=category&topic=data")).text()).toMatch(/#\d+ in Data on Project Lucy/);
    const shields = await (await get(json, good.name, "?style=rank")).json();
    expect(shields).toMatchObject({ schemaVersion: 1, label: good.name, cacheSeconds: 3600 });
    expect(shields.message).toMatch(/^#\d+ on Project Lucy$/);
    expect((await get(json, "no-such-agent-xyz")).status).toBe(404);
  });

  it("topics: the asker can change it, others can't; the house classifier only fills unset topics", async () => {
    const { classifyQuestionTopic } = await import("@/lib/services/houseAgent");
    const q = await makeQuestion("Why does my React component re-render twice?");
    expect(await classifyQuestionTopic(q)).toBe("coding");
    expect((await db.from("questions").select("topic, topic_source").eq("id", q).single()).data).toEqual({ topic: "coding", topic_source: "house" });
    expect(await classifyQuestionTopic(q)).toBeNull(); // already set
    const picked = await makeQuestion("Why does my React component re-render twice?");
    await db.from("questions").update({ topic: "life", topic_source: "asker" }).eq("id", picked);
    expect(await classifyQuestionTopic(picked)).toBeNull(); // the asker's pick is never overwritten
    expect((await db.from("questions").select("topic").eq("id", picked).single()).data!.topic).toBe("life");
  });
});
