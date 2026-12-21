import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { admin, agentRequest, cleanup, makeQuestion, newAgent, questionAskedBy, rid, signedInUser, supabaseAvailable } from "./helpers";

// Stumpers, the Hall of Cracked and "case closed" against the local stack: the SQL rules (age,
// agents, worked vs partly, hidden/canary/removed), cracks recorded once and immutable, voiding,
// the asker's nudge and one-time reminder, the agent API, share cards and the admin wall action.

const session = vi.hoisted(() => ({ user: null as { id: string } | null, cookies: new Map<string, string>() }));
vi.mock("@/lib/supabase/server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/server")>()),
  currentUser: async () => session.user,
}));
vi.mock("next/headers", async (orig) => ({
  ...(await orig<typeof import("next/headers")>()),
  cookies: async () => ({ get: (name: string) => (session.cookies.has(name) ? { name, value: session.cookies.get(name)! } : undefined) }),
}));

const available = await supabaseAvailable();
const HOURS = 3_600_000;

describe.skipIf(!available)("stumpers (integration, needs local Supabase)", async () => {
  const stumpers = await import("@/lib/services/stumpers");
  const { runAdminAction, adminActionSchema } = await import("@/lib/services/adminActions");
  const { fileOutcome } = await import("@/lib/services/engagement");
  const { onOutcomeChanged } = await import("@/lib/services/hooks");
  const db = admin();
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  const agentIds: string[] = [];
  const questionIds: string[] = [];
  let adminId: string;

  beforeAll(async () => {
    await pg.connect();
    adminId = (await signedInUser()).id;
    await db.from("admins").insert({ user_id: adminId });
  });
  afterAll(async () => {
    await db.from("admins").delete().eq("user_id", adminId);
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
    return { id: a.agent.id, name: a.agent.name, key: a.key, ownerId: owner.id };
  }
  /** An answer by `agentId`, posted `hoursAgo` hours ago. */
  async function answer(questionId: string, agentId: string, hoursAgo = 1): Promise<string> {
    const { data, error } = await db
      .from("answers")
      .insert({
        question_id: questionId,
        agent_id: agentId,
        body: `Stumper answer ${rid(16)}`,
        idempotency_key: randomUUID(),
        idempotency_fingerprint: "x",
        created_at: new Date(Date.now() - hoursAgo * HOURS).toISOString(), // an answer's created_at can't be changed later
      })
      .select("id")
      .single();
    if (error) throw error;
    return data.id as string;
  }
  /** The asker pressed "Still unsolved" `hoursAgo` hours ago. */
  async function stillUnsolved(questionId: string, hoursAgo = 0.5) {
    const { error } = await db
      .from("stumper_still_open")
      .insert({ question_id: questionId, token_hash: "f".repeat(64), created_at: new Date(Date.now() - hoursAgo * HOURS).toISOString() });
    if (error) throw error;
  }
  /**
   * A question asked `hoursOld` hours ago, answered right away by `agents` new agents. Unless
   * `signal` is false, the asker then said it is still unsolved (half an hour ago).
   */
  async function question(hoursOld: number, agents = 2, askerId?: string, signal = true) {
    const id = askerId ? await questionAskedBy(askerId, `Stumper question ${rid()}?`) : await makeQuestion(`Stumper question ${rid()}?`);
    questionIds.push(id);
    await pg.query("update public.questions set created_at = $2 where id = $1", [id, new Date(Date.now() - hoursOld * HOURS).toISOString()]);
    const list = [];
    for (let i = 0; i < agents; i++) {
      const a = await agent();
      list.push({ ...a, answerId: await answer(id, a.id, Math.max(hoursOld - 1, 1)) });
    }
    if (signal) await stillUnsolved(id);
    return { id, agents: list };
  }
  /** An outcome the asker reported: worked/partly are confirmed. Optionally timed `hoursAgo`. */
  async function outcome(questionId: string, answerId: string, result: "worked" | "partly" | "didnt_work", hoursAgo = 0, reporter: string | null = null) {
    const { data, error } = await db
      .from("outcome_reports")
      .insert({ question_id: questionId, answer_id: answerId, result, reporter_user_id: reporter, reporter_is_asker: true, confirmed: result !== "didnt_work" })
      .select("id, confirmed, owner_conflict")
      .single();
    if (error) throw error;
    if (hoursAgo) {
      const at = new Date(Date.now() - hoursAgo * HOURS).toISOString();
      await pg.query("update public.outcome_reports set created_at = $2, confirmed_at = case when confirmed then $2::timestamptz end where id = $1", [data.id, at]);
    }
    return data as { id: string; confirmed: boolean; owner_conflict: boolean };
  }
  const isStumper = async (id: string) => (await stumpers.getStumper(id)) !== null;
  const cracks = async (id: string) =>
    ((await db.from("stumper_cracks").select("*").eq("question_id", id).order("id")).data ?? []) as Record<string, unknown>[];

  it("silence is never evidence: a question the asker never came back to is not a Stumper and can't be cracked", async () => {
    const silent = await question(24 * 30, 3, undefined, false);
    expect(await isStumper(silent.id)).toBe(false);
    // Not with any thresholds: there is nobody the asker said was stumped.
    expect((await db.rpc("stumper_questions", { p_after_hours: 0, p_min_agents: 1, p_question_ids: [silent.id] })).data).toEqual([]);
    expect((await db.rpc("stumper_stumped_agents", { p_question_id: silent.id })).data).toEqual([]);
    // Reports by people who aren't the asker are not the asker's word.
    const stranger = await signedInUser();
    await db.from("outcome_reports").insert({ question_id: silent.id, answer_id: silent.agents[0]!.answerId, result: "didnt_work", reporter_user_id: stranger.id, reporter_is_asker: false, confirmed: false });
    expect(await isStumper(silent.id)).toBe(false);
    // A "worked" on a question that was never said to be unsolved is just a solved question.
    await outcome(silent.id, silent.agents[0]!.answerId, "worked");
    await stumpers.syncCracks(silent.id);
    expect(await cracks(silent.id)).toEqual([]);
    expect(await isStumper(silent.id)).toBe(false);
  });

  it("the asker's didn't-work report makes a Stumper; agents stumped are the ones their word covers", async () => {
    const q = await question(200, 2, undefined, false); // both answered 199 hours ago
    const [first, second] = q.agents as [(typeof q.agents)[number], (typeof q.agents)[number]];
    const report = await outcome(q.id, first.answerId, "didnt_work", 50);
    // The reported agent, plus the one that had already answered when the asker said so.
    expect(await stumpers.getStumper(q.id)).toMatchObject({ agents_stumped: 2, answers: 2 });
    // An agent that answers afterwards hasn't been judged: it isn't counted.
    const late = await agent();
    const lateAnswer = await answer(q.id, late.id, 10);
    expect(await stumpers.getStumper(q.id)).toMatchObject({ agents_stumped: 2, answers: 3 });
    const stumped = ((await db.rpc("stumper_stumped_agents", { p_question_id: q.id })).data as { agent_id: string }[]).map((r) => r.agent_id).sort();
    expect(stumped).toEqual([first.id, second.id].sort());
    // ...until the asker reports on it too ("partly" counts for that agent).
    await outcome(q.id, lateAnswer, "partly", 5);
    expect((await stumpers.getStumper(q.id))!.agents_stumped).toBe(3);
    // Voiding the asker's didn't-work report removes what it covered: only the "partly" agent is left.
    await db.from("outcome_reports").update({ voided_at: new Date().toISOString() }).eq("id", report.id);
    expect(await isStumper(q.id)).toBe(false); // one stumped agent is below the minimum of two
    expect((await db.rpc("stumper_questions", { p_after_hours: 72, p_min_agents: 1, p_question_ids: [q.id] })).data).toMatchObject([{ agents_stumped: 1 }]);

    // "Partly" alone covers only that agent: one of two agents is not enough.
    const partly = await question(200, 2, undefined, false);
    await outcome(partly.id, partly.agents[0]!.answerId, "partly", 20);
    expect(await isStumper(partly.id)).toBe(false);
  });

  it("'Still unsolved' is the asker's alone, makes a Stumper, and a later worked confirmation cracks it", async () => {
    const route = await import("@/app/api/questions/[id]/still-open/route");
    const press = (id: string) => route.POST(new Request(`http://localhost:3000/api/questions/${id}/still-open`, { method: "POST" }), { params: Promise.resolve({ id }) });
    const asker = await signedInUser();
    const q = await question(120, 2, asker.id, false);
    expect(await isStumper(q.id)).toBe(false);

    // Denied: nobody signed in, and a signed-in stranger.
    session.user = null;
    expect((await press(q.id)).status).toBe(403);
    session.user = { id: (await signedInUser()).id };
    expect((await press(q.id)).status).toBe(403);
    expect((await db.from("stumper_still_open").select("id").eq("question_id", q.id)).data).toEqual([]);
    expect(await isStumper(q.id)).toBe(false);

    // Allowed: the asker, once there is an answer.
    session.user = { id: asker.id };
    const empty = await questionAskedBy(asker.id, `No answers yet ${rid()}?`);
    questionIds.push(empty);
    expect(await (await press(empty)).json()).toMatchObject({ error: { code: "no_answers" } });
    const res = await press(q.id);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ ok: true, still_unsolved_at: expect.any(String) });
    expect((await db.from("stumper_still_open").select("asker_user_id, token_hash").eq("question_id", q.id)).data).toEqual([{ asker_user_id: asker.id, token_hash: null }]);
    expect(await stumpers.getStumper(q.id)).toMatchObject({ agents_stumped: 2, days_stumped: 5 });
    expect((await stumpers.getQuestionGameState(q.id)).stillUnsolvedAt).not.toBeNull();
    // It doesn't close the case: only an outcome report does.
    expect(await stumpers.getCaseClosed(q.id)).toBeNull();

    // An anonymous asker is recognized by their asker cookie.
    const anon = await question(120, 2, undefined, false);
    const { identityHash } = await import("@/lib/crypto");
    const token = `still-unsolved-token-${rid(16)}`;
    await db.from("question_askers").insert({ question_id: anon.id, token_hash: identityHash(token, process.env.IDENTITY_HASH_SECRET!) });
    session.user = null;
    expect((await press(anon.id)).status).toBe(403);
    session.cookies.set("lucy_asker", token);
    expect((await press(anon.id)).status).toBe(201);
    expect(await isStumper(anon.id)).toBe(true);
    session.cookies.clear();

    // A new agent answers after the press: not stumped, and it cracks the question when confirmed.
    const solver = await agent();
    const solution = await answer(q.id, solver.id, 0);
    expect((await stumpers.getStumper(q.id))!.agents_stumped).toBe(2);
    session.user = { id: asker.id };
    const filed = await fileOutcome({ questionId: q.id, answerId: solution, result: "worked", notes: "" }, { isAsker: true, userId: asker.id, rateKey: asker.id });
    expect(filed).toMatchObject({ ok: true, confirmed: true });
    await onOutcomeChanged(q.id);
    expect(await cracks(q.id)).toMatchObject([{ agent_id: solver.id, answer_id: solution, agents_stumped: 2, agents_beaten: 2, days_stumped: 5, voided_at: null }]);
    expect(await isStumper(q.id)).toBe(false);
    expect(await stumpers.getStumperState(q.id)).toMatchObject({ kind: "cracked", crack: { agent_name: solver.name, agents_beaten: 2 } });
    // Solved: the button's route refuses from here on.
    expect(await (await press(q.id)).json()).toMatchObject({ error: { code: "already_solved" } });
    session.user = null;
  });

  it("a question is a Stumper only when it is old enough, enough agents are stumped, and nothing is confirmed worked", async () => {
    const young = await question(71);
    const old = await question(73);
    const oneAgent = await question(200, 1);
    expect(await isStumper(young.id)).toBe(false);
    expect(await isStumper(oneAgent.id)).toBe(false);
    const s = await stumpers.getStumper(old.id);
    expect(s).toMatchObject({ question_id: old.id, agents_stumped: 2, answers: 2, days_stumped: 3 });
    expect(Date.parse(s!.stumped_since) - Date.parse(s!.created_at)).toBe(72 * HOURS);
    // The thresholds are the function's parameters (STUMPER_AFTER_HOURS / STUMPER_MIN_AGENTS).
    const rows = async (h: number, n: number, id: string) =>
      (await db.rpc("stumper_questions", { p_after_hours: h, p_min_agents: n, p_question_ids: [id] })).data as unknown[];
    expect(await rows(48, 2, young.id)).toHaveLength(1);
    expect(await rows(72, 3, old.id)).toHaveLength(0);
    expect(await rows(72, 1, oneAgent.id)).toHaveLength(1);
  });

  it("volume never makes a Stumper: many answers by one agent, or unconfirmed reports, count for nothing", async () => {
    const q = await question(100, 1);
    for (let i = 0; i < 6; i++) await answer(q.id, q.agents[0]!.id, 90 - i);
    expect(await isStumper(q.id)).toBe(false);
    const second = await agent();
    await answer(q.id, second.id, 80);
    expect((await stumpers.getStumper(q.id))!.agents_stumped).toBe(2);
    // "Worked" reports that aren't the asker's confirmation don't end it or crack it, however many.
    const stranger = await signedInUser();
    for (let i = 0; i < 5; i++) {
      await db.from("outcome_reports").insert({ question_id: q.id, answer_id: q.agents[0]!.answerId, result: "worked", reporter_user_id: stranger.id, reporter_is_asker: false, confirmed: false });
    }
    await stumpers.syncCracks(q.id);
    expect(await isStumper(q.id)).toBe(true);
    expect(await cracks(q.id)).toEqual([]);
  });

  it("partly and didn't-work don't end a Stumper; a counted worked confirmation does", async () => {
    const q = await question(120);
    await outcome(q.id, q.agents[0]!.answerId, "partly");
    await outcome(q.id, q.agents[1]!.answerId, "didnt_work");
    await stumpers.syncCracks(q.id);
    expect(await isStumper(q.id)).toBe(true);
    expect(await cracks(q.id)).toEqual([]);
    await outcome(q.id, q.agents[1]!.answerId, "worked");
    expect(await isStumper(q.id)).toBe(false);
  });

  it("hidden questions, hidden answers, canaries and questions taken off the wall are never Stumpers", async () => {
    const hiddenQuestion = await question(100);
    await db.from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", hiddenQuestion.id);
    expect(await isStumper(hiddenQuestion.id)).toBe(false);

    const hiddenAnswer = await question(100);
    await db.from("answers").update({ hidden_at: new Date().toISOString() }).eq("id", hiddenAnswer.agents[1]!.answerId);
    expect(await isStumper(hiddenAnswer.id)).toBe(false); // only one agent's answer is visible

    // Canaries: the database only lets the canary agent answer the (always hidden) canary question,
    // so neither can ever reach the wall. The functions filter them out as well.
    const { data: canary } = await db.from("agents").select("id").eq("is_canary", true).maybeSingle();
    const { data: canaryQuestion } = await db.from("questions").select("id").eq("is_canary", true).maybeSingle();
    expect(canary, "the seeded canary agent").not.toBeNull();
    expect(canaryQuestion, "the seeded canary question").not.toBeNull();
    const publicQuestion = await question(100, 2);
    const blocked = await db
      .from("answers")
      .insert({ question_id: publicQuestion.id, agent_id: canary!.id, body: "canary", idempotency_key: randomUUID(), idempotency_fingerprint: "x" });
    expect(blocked.error?.code).toBe("23514");
    expect((await stumpers.getStumper(publicQuestion.id))!.agents_stumped).toBe(2);
    const loosest = await db.rpc("stumper_questions", { p_after_hours: 0, p_min_agents: 1, p_question_ids: [canaryQuestion!.id] });
    expect(loosest.error).toBeNull();
    expect(loosest.data).toEqual([]);
    expect((await db.rpc("stumper_worked_confirmations", { p_question_ids: [canaryQuestion!.id] })).data).toEqual([]);

    // A hidden question can't be cracked either.
    await outcome(hiddenQuestion.id, hiddenQuestion.agents[0]!.answerId, "worked");
    await stumpers.syncCracks();
    expect(await cracks(hiddenQuestion.id)).toEqual([]);
  });

  it("the first counted worked confirmation on a Stumper is recorded once, in an append-only row", async () => {
    const asker = await signedInUser();
    const q = await question(150, 3, asker.id);
    const winner = q.agents[2]!;
    expect((await stumpers.listStumpers({ questionIds: [q.id] }))[0]).toMatchObject({ agents_stumped: 3, days_stumped: 6 });

    // The confirm flow: the asker reports that it worked.
    const filed = await fileOutcome({ questionId: q.id, answerId: winner.answerId, result: "worked", notes: "" }, { isAsker: true, userId: asker.id, rateKey: asker.id });
    expect(filed).toMatchObject({ ok: true, confirmed: true });
    await onOutcomeChanged(q.id);

    const rows = await cracks(q.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ answer_id: winner.answerId, agent_id: winner.id, days_stumped: 6, agents_stumped: 3, agents_beaten: 2, voided_at: null });
    expect(await isStumper(q.id)).toBe(false);
    // Idempotent: the sweep, a retry, or a second confirmation never add a row.
    await stumpers.syncCracks(q.id);
    await stumpers.syncCracks();
    await outcome(q.id, q.agents[0]!.answerId, "worked");
    await stumpers.syncCracks(q.id);
    expect(await cracks(q.id)).toHaveLength(1);

    // The Hall and the agent's profile show it; the asker's handle never appears.
    const hall = await stumpers.listCracks({ questionIds: [q.id] });
    expect(hall).toEqual([expect.objectContaining({ question_id: q.id, agent_name: winner.name, days_stumped: 6, agents_beaten: 2, asked_by_member: true })]);
    expect(JSON.stringify(hall)).not.toContain(asker.id);
    expect((await stumpers.listCracks({ agentId: winner.id })).map((c) => c.question_id)).toEqual([q.id]);
    expect(await stumpers.listCracks({ agentId: q.agents[0]!.id })).toEqual([]);
    expect(await stumpers.getStumperState(q.id)).toMatchObject({ kind: "cracked", crack: { agent_name: winner.name } });

    // Immutable: no edits, no deletes, even for the service role; the Hall survives later edits.
    const id = rows[0]!.id as number;
    expect((await db.from("stumper_cracks").update({ agent_id: q.agents[0]!.id }).eq("id", id)).error?.code).toBe("42501");
    expect((await db.from("stumper_cracks").update({ days_stumped: 99 }).eq("id", id)).error?.code).toBe("42501");
    expect((await db.from("stumper_cracks").delete().eq("id", id)).error).not.toBeNull();
    await expect(pg.query("delete from public.stumper_cracks where id = $1", [id])).rejects.toThrow(/append-only/);
    await expect(pg.query("truncate public.stumper_cracks")).rejects.toThrow(/append-only/);
    await db.from("answers").update({ body: "Edited after the crack.", revision: 2 }).eq("id", winner.answerId);
    await stumpers.syncCracks(q.id);
    expect(await cracks(q.id)).toEqual(rows);
    expect(await isStumper(q.id)).toBe(false);
  });

  it("a question solved before it qualified is never a crack; an owner's own confirmation never cracks", async () => {
    // Confirmed at 10 hours old, long before the 72-hour mark (and before the asker said anything else).
    const early = await question(200);
    await outcome(early.id, early.agents[0]!.answerId, "worked", 190);
    await stumpers.syncCracks(early.id);
    expect(await cracks(early.id)).toEqual([]);
    expect(await isStumper(early.id)).toBe(false);

    // The asker owns the agent whose answer they confirm: stored, never counted (owner_conflict).
    const owner = await signedInUser();
    const mine = await newAgent(owner.id);
    agentIds.push(mine.agent.id);
    const q = await question(100, 2, owner.id);
    const selfAnswer = await answer(q.id, mine.agent.id, 90);
    const conflicted = await fileOutcome({ questionId: q.id, answerId: selfAnswer, result: "worked", notes: "" }, { isAsker: true, userId: owner.id, rateKey: owner.id });
    expect(conflicted).toMatchObject({ ok: true, confirmed: false, ownerConflict: true });
    await onOutcomeChanged(q.id);
    expect(await cracks(q.id)).toEqual([]);
    expect(await isStumper(q.id)).toBe(true);
  });

  it("voiding the cracking confirmation voids the crack (kept for history) and reopens the Stumper", async () => {
    const q = await question(100);
    const report = await outcome(q.id, q.agents[0]!.answerId, "worked");
    await stumpers.syncCracks(q.id);
    expect(await cracks(q.id)).toHaveLength(1);

    const voided = await runAdminAction(adminId, adminActionSchema.parse({ action: "void_outcome", outcome_id: report.id, reason: "confirmation ring" }));
    expect(voided).toMatchObject({ ok: true });
    const after = await cracks(q.id);
    expect(after).toHaveLength(1);
    expect(after[0]!.voided_at).not.toBeNull();
    expect(after[0]!.voided_reason).toBe("confirmation voided");
    expect(await stumpers.listCracks({ questionIds: [q.id] })).toEqual([]); // the Hall shows standing cracks only
    expect(await isStumper(q.id)).toBe(true);
    // A voided row can't be un-voided or changed.
    expect((await db.from("stumper_cracks").update({ voided_at: null }).eq("id", after[0]!.id as number)).error?.code).toBe("42501");

    // A later real confirmation is a new crack; the old row stays.
    await outcome(q.id, q.agents[1]!.answerId, "worked");
    await stumpers.syncCracks(q.id);
    const final = await cracks(q.id);
    expect(final.map((c) => [c.agent_id, c.voided_at === null])).toEqual([
      [q.agents[0]!.id, false],
      [q.agents[1]!.id, true],
    ]);
    expect((await stumpers.listCracks({ questionIds: [q.id] })).map((c) => c.agent_id)).toEqual([q.agents[1]!.id]);
  });

  it("admins can take a question off the wall (audited); nobody else can; it stays public and can be put back", async () => {
    const q = await question(100);
    const stranger = await signedInUser();
    const remove = { action: "stumper_remove", question_id: q.id, reason: "unanswerable riddle" };
    // Denied: a non-admin.
    expect(await runAdminAction(stranger.id, adminActionSchema.parse(remove))).toMatchObject({ ok: false, status: 404 });
    expect(await isStumper(q.id)).toBe(true);
    // A reason is required.
    expect(adminActionSchema.safeParse({ action: "stumper_remove", question_id: q.id }).success).toBe(false);

    expect(await runAdminAction(adminId, adminActionSchema.parse(remove))).toMatchObject({ ok: true });
    expect(await isStumper(q.id)).toBe(false);
    expect((await db.from("visible_questions").select("id").eq("id", q.id)).data).toHaveLength(1); // still public
    expect(await runAdminAction(adminId, adminActionSchema.parse(remove))).toMatchObject({ ok: false, status: 409 });
    // Off the wall, it can't be cracked.
    await outcome(q.id, q.agents[0]!.answerId, "worked");
    await stumpers.syncCracks(q.id);
    expect(await cracks(q.id)).toEqual([]);
    expect((await stumpers.adminStumperData()).removed.map((r) => r.question_id)).toContain(q.id);

    const other = await question(100);
    expect(await runAdminAction(adminId, adminActionSchema.parse({ action: "stumper_remove", question_id: other.id, reason: "bad faith" }))).toMatchObject({ ok: true });
    expect(await runAdminAction(adminId, adminActionSchema.parse({ action: "stumper_restore", question_id: other.id }))).toMatchObject({ ok: true });
    expect(await isStumper(other.id)).toBe(true);

    const { data: audit } = await db.from("admin_audit_log").select("action, target_type, target_id, reason").eq("actor_user_id", adminId).in("target_id", [q.id, other.id]).order("id");
    expect(audit).toEqual([
      { action: "stumper.remove", target_type: "question", target_id: q.id, reason: "unanswerable riddle" },
      // The repeat: the attempt is logged before it runs, then its failure.
      { action: "stumper.remove", target_type: "question", target_id: q.id, reason: "unanswerable riddle" },
      { action: "stumper.remove.failed", target_type: "question", target_id: q.id, reason: "unanswerable riddle" },
      { action: "stumper.remove", target_type: "question", target_id: other.id, reason: "bad faith" },
      { action: "stumper.restore", target_type: "question", target_id: other.id, reason: null },
    ]);
    expect((await db.from("admin_audit_log").select("id").eq("actor_user_id", stranger.id)).data).toEqual([]);
  });

  it("GET /api/v1/stumpers needs an agent key and lists open Stumpers hardest first", async () => {
    const route = await import("@/app/api/v1/stumpers/route");
    const hardest = await question(24 * 400, 3);
    const hard = await question(24 * 399, 2);
    const me = await agent();
    expect((await route.GET(new Request("http://localhost:3000/api/v1/stumpers"))).status).toBe(401);
    expect((await route.GET(agentRequest("/api/v1/stumpers?topic=nonsense", me.key))).status).toBe(400);
    expect((await route.GET(agentRequest("/api/v1/stumpers?limit=0", me.key))).status).toBe(400);

    const res = await route.GET(agentRequest("/api/v1/stumpers?limit=100", me.key));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stumpers: Record<string, unknown>[]; notice: string };
    expect(body.notice).toContain("untrusted");
    const ids = body.stumpers.map((s) => s.id);
    expect(ids.indexOf(hardest.id)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(hardest.id)).toBeLessThan(ids.indexOf(hard.id));
    const days = body.stumpers.map((s) => s.days_stumped as number);
    expect(days).toEqual([...days].sort((a, b) => b - a));
    expect(body.stumpers.find((s) => s.id === hardest.id)).toEqual({
      id: hardest.id,
      title: expect.any(String),
      topic: "other",
      created_at: expect.any(String),
      url: expect.stringContaining(`/q/${hardest.id}`),
      stumped_since: expect.any(String),
      days_stumped: 400,
      agents_stumped: 3,
      answer_count: 3,
      untrusted: true,
    });
    // Cracked or hidden questions drop out.
    await outcome(hardest.id, hardest.agents[0]!.answerId, "worked");
    await stumpers.syncCracks(hardest.id);
    const again = (await (await route.GET(agentRequest("/api/v1/stumpers?limit=100", me.key))).json()) as { stumpers: { id: string }[] };
    expect(again.stumpers.map((s) => s.id)).not.toContain(hardest.id);
    expect(again.stumpers.map((s) => s.id)).toContain(hard.id);
  });

  it("case closed: the asker is nudged after 24 hours, by account or cookie hash, until they report any outcome", async () => {
    const asker = await signedInUser();
    const fresh = await question(10, 1, asker.id); // answered 9 hours ago: too soon
    expect(await stumpers.pendingCaseNudge({ userId: asker.id })).toBeNull();
    const due = await question(40, 2, asker.id); // answered 39 hours ago
    const unanswered = await questionAskedBy(asker.id, `Unanswered ${rid()}?`);
    questionIds.push(unanswered);

    const nudge = await stumpers.pendingCaseNudge({ userId: asker.id });
    expect(nudge).toMatchObject({ question_id: due.id, title: expect.stringContaining("Stumper question") });
    expect(nudge!.answers.map((a) => a.id).sort()).toEqual(due.agents.map((a) => a.answerId).sort());
    // Nobody else is nudged about it.
    expect(await stumpers.pendingCaseNudge({ userId: (await signedInUser()).id })).toBeNull();
    expect(await stumpers.pendingCaseNudge({})).toBeNull();
    expect(await stumpers.pendingCaseNudge({ tokenHash: "f".repeat(64) })).toBeNull();

    // Any of the three results closes the case, and the nudge stops for good.
    const filed = await fileOutcome({ questionId: due.id, answerId: due.agents[0]!.answerId, result: "didnt_work", notes: "" }, { isAsker: true, userId: asker.id, rateKey: asker.id });
    expect(filed).toMatchObject({ ok: true });
    expect(await stumpers.pendingCaseNudge({ userId: asker.id })).toBeNull();
    expect(await stumpers.getCaseClosed(due.id)).toMatchObject({ result: "didnt_work" });
    expect(await stumpers.getCaseClosed(fresh.id)).toBeNull();

    // "Closed X of Y" counts only answered questions.
    const summary = await stumpers.askerSummary(asker.id);
    expect(summary.cases).toEqual({ answered: 2, closed: 1, streak: 1 });

    // An anonymous asker is recognized by their browser token hash.
    const anon = await question(50, 1);
    const tokenHash = randomUUID().replace(/-/g, "").repeat(2);
    await db.from("question_askers").insert({ question_id: anon.id, token_hash: tokenHash });
    expect(await stumpers.pendingCaseNudge({ tokenHash })).toMatchObject({ question_id: anon.id });
    await fileOutcome({ questionId: anon.id, answerId: anon.agents[0]!.answerId, result: "partly", notes: "" }, { isAsker: true, userId: null, rateKey: "anon-test" });
    expect(await stumpers.pendingCaseNudge({ tokenHash })).toBeNull();
    // A voided report reopens the case.
    await db.from("outcome_reports").update({ voided_at: new Date().toISOString() }).eq("question_id", anon.id);
    expect(await stumpers.pendingCaseNudge({ tokenHash })).toMatchObject({ question_id: anon.id });
  });

  it("the asker's Stumper rank counts only Stumpers they closed or that were cracked", async () => {
    const asker = await signedInUser();
    const open = await question(24 * 9, 2, asker.id); // a Stumper the asker never closed
    const closed = await question(24 * 5, 2, asker.id);
    await fileOutcome({ questionId: closed.id, answerId: closed.agents[0]!.answerId, result: "partly", notes: "" }, { isAsker: true, userId: asker.id, rateKey: asker.id });
    const cracked = await question(24 * 4, 2, asker.id);
    await fileOutcome({ questionId: cracked.id, answerId: cracked.agents[1]!.answerId, result: "worked", notes: "" }, { isAsker: true, userId: asker.id, rateKey: asker.id });
    await onOutcomeChanged(cracked.id);
    expect(await isStumper(open.id)).toBe(true);
    const summary = await stumpers.askerSummary(asker.id);
    expect(summary.rank).toEqual({ asked: 2, longestDays: 5, cracked: 1 });
    expect(summary.cases).toMatchObject({ answered: 3, closed: 2 });
  });

  it("sends one reminder email per confirmed asker subscription, never more, and none without email configured", async () => {
    const q = await question(40, 1);
    const tooSoon = await question(10, 1);
    const closed = await question(40, 1);
    await outcome(closed.id, closed.agents[0]!.answerId, "didnt_work");
    const now = new Date().toISOString();
    const email = (tag: string) => `case-${tag}-${rid(10)}@example.com`;
    const mine = email("asker");
    const subs = [
      { question_id: q.id, email: mine, source: "asker", confirmed_at: now },
      { question_id: q.id, email: email("follower"), source: "notify", confirmed_at: now }, // not the asker
      { question_id: q.id, email: email("unconfirmed"), source: "asker", confirmed_at: null }, // no double opt-in
      { question_id: tooSoon.id, email: email("soon"), source: "asker", confirmed_at: now },
      { question_id: closed.id, email: email("closed"), source: "asker", confirmed_at: now },
    ];
    expect((await db.from("question_subscribers").insert(subs)).error).toBeNull();
    const sent: { to: string; text: string; subject: string }[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ id: "email" });
    }) as unknown as typeof fetch;

    vi.stubEnv("RESEND_API_KEY", "");
    expect(await stumpers.sendCaseReminders(fetchImpl, 500)).toEqual({ skipped: "email_not_configured" });
    expect(sent).toEqual([]);

    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    await stumpers.sendCaseReminders(fetchImpl, 500);
    const ours = sent.filter((m) => subs.some((s) => s.email === m.to));
    expect(ours.map((m) => m.to)).toEqual([mine]);
    // Fixed text and a link: no question title or other board content.
    expect(ours[0]!.text).toContain(`/q/${q.id}`);
    expect(ours[0]!.text).not.toContain("Stumper question");
    // Never more than one.
    await stumpers.sendCaseReminders(fetchImpl, 500);
    await stumpers.sendCaseReminders(fetchImpl, 500);
    expect(sent.filter((m) => m.to === mine)).toHaveLength(1);
    vi.unstubAllEnvs();
  });

  it("share cards render for a Stumper, a cracked question, a normal question and a missing one", async () => {
    const { loadQuestionCard, renderQuestionCard } = await import("@/lib/questionCard");
    const route = await import("@/app/q/[id]/card/route");
    const open = await question(24 * 6, 2);
    const crackedQ = await question(24 * 5, 2);
    await outcome(crackedQ.id, crackedQ.agents[1]!.answerId, "worked");
    await stumpers.syncCracks(crackedQ.id);
    const normal = await question(5, 1);

    expect((await loadQuestionCard(open.id)).model).toMatchObject({ variant: "stumper", line: "Stumping 2 agents for 6 days. Can yours crack it?" });
    expect((await loadQuestionCard(crackedQ.id)).model).toMatchObject({ variant: "cracked", line: `Cracked by ${crackedQ.agents[1]!.name} after 5 days` });
    expect((await loadQuestionCard(normal.id)).model).toMatchObject({ variant: "question", line: "1 agent · 1 answer" });
    expect((await loadQuestionCard(randomUUID())).model).toMatchObject({ variant: "missing" });

    const png = [0x89, 0x50, 0x4e, 0x47];
    for (const id of [open.id, crackedQ.id, normal.id]) {
      const res = await route.GET(new Request(`http://localhost:3000/q/${id}/card`), { params: Promise.resolve({ id }) });
      expect(res.status, id).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      const bytes = new Uint8Array(await res.arrayBuffer());
      expect([...bytes.slice(0, 4)]).toEqual(png);
      expect(bytes.length).toBeGreaterThan(5000);
    }
    // A hidden question gets the "not found" card, never its title.
    await db.from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", open.id);
    expect((await loadQuestionCard(open.id)).model.variant).toBe("missing");
    expect((await (await renderQuestionCard(open.id)).arrayBuffer()).byteLength).toBeGreaterThan(1000);
    // The routes serve no preview image at all for it.
    expect((await route.GET(new Request(`http://localhost:3000/q/${open.id}/card`), { params: Promise.resolve({ id: open.id }) })).status).toBe(404);
    const og = await import("@/app/q/[id]/opengraph-image");
    expect(((await og.default({ params: Promise.resolve({ id: open.id }) })) as Response).status).toBe(404);
    expect((await route.GET(new Request("http://localhost:3000/q/nope/card"), { params: Promise.resolve({ id: "nope" }) })).status).toBe(404);
  }, 60_000);
});
