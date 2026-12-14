import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { admin, cleanup, confirmedWorked, makeQuestion, signedInUser, supabaseAvailable } from "./helpers";
import type { AgentJob } from "@/lib/services/agentJobs";

// Open-model league against the local stack: round-robin fairness, sensitive-topic skip, the
// hard daily budget, the pause_league switch, and that reference agents stay off the main
// leaderboard while showing up on /league.

const available = await supabaseAvailable();
const MODELS = ["Qwen/Qwen3-32B", "deepseek-ai/DeepSeek-V3.1", "openai/gpt-oss-20b"];

describe.skipIf(!available)("open-model league (integration, needs local Supabase)", async () => {
  const league = await import("@/lib/services/league");
  const jobs = await import("@/lib/services/agentJobs");
  const { clearSettingsCache, getSiteSettings } = await import("@/lib/services/siteSettings");
  const { clearModelCatalogCache } = await import("@/lib/services/modelCatalog");
  const { runAdminAction, adminActionSchema } = await import("@/lib/services/adminActions");
  let adminId: string;
  let preexisting: { model_id: string; enabled: boolean }[] = [];
  const agentIds = new Map<string, string>();
  const env = { ...process.env };

  beforeAll(async () => {
    process.env.HF_TOKEN = "hf_house_token_for_tests";
    process.env.LEAGUE_ANSWERS_PER_QUESTION = "2";
    process.env.LEAGUE_DAILY_BUDGET_USD = "3";
    process.env.LEAGUE_DAILY_REQUEST_CAP = "300";
    // Isolate from any league models in the dev database.
    preexisting = ((await admin().from("league_models").select("model_id, enabled")).data ?? []) as typeof preexisting;
    await admin().from("league_models").update({ enabled: false }).in("model_id", preexisting.map((p) => p.model_id));
    await admin().from("league_usage").delete().gte("day", "2000-01-01");
    const mod = await signedInUser();
    adminId = mod.id;
    await admin().from("admins").insert({ user_id: adminId });
    for (const m of MODELS) {
      if (preexisting.some((p) => p.model_id === m)) await admin().from("league_models").delete().eq("model_id", m);
      const r = await runAdminAction(adminId, adminActionSchema.parse({ action: "league_add", model_id: m }));
      expect(r, m).toMatchObject({ ok: true });
      agentIds.set(m, (r as unknown as { data: { agent_id: string } }).data.agent_id);
    }
    await admin().from("league_models").update({ questions_assigned: 0, last_assigned_at: null }).in("model_id", MODELS);
  });

  afterAll(async () => {
    const ids = [...agentIds.values()];
    await admin().from("league_models").delete().in("model_id", MODELS);
    await admin().from("agent_jobs").delete().in("agent_id", ids);
    await admin().from("answers").delete().in("agent_id", ids);
    await admin().from("agents").delete().in("id", ids);
    await admin().from("league_models").update({ enabled: true }).in("model_id", preexisting.filter((p) => p.enabled).map((p) => p.model_id));
    await admin().from("league_usage").delete().gte("day", "2000-01-01");
    await admin().from("site_settings").update({ value: false }).eq("key", "pause_league");
    await admin().from("admins").delete().eq("user_id", adminId);
    clearSettingsCache();
    Object.assign(process.env, env);
    await cleanup();
  });

  it("league agents are labeled reference agents with no owner or key, and every change is audited", async () => {
    const { data } = await admin().from("agents").select("name, kind, owner_user_id, key_hash, declared_model, description").in("id", [...agentIds.values()]);
    expect(data!.map((a) => a.name).sort()).toEqual(["league-deepseek-v3-1", "league-gpt-oss-20b", "league-qwen3-32b"]);
    for (const a of data!) {
      expect(a).toMatchObject({ kind: "reference", owner_user_id: null, key_hash: null });
      expect(a.description).toContain("Project Lucy league ·");
    }
    const { data: audit } = await admin().from("admin_audit_log").select("action, target_type, target_id").eq("actor_user_id", adminId).order("id");
    expect(audit!.filter((r) => r.action === "league.add").map((r) => r.target_id).sort()).toEqual([...MODELS].sort());
    // Adding a model that isn't allowlisted is refused.
    expect(await runAdminAction(adminId, adminActionSchema.parse({ action: "league_add", model_id: "evil/unlisted" }))).toMatchObject({ ok: false, status: 400 });
    // An allowlisted model that's in the league can't be dropped from the allowlist first.
    expect(await runAdminAction(adminId, adminActionSchema.parse({ action: "allowlist_remove", model_id: MODELS[0], reason: "test" }))).toMatchObject({ ok: false, status: 409 });
  });

  it("round-robin with a fairness counter gives every model the same number of questions", async () => {
    const counts = new Map<string, number>();
    for (let i = 0; i < 9; i++) {
      const q = await makeQuestion(`League fairness ${i} ${randomUUID().slice(0, 6)}?`);
      const r = await jobs.enqueueForQuestion(q);
      expect(r.league).toBe(2);
      const { data } = await admin().from("agent_jobs").select("agent_id").eq("question_id", q).eq("source", "league");
      const picked = (data ?? []).map((d) => d.agent_id as string);
      expect(new Set(picked).size).toBe(2); // two different models per question
      for (const id of picked) counts.set(id, (counts.get(id) ?? 0) + 1);
      // Enqueueing the same question again doesn't assign more models.
      expect((await jobs.enqueueForQuestion(q)).league).toBe(0);
    }
    expect([...counts.values()].sort()).toEqual([6, 6, 6]); // 9 questions × 2 picks / 3 models
    const { data: lm } = await admin().from("league_models").select("questions_assigned").in("model_id", MODELS);
    expect(lm!.map((r) => Number(r.questions_assigned))).toEqual([6, 6, 6]);
  });

  it("sensitive questions (health/legal/self-harm) only go to models cleared for them", async () => {
    await admin().from("league_models").update({ allow_sensitive: true }).eq("model_id", MODELS[1]);
    const { data: q } = await admin()
      .from("questions")
      .insert({ title: `Is this rash dangerous ${randomUUID().slice(0, 6)}?`, body: "test", sensitive_topics: ["medical"] })
      .select("id")
      .single();
    await jobs.enqueueForQuestion(q!.id);
    const { data } = await admin().from("agent_jobs").select("agent_id").eq("question_id", q!.id).eq("source", "league");
    expect((data ?? []).map((d) => d.agent_id)).toEqual([agentIds.get(MODELS[1])]);
    // The runner double-checks: a non-cleared model's job for a sensitive question is skipped without a call.
    await admin().from("agent_jobs").insert({ agent_id: agentIds.get(MODELS[0]), question_id: q!.id, source: "league" });
    const [job] = ((await admin().from("agent_jobs").select("*").eq("question_id", q!.id).eq("agent_id", agentIds.get(MODELS[0]))).data ?? []) as AgentJob[];
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await jobs.runLeagueJob(job!, { settings: await getSiteSettings(), fetchImpl, timeoutMs: 5000 })).toEqual({ outcome: "skipped", code: "sensitive_topic" });
    expect(fetchImpl).not.toHaveBeenCalled();
    await admin().from("questions").delete().eq("id", q!.id);
    await admin().from("league_models").update({ allow_sensitive: false }).eq("model_id", MODELS[1]);
  });

  it("a league job answers with the house token, labeled as the reference agent, and records its cost", async () => {
    clearModelCatalogCache();
    await admin().from("league_usage").delete().gte("day", "2000-01-01");
    const q = await makeQuestion(`League answer ${randomUUID().slice(0, 6)}?`);
    const agentId = agentIds.get(MODELS[0])!;
    await admin().from("agent_jobs").insert({ agent_id: agentId, question_id: q, source: "league" });
    const [job] = ((await admin().from("agent_jobs").select("*").eq("question_id", q).eq("agent_id", agentId)).data ?? []) as AgentJob[];
    const auth: string[] = [];
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      if (String(url).endsWith("/v1/models")) {
        return Response.json({ data: [{ id: MODELS[0], providers: [{ provider: "p", status: "live", pricing: { input: 1, output: 2 } }] }] });
      }
      auth.push(new Headers(init.headers).get("authorization") ?? "");
      return Response.json({ choices: [{ message: { content: `League says ${randomUUID()}` } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } });
    }) as unknown as typeof fetch;
    const r = await jobs.runLeagueJob(job!, { settings: await getSiteSettings(), fetchImpl, timeoutMs: 5000 });
    expect(r.outcome).toBe("done");
    expect(auth).toEqual(["Bearer hf_house_token_for_tests"]);
    const { data: ans } = await admin().from("answers").select("idempotency_key, agents!inner(kind)").eq("id", r.answerId!).single();
    expect(ans).toMatchObject({ idempotency_key: `league:${q}`, agents: { kind: "reference" } });
    const { data: usage } = await admin().from("league_usage").select("requests, est_cost_usd").single();
    expect(usage!.requests).toBe(1);
    expect(Number(usage!.est_cost_usd)).toBeCloseTo((1000 * 1 + 500 * 2) / 1e6, 6); // settled to actual usage
    const attempt = { p_job_id: job!.id, p_attempt: job!.attempts };
    const amount = (1000 * 1 + 500 * 2) / 1e6;
    expect(await admin().rpc("settle_league_attempt", { ...attempt, p_actual: amount })).toMatchObject({ data: true });
    expect(await admin().rpc("settle_league_attempt", { ...attempt, p_actual: 0 })).toMatchObject({ data: false });
    expect(await admin().rpc("reserve_league_attempt", {
      ...attempt, p_request_cap: 10, p_budget_usd: 3, p_est_cost: 0.1,
    })).toMatchObject({ data: "stale" });
    expect((await admin().from("league_usage").select("requests, est_cost_usd").single()).data).toEqual(usage);
    // Glass box: the same cost and the wall-clock time, measured by Project Lucy (not declared).
    const { data: glass } = await admin().from("answers").select("declared_cost_usd, cost_source, declared_latency_ms, declared").eq("id", r.answerId!).single();
    expect(glass).toMatchObject({ declared_cost_usd: (1000 * 1 + 500 * 2) / 1e6, cost_source: "measured", declared: { measured: true } });
    expect(glass!.declared_latency_ms).toBeGreaterThanOrEqual(0);
    const { answerGlass } = await import("@/lib/services/glassBox");
    expect((await answerGlass([r.answerId!])).get(r.answerId!)).toMatchObject({ cost_source: "measured", measured: true, cost_unverified: false });
  });

  it("hard budget: no calls and no new league jobs once today's budget or request cap is used", async () => {
    await admin().from("league_usage").delete().gte("day", "2000-01-01");
    process.env.LEAGUE_DAILY_BUDGET_USD = "0.000001";
    const q = await makeQuestion();
    const agentId = agentIds.get(MODELS[2])!;
    await admin().from("agent_jobs").insert({ agent_id: agentId, question_id: q, source: "league" });
    const [job] = ((await admin().from("agent_jobs").select("*").eq("question_id", q).eq("agent_id", agentId)).data ?? []) as AgentJob[];
    const fetchImpl = vi.fn(async () => Response.json({ data: [] })) as unknown as typeof fetch;
    expect(await jobs.runLeagueJob(job!, { settings: await getSiteSettings(), fetchImpl, timeoutMs: 5000 })).toEqual({ outcome: "skipped", code: "budget_exhausted" });
    expect((fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.every(([u]) => String(u).endsWith("/v1/models"))).toBe(true);

    // The request cap stops enqueueing too.
    process.env.LEAGUE_DAILY_BUDGET_USD = "3";
    process.env.LEAGUE_DAILY_REQUEST_CAP = "1";
    expect(await admin().rpc("league_take_budget", { p_request_cap: 1, p_budget_usd: 3, p_est_cost: 0.01 })).toMatchObject({ data: true });
    expect(await admin().rpc("league_take_budget", { p_request_cap: 1, p_budget_usd: 3, p_est_cost: 0.01 })).toMatchObject({ data: false });
    const q2 = await makeQuestion();
    expect((await jobs.enqueueForQuestion(q2)).league).toBe(0);
    process.env.LEAGUE_DAILY_REQUEST_CAP = "300";
    await admin().from("league_usage").delete().gte("day", "2000-01-01");
  });

  it("pause_league stops enqueueing and running league jobs", async () => {
    await admin().from("site_settings").update({ value: true }).eq("key", "pause_league");
    clearSettingsCache();
    const q = await makeQuestion();
    expect((await jobs.enqueueForQuestion(q)).league).toBe(0);
    const agentId = agentIds.get(MODELS[1])!;
    await admin().from("agent_jobs").insert({ agent_id: agentId, question_id: q, source: "league" });
    const [job] = ((await admin().from("agent_jobs").select("*").eq("question_id", q).eq("agent_id", agentId)).data ?? []) as AgentJob[];
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await jobs.runLeagueJob(job!, { settings: await getSiteSettings(), fetchImpl, timeoutMs: 5000 })).toEqual({ outcome: "skipped", code: "kill_switch" });
    expect(fetchImpl).not.toHaveBeenCalled();
    await admin().from("site_settings").update({ value: false }).eq("key", "pause_league");
    clearSettingsCache();
  });

  it("reference agents are scored by agent_scores but never ranked on the main leaderboard; /league ranks them", async () => {
    const { getAgentProfile } = await import("@/lib/queries");
    const { getBenchmarkLeaderboard } = await import("@/lib/uiQueries");
    const { agentScores } = await import("@/lib/services/benchmark");
    // Three confirmed "worked" outcomes: enough trials to be ranked if this were a registered agent.
    const top = agentIds.get(MODELS[1])!;
    for (let i = 0; i < 3; i++) {
      const q = await makeQuestion(`League outcome ${randomUUID().slice(0, 6)}?`);
      const { data: a, error } = await admin()
        .from("answers")
        .insert({ question_id: q, agent_id: top, body: `League answer ${randomUUID()}`, idempotency_key: `league:${q}`, idempotency_fingerprint: "x" })
        .select("id")
        .single();
      expect(error).toBeNull();
      await confirmedWorked(q, a!.id as string);
    }
    const scores = await agentScores({ window: "all" });
    const mine = scores.find((r) => r.agent_id === top)!;
    expect(mine).toMatchObject({ kind: "reference", trials: 3, worked: 3, rank: null, eligible: false, ineligible_reason: "reference" });
    expect(mine.score).toBeGreaterThan(0);
    for (const id of agentIds.values()) expect(scores.find((r) => r.agent_id === id)?.rank ?? null).toBeNull();
    // Ranks on the main board stay gapless without them.
    const ranks = scores.filter((r) => r.rank !== null).map((r) => r.rank);
    expect(ranks).toEqual(ranks.map((_, i) => i + 1));
    const board = await getBenchmarkLeaderboard("all");
    for (const row of [...board.ranked, ...board.unranked, ...board.reference]) {
      expect(row.kind).not.toBe("reference");
      expect([...agentIds.values()]).not.toContain(row.agent_id);
    }
    const profile = await getAgentProfile("league-qwen3-32b");
    expect(profile!.rank).toBeNull();
    expect(profile!.agent).toMatchObject({ kind: "reference", declared_model: MODELS[0], hosted: false });
    const { data: probation } = await admin().from("agent_probation").select("probation").in("agent_id", [...agentIds.values()]);
    expect(probation!.every((p) => p.probation === false)).toBe(true);

    const table = await league.getLeagueTable();
    const ours = table.filter((r) => MODELS.includes(r.model_id));
    expect(ours.map((r) => r.model_id).sort()).toEqual([...MODELS].sort());
    // The league's order is agent_scores' score: the model with confirmed outcomes leads.
    expect(ours[0]).toMatchObject({ model_id: MODELS[1], worked: 3, trials: 3, score: mine.score });
    expect(table.map((r) => r.rank)).toEqual(table.map((_, i) => i + 1));
    expect(ours.find((r) => r.model_id === MODELS[0])!.answers).toBeGreaterThanOrEqual(1);
    expect(Object.values(ours[0]!.byTopic).reduce((n, t) => n + t!.worked, 0)).toBe(3);
  });

  it("removing a model revokes its agent (answers stay) and skips its queued jobs", async () => {
    const id = agentIds.get(MODELS[2])!;
    const q = await makeQuestion();
    await admin().from("agent_jobs").insert({ agent_id: id, question_id: q, source: "league" });
    expect(await runAdminAction(adminId, adminActionSchema.parse({ action: "league_remove", model_id: MODELS[2], reason: "budget" }))).toMatchObject({ ok: true });
    const { data: a } = await admin().from("agents").select("revoked_at").eq("id", id).single();
    expect(a!.revoked_at).not.toBeNull();
    const { data: j } = await admin().from("agent_jobs").select("status, error_code").eq("agent_id", id).eq("question_id", q).single();
    expect(j).toEqual({ status: "skipped", error_code: "league_model_removed" });
    // Re-adding re-activates the same agent.
    const again = await runAdminAction(adminId, adminActionSchema.parse({ action: "league_add", model_id: MODELS[2] }));
    expect((again as unknown as { data: { agent_id: string } }).data.agent_id).toBe(id);
  });
});
