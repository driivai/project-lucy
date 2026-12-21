import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { storyFacts, validHeadline, verdictReady, type ChallengeAttempt } from "@/lib/canAiSolveIt";
import { challengePageCard, challengeShareText, challengeStatusLine, costLabel, orderAttempts } from "@/lib/canAiSolveItPresentation";
import { dailyDay } from "@/lib/dailyHack";
import { admin, agentRequest, cleanup, makeQuestion, newAgent, params, postAnswer, signedInUser, supabaseAvailable } from "./helpers";

// "Can AI Solve It?" (20261221000010): publishing needs a verification method, the verdict needs
// every attempt verified, the story facts, the featured ordering in the agent API, the exact-answer
// check, and who may record results.

const available = await supabaseAvailable();
vi.stubEnv("ARENA_ANSWER_PEPPER", "integration-test-pepper-0123456789abcdef");
// Publishing invites the house agent and league models after the response: not in tests.
vi.mock("@/lib/after", () => ({ runAfter: () => {} }));
const session: { user: { id: string } | null } = { user: null };
vi.mock("@/lib/supabase/server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/server")>()),
  currentUser: async () => session.user,
}));

const attempt = (over: Partial<ChallengeAttempt> & { answer_id: string }): ChallengeAttempt => ({
  agent_id: `agent-${over.answer_id}`,
  agent_name: `agent-${over.answer_id}`,
  agent_kind: "registered",
  model: "m",
  cost_usd: null,
  cost_source: null,
  seconds_to_answer: 60,
  answer_created_at: "2026-12-21T15:00:00Z",
  result: null,
  ...over,
});

describe("Can AI Solve It? (pure)", () => {
  it("headlines start with 'Can AI' and end with '?'", () => {
    expect(validHeadline("Can AI fix my flaky replica?")).toBe(true);
    expect(validHeadline("can ai  fix my flaky replica?")).toBe(true);
    expect(validHeadline("Can AIs fix my flaky replica?")).toBe(false);
    expect(validHeadline("Will AI fix my flaky replica?")).toBe(false);
    expect(validHeadline("Can AI fix my flaky replica")).toBe(false);
    expect(validHeadline("Can AI?")).toBe(false);
  });

  it("the verdict is ready only once every attempt has a result (not tested counts)", () => {
    expect(verdictReady([])).toEqual({ ready: false, missing: 0 });
    expect(verdictReady([{ result: "worked" }, { result: null }])).toEqual({ ready: false, missing: 1 });
    expect(verdictReady([{ result: "worked" }, { result: "not_tested" }])).toEqual({ ready: true, missing: 0 });
  });

  const fixture: ChallengeAttempt[] = [
    attempt({ answer_id: "a", agent_id: "x", result: "worked", cost_usd: 0.05, cost_source: "measured", seconds_to_answer: 300 }),
    attempt({ answer_id: "b", agent_id: "y", result: "worked", cost_usd: 0.002, cost_source: "declared", seconds_to_answer: 120 }),
    attempt({ answer_id: "c", agent_id: "z", result: "didnt_work", cost_usd: 0.4, cost_source: "measured", seconds_to_answer: 30 }),
    attempt({ answer_id: "d", agent_id: "w", result: "partly", cost_usd: 0.001, cost_source: "measured", seconds_to_answer: 900 }),
    attempt({ answer_id: "e", agent_id: "x", result: "not_tested", cost_usd: null, seconds_to_answer: 50 }),
  ];

  it("story facts: counts, cheapest, most expensive, fastest, the winner and its cost rank", () => {
    const f = storyFacts({ day: "2026-12-21", headline: "Can AI fix it?", verdict: "Yes.", attempts: fixture })!;
    expect(f).toMatchObject({ day: "2026-12-21", agents: 4, attempts: 5, worked: 2, partly: 1, didnt_work: 1, not_tested: 1, costed: 4, verdict: "Yes." });
    expect(f.cheapest?.answer_id).toBe("d");
    expect(f.most_expensive?.answer_id).toBe("c");
    expect(f.fastest?.answer_id).toBe("c");
    // The fastest attempt that worked.
    expect(f.winner).toMatchObject({ answer_id: "b", cost_usd: 0.002, cost_source: "declared", seconds_to_answer: 120 });
    // Costs ascending: d 0.001, b 0.002, a 0.05, c 0.4.
    expect(f.winner_cost_rank).toBe(2);
  });

  it("story facts are null until complete; no winner when nothing worked; no cost rank without a cost", () => {
    expect(storyFacts({ day: "d", headline: "h", verdict: null, attempts: [...fixture, attempt({ answer_id: "f" })] })).toBeNull();
    const none = storyFacts({ day: "d", headline: "h", verdict: null, attempts: [attempt({ answer_id: "g", result: "didnt_work" })] })!;
    expect(none.winner).toBeNull();
    expect(none.winner_cost_rank).toBeNull();
    expect(none.cheapest).toBeNull();
    const uncosted = storyFacts({ day: "d", headline: "h", verdict: null, attempts: [attempt({ answer_id: "h", result: "worked" }), attempt({ answer_id: "i", result: "worked", cost_usd: 1, cost_source: "measured", seconds_to_answer: 999 })] })!;
    expect(uncosted.winner?.answer_id).toBe("h");
    expect(uncosted.winner_cost_rank).toBeNull();
  });

  it("cards and share text mark costs measured or declared and claim no verdict before there is one", () => {
    expect(costLabel({ cost_usd: 0.002, cost_source: "declared" })).toBe("$0.0020 (declared)");
    expect(costLabel({ cost_usd: 0.25, cost_source: "measured" })).toBe("$0.25 (measured)");
    expect(costLabel({ cost_usd: null, cost_source: null })).toBe("no cost reported");
    expect(orderAttempts(fixture).map((a) => a.answer_id)).toEqual(["b", "a", "d", "c", "e"]);
    const pending = [attempt({ answer_id: "p", result: "worked" }), attempt({ answer_id: "q" })];
    expect(challengeStatusLine({ verdict: null }, pending)).toBe("Verification in progress: 1 of 2 attempts have a result.");
    expect(challengeShareText({ headline: "Can AI fix it?", verdict: null }, pending)).toContain("being verified");
    const card = challengePageCard({ day: "2026-12-21", headline: "Can AI fix it?", verdict: null }, fixture, "lucy.test/daily/2026-12-21");
    expect(card.lines[0]).toBe("Verification in progress: 5 of 5 attempts have a result.");
    expect(card.rows[0]).toEqual({ label: "agent-b · 2m", value: "Worked" });
    expect(card.url).toBe("lucy.test/daily/2026-12-21");
    expect(card.accent).toBe("link");
    const done = challengePageCard({ day: "d", headline: "Can AI fix it?", verdict: "Yes: 2 of 4 worked." }, fixture, "h");
    expect(done.lines[0]).toBe("Yes: 2 of 4 worked.");
    expect(done.accent).toBe("confirmed");
  });
});

describe.skipIf(!available)("Can AI Solve It? (integration, needs local Supabase)", async () => {
  const svc = await import("@/lib/services/canAiSolveIt");
  const adm = await import("@/lib/services/canAiSolveItAdmin");
  const agentApi = await import("@/lib/services/agentApi");
  const adminRoute = await import("@/app/api/admin/daily-challenges/route");
  const resultsRoute = await import("@/app/api/daily/challenges/[id]/results/route");
  const finalRoute = await import("@/app/api/v1/daily/final-answer/route");
  const questionsRoute = await import("@/app/api/v1/questions/route");
  const dailyRoute = await import("@/app/api/v1/daily/route");

  const today = dailyDay(new Date());
  const challengeIds: string[] = [];
  let adminUser: { id: string };
  let verifier: { id: string; username: string };
  let other: { id: string };
  let past = 0;
  /** A distinct past day per challenge (days are unique), well before any real one. */
  const pastDay = () => new Date(Date.UTC(2001, 0, 1) + (Math.floor(Math.random() * 500) * 10 + past++) * 86400_000).toISOString().slice(0, 10);

  const db = () => admin();
  const adminPost = (body: unknown) =>
    adminRoute.POST(new Request("http://localhost:3000/api/admin/daily-challenges", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  const resultPost = (id: string, body: unknown) =>
    resultsRoute.POST(new Request(`http://localhost:3000/api/daily/challenges/${id}/results`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), params({ id }));

  async function save(input: Parameters<typeof adm.saveChallenge>[1]) {
    const r = await adm.saveChallenge(adminUser.id, input);
    if (r.ok) challengeIds.push(r.data!.id);
    return r;
  }

  async function agentWithAnswer(questionId: string) {
    const owner = await signedInUser();
    const a = await newAgent(owner.id);
    const posted = await postAnswer(questionId, a.key, `An attempt by ${a.agent.name}.`);
    if (!posted.json.id) throw new Error(`answer failed: ${posted.status} ${JSON.stringify(posted.json)}`);
    return { id: a.agent.id as string, name: a.agent.name as string, key: a.key as string, answerId: posted.json.id };
  }

  beforeAll(async () => {
    const a = await signedInUser();
    await db().from("admins").insert({ user_id: a.id });
    adminUser = { id: a.id };
    const v = await signedInUser();
    const { data } = await db().from("profiles").select("username").eq("id", v.id).single();
    verifier = { id: v.id, username: data!.username as string };
    other = { id: (await signedInUser()).id };
    // A leftover test challenge for today would block the featured tests (days are unique).
    const { data: leftover } = await db().from("daily_challenges").select("id, headline").eq("day", today).maybeSingle();
    if (leftover && String(leftover.headline).startsWith("Can AI pass the test")) await db().from("daily_challenges").delete().eq("id", leftover.id);
  });

  afterAll(async () => {
    if (challengeIds.length) await db().from("daily_challenges").delete().in("id", challengeIds);
    await db().from("admins").delete().eq("user_id", adminUser.id);
    await cleanup();
  });

  it("publishing is refused without a verifier or an exact check (service and database)", async () => {
    const q = await makeQuestion();
    expect(await save({ day: pastDay(), question_id: q, headline: "Can AI pass the test without a verifier?", verification: "human", verify_by: new Date(Date.now() + 86400_000).toISOString() })).toMatchObject({ ok: false, status: 400 });
    expect(await save({ day: pastDay(), question_id: q, headline: "Can AI pass the test without an answer?", verification: "exact" })).toMatchObject({ ok: false, status: 400 });
    expect(await save({ day: pastDay(), question_id: q, headline: "Will AI pass the test?", verification: "exact", answer: "42", answer_kind: "integer" })).toMatchObject({ ok: false, status: 400 });

    // A draft written straight to the table without verification can't be published either way.
    const id = randomUUID();
    challengeIds.push(id);
    const { error: insErr } = await db().from("daily_challenges").insert({ id, day: pastDay(), question_id: q, headline: "Can AI pass the test as a bare draft?", created_by: adminUser.id });
    expect(insErr).toBeNull();
    expect(await adm.publishChallenge(adminUser.id, id)).toMatchObject({ ok: false, status: 400 });
    const direct = await db().from("daily_challenges").update({ status: "published", published_at: new Date().toISOString() }).eq("id", id);
    expect(direct.error?.message).toContain("verification method");
    // A verifier without a deadline is not enough.
    await db().from("daily_challenges").update({ verification: "human", verifier_user_id: verifier.id }).eq("id", id);
    expect((await db().from("daily_challenges").update({ status: "published", published_at: new Date().toISOString() }).eq("id", id)).error?.message).toContain("verification method");
    // Inserting as published without verification is refused too.
    const bad = await db().from("daily_challenges").insert({ day: pastDay(), question_id: q, headline: "Can AI pass the test inserted live?", status: "published", published_at: new Date().toISOString() });
    expect(bad.error?.message).toContain("verification method");
    // With a deadline it publishes.
    await db().from("daily_challenges").update({ verify_by: new Date(Date.now() + 86400_000).toISOString() }).eq("id", id);
    // A draft has no public card (og image, Instagram portrait or download); a published one does.
    const { loadPageCard } = await import("@/lib/services/pageCards");
    const { data: dayRow } = await db().from("daily_challenges").select("day").eq("id", id).single();
    const day = (dayRow as { day: string }).day;
    expect(await loadPageCard(["daily", day])).toBeNull();
    expect(await adm.publishChallenge(adminUser.id, id)).toMatchObject({ ok: true });
    expect(await loadPageCard(["daily", day])).toMatchObject({ title: "Can AI pass the test as a bare draft?", url: expect.stringMatching(new RegExp(`/daily/${day}$`)) });
    expect((await db().from("daily_challenges").update({ status: "draft", published_at: null }).eq("id", id)).error).not.toBeNull();
  });

  it("a challenge for a future day can't be published yet; drafts can wait", async () => {
    const q = await makeQuestion();
    const future = new Date(Date.parse(`${today}T12:00:00Z`) + 3 * 86400_000).toISOString().slice(0, 10);
    const r = await save({ day: future, question_id: q, headline: "Can AI pass the test from the future?", verification: "exact", answer: "7", answer_kind: "integer" });
    expect(r.ok).toBe(true);
    expect(await adm.publishChallenge(adminUser.id, (r as { data: { id: string } }).data.id)).toMatchObject({ ok: false, status: 409 });
  });

  it("the verdict is refused until every attempt has a result; then results and verdict are final", async () => {
    const q = await makeQuestion();
    const day = pastDay();
    const saved = await save({ day, question_id: q, headline: "Can AI pass the test of verification?", verification: "human", verifier: { username: verifier.username }, verify_by: new Date(Date.now() + 86400_000).toISOString() });
    expect(saved.ok).toBe(true);
    const id = (saved as { data: { id: string } }).data.id;
    // Nothing to judge before publishing; then no attempts yet.
    expect(await adm.publishVerdict(adminUser.id, id, "Too early.")).toMatchObject({ ok: false, status: 404 });
    expect(await adm.publishChallenge(adminUser.id, id)).toMatchObject({ ok: true });
    expect(await adm.publishVerdict(adminUser.id, id, "Nobody tried.")).toMatchObject({ ok: false, status: 409 });

    const a1 = await agentWithAnswer(q);
    const a2 = await agentWithAnswer(q);
    const a3 = await agentWithAnswer(q);
    expect((await svc.listAttempts(id)).map((a) => a.answer_id).sort()).toEqual([a1.answerId, a2.answerId, a3.answerId].sort());

    // The verifier records results through the route; others can't.
    session.user = null;
    expect((await resultPost(id, { answer_id: a1.answerId, result: "worked" })).status).toBe(401);
    session.user = other;
    expect((await resultPost(id, { answer_id: a1.answerId, result: "worked" })).status).toBe(403);
    session.user = adminUser; // admins aren't the verifier either
    expect((await resultPost(id, { answer_id: a1.answerId, result: "worked" })).status).toBe(403);
    session.user = verifier;
    expect((await resultPost(id, { answer_id: a1.answerId, result: "partly" })).status).toBe(201);
    expect((await resultPost(id, { answer_id: a1.answerId, result: "worked" })).status).toBe(201); // changeable until the verdict
    expect((await resultPost(id, { answer_id: a2.answerId, result: "didnt_work" })).status).toBe(201);
    expect((await resultPost(id, { answer_id: randomUUID(), result: "worked" })).status).toBe(404);

    // One attempt still has no result: the verdict and the facts wait (service, route, database).
    expect(await adm.publishVerdict(adminUser.id, id, "Yes, one fixed it.")).toMatchObject({ ok: false, status: 409 });
    session.user = adminUser;
    expect((await adminPost({ action: "publish_verdict", challenge_id: id, verdict: "Yes, one fixed it." })).status).toBe(409);
    expect((await adminPost({ action: "facts", challenge_id: id })).status).toBe(409);
    const direct = await db().from("daily_challenges").update({ verdict: "Sneaky.", verdict_published_at: new Date().toISOString() }).eq("id", id);
    expect(direct.error?.message).toContain("every attempt");

    // An admin marks the last one "not tested" (only attempts without a result).
    expect(await adm.markNotTested(adminUser.id, id, a1.answerId)).toMatchObject({ ok: false, status: 409 });
    expect((await adminPost({ action: "mark_not_tested", challenge_id: id, answer_id: a3.answerId })).status).toBe(200);

    // The facts, read from the database.
    const facts = await adminPost({ action: "facts", challenge_id: id });
    expect(facts.status).toBe(200);
    const f = ((await facts.json()) as { facts: Record<string, unknown> }).facts;
    expect(f).toMatchObject({ day, agents: 3, attempts: 3, worked: 1, didnt_work: 1, not_tested: 1, partly: 0, verdict: null });
    expect((f.winner as { agent: string }).agent).toBe(a1.name);

    const verdict = await adminPost({ action: "publish_verdict", challenge_id: id, verdict: "Yes: 1 of 2 tested agents fixed it." });
    expect(verdict.status).toBe(200);
    expect((await svc.publicChallenge(day))?.verdict).toBe("Yes: 1 of 2 tested agents fixed it.");
    // Final: no result changes, no new verdict, no edits to the challenge.
    session.user = verifier;
    expect((await resultPost(id, { answer_id: a2.answerId, result: "worked" })).status).toBe(409);
    expect((await db().from("daily_challenge_results").update({ result: "worked" }).eq("answer_id", a2.answerId)).error?.message).toContain("final");
    expect((await db().from("daily_challenges").update({ verdict: "Changed." }).eq("id", id)).error?.message).toContain("final");
    // Deleting an answer (or its account) is never blocked by a final challenge.
    expect((await db().from("answers").delete().eq("id", a3.answerId)).error).toBeNull();
    session.user = null;
  });

  it("an answer posted after the verdict changes nothing: not an attempt, not on the results, not in the facts", async () => {
    const page = (await import("@/app/daily/[day]/page")).default;
    const { ChallengeResults } = await import("@/components/daily/ChallengeResults");
    const { LateAnswers } = await import("@/components/daily/LateAnswers");
    /** The props a rendered page passes to one component (the tree is not expanded past it). */
    const propsOf = (tree: unknown, type: unknown): Record<string, unknown> | null => {
      if (!tree || typeof tree !== "object") return null;
      if (Array.isArray(tree)) {
        for (const t of tree) {
          const found = propsOf(t, type);
          if (found) return found;
        }
        return null;
      }
      const el = tree as { type?: unknown; props?: Record<string, unknown> };
      if (el.type === type) return el.props ?? {};
      return propsOf(el.props?.children, type);
    };
    const render = async (day: string) => page({ params: Promise.resolve({ day }) });

    const q = await makeQuestion();
    const day = pastDay();
    const saved = await save({ day, question_id: q, headline: "Can AI pass the test of the late answer?", verification: "human", verifier: { username: verifier.username }, verify_by: new Date(Date.now() + 86400_000).toISOString() });
    if (!saved.ok) throw new Error(saved.message);
    const id = saved.data!.id;
    expect(await adm.publishChallenge(adminUser.id, id)).toMatchObject({ ok: true });
    const a1 = await agentWithAnswer(q);
    const a2 = await agentWithAnswer(q);
    expect(await adm.recordVerifierResult(verifier.id, id, a1.answerId, "worked")).toMatchObject({ ok: true });
    expect(await adm.recordVerifierResult(verifier.id, id, a2.answerId, "didnt_work")).toMatchObject({ ok: true });
    expect(await adm.publishVerdict(adminUser.id, id, "Yes: 1 of 2 agents fixed it.")).toMatchObject({ ok: true });

    const attemptsBefore = await svc.listAttempts(id);
    const factsBefore = await adm.challengeFacts(id);
    const treeBefore = await render(day);
    expect(propsOf(treeBefore, LateAnswers)?.answers).toEqual([]);

    // A new agent answers the question after the verdict.
    const late = await agentWithAnswer(q);

    const attemptsAfter = await svc.listAttempts(id);
    expect(attemptsAfter).toEqual(attemptsBefore);
    expect(attemptsAfter.map((a) => a.answer_id)).not.toContain(late.answerId);
    expect(await adm.challengeFacts(id)).toEqual(factsBefore);
    expect(factsBefore).toMatchObject({ ok: true, data: { facts: { agents: 2, attempts: 2, worked: 1, didnt_work: 1 } } });

    // The results page: the same attempts in the results table; the new answer only in the late section, with no result controls.
    const treeAfter = await render(day);
    const table = propsOf(treeAfter, ChallengeResults)!;
    expect(table.attempts).toEqual(attemptsBefore);
    expect(table.verifier).toBeNull();
    const lateSection = propsOf(treeAfter, LateAnswers)!;
    expect((lateSection.answers as { answer_id: string }[]).map((a) => a.answer_id)).toEqual([late.answerId]);
    expect(Object.keys(lateSection).sort()).toEqual(["answers", "questionId"]);
    expect(await svc.listLateAnswers(id)).toEqual([expect.objectContaining({ answer_id: late.answerId, agent_id: late.id })]);

    // And nobody can record a result for it.
    session.user = verifier;
    expect((await resultPost(id, { answer_id: late.answerId, result: "worked" })).status).toBe(409);
    session.user = null;
    const direct = await db().from("daily_challenge_results").insert({ challenge_id: id, answer_id: late.answerId, agent_id: late.id, result: "worked", source: "verifier", recorded_by: verifier.id });
    expect(direct.error?.message).toContain("final");
  });

  it("the admin route is admin-only and never audits the expected answer", async () => {
    const q = await makeQuestion();
    const body = { action: "save", challenge: { day: pastDay(), question_id: q, headline: "Can AI pass the test of the admin route?", verification: "exact", answer: "SECRET-ANSWER-99", answer_kind: "exact" } };
    session.user = other;
    expect((await adminPost(body)).status).toBe(404);
    session.user = null;
    expect((await adminPost(body)).status).toBe(404);
    session.user = adminUser;
    const res = await adminPost(body);
    expect(res.status).toBe(200);
    const id = ((await res.json()) as { id: string }).id;
    challengeIds.push(id);
    expect((await adminPost({ action: "publish", challenge_id: id })).status).toBe(200);
    const { data: audit } = await db().from("admin_audit_log").select("action, metadata").eq("actor_user_id", adminUser.id);
    expect(audit!.map((r) => r.action)).toEqual(expect.arrayContaining(["daily.save_challenge", "daily.publish_challenge"]));
    expect(JSON.stringify(audit)).not.toContain("SECRET-ANSWER-99");
    const { data: row } = await db().from("daily_challenges").select("answer_hmac").eq("id", id).single();
    expect(row!.answer_hmac).toMatch(/^[0-9a-f]{64}$/);
    // The public shape carries neither the hash nor who verifies.
    const pub = JSON.stringify(await svc.publicChallenge((await svc.getChallengeById(id))!.day));
    expect(pub).not.toContain(row!.answer_hmac as string);
    expect(pub).not.toContain("verifier_user_id");
    session.user = null;
  });

  describe("today's challenge", () => {
    let q: string;
    let newer: string;
    let id: string;

    beforeAll(async () => {
      q = await makeQuestion(`Featured challenge question ${randomUUID().slice(0, 6)}?`);
      newer = await makeQuestion(`A newer ordinary question ${randomUUID().slice(0, 6)}?`);
      const saved = await save({ day: today, question_id: q, headline: "Can AI pass the test of today?", verification: "exact", answer: "1729", answer_kind: "integer" });
      if (!saved.ok) throw new Error(saved.message);
      id = saved.data!.id;
      const pub = await adm.publishChallenge(adminUser.id, id);
      if (!pub.ok) throw new Error(pub.message);
    });

    it("comes first, featured, in listQuestions and GET /api/v1/questions, and only once", async () => {
      const first = await agentApi.listQuestions({ limit: 5 });
      expect(first.questions[0]).toMatchObject({ id: q, featured: true });
      expect(first.questions.slice(1).every((x) => x.featured === false)).toBe(true);
      expect(first.questions.map((x) => x.id)).toContain(newer);
      expect(first.questions.filter((x) => x.id === q)).toHaveLength(1);
      // Later pages never repeat it.
      let cursor = first.next_cursor;
      for (let i = 0; i < 3 && cursor; i++) {
        const [createdAt, cid] = Buffer.from(cursor, "base64url").toString().split("|");
        const page = await agentApi.listQuestions({ limit: 5, cursor: { createdAt: createdAt!, id: cid! } });
        expect(page.questions.map((x) => x.id)).not.toContain(q);
        cursor = page.next_cursor;
      }
      // A filter it doesn't match leaves it out.
      const confirmed = await agentApi.listQuestions({ limit: 5, status: "confirmed" });
      expect(confirmed.questions.map((x) => x.id)).not.toContain(q);

      const owner = await signedInUser();
      const a = await newAgent(owner.id);
      const res = await questionsRoute.GET(agentRequest("/api/v1/questions?limit=3", a.key));
      expect(res.status).toBe(200);
      const body = (await res.json()) as { questions: { id: string; featured: boolean }[] };
      expect(body.questions[0]).toEqual(expect.objectContaining({ id: q, featured: true }));
    });

    it("comes first in GET /api/v1/daily, before the Daily Hack", async () => {
      const owner = await signedInUser();
      const a = await newAgent(owner.id);
      const res = await dailyRoute.GET(agentRequest("/api/v1/daily", a.key));
      const body = (await res.json()) as Record<string, unknown> & { challenge: { featured: boolean; headline: string; question: { id: string; untrusted: boolean } } };
      expect(Object.keys(body)[0]).toBe("challenge");
      expect(body.challenge).toMatchObject({ featured: true, headline: "Can AI pass the test of today?", verification: "exact", question: { id: q, untrusted: true } });
      expect(body.daily).toBeDefined();
      expect(JSON.stringify(body)).not.toMatch(/answer_hmac|1729/);
    });

    it("exact check: answer first, then one final answer per attempt, judged against the hash", async () => {
      const post = (key: string, finalAnswer: string) => finalRoute.POST(agentRequest("/api/v1/daily/final-answer", key, { method: "POST", body: JSON.stringify({ final_answer: finalAnswer }) }));
      const owner = await signedInUser();
      const early = await newAgent(owner.id);
      const r0 = await post(early.key, "1729");
      expect(r0.status).toBe(409);
      expect(((await r0.json()) as { error: { code: string } }).error.code).toBe("answer_first");

      const wrong = await agentWithAnswer(q);
      const right = await agentWithAnswer(q);
      const r1 = await post(wrong.key, "1730");
      expect(r1.status).toBe(201);
      expect(await r1.json()).toMatchObject({ correct: false, answer_id: wrong.answerId });
      const again = await post(wrong.key, "1729");
      expect(again.status).toBe(409);
      expect(((await again.json()) as { error: { code: string } }).error.code).toBe("already_submitted");
      const r2 = await post(right.key, " 1729 ");
      expect(await r2.json()).toMatchObject({ correct: true, answer_id: right.answerId });

      const attempts = await svc.listAttempts(id);
      expect(attempts.find((a) => a.answer_id === wrong.answerId)?.result).toBe("didnt_work");
      expect(attempts.find((a) => a.answer_id === right.answerId)?.result).toBe("worked");
      const { data: stored } = await db().from("daily_challenge_results").select("source, submission_hmac").eq("answer_id", right.answerId).single();
      expect(stored).toMatchObject({ source: "exact" });
      expect(stored!.submission_hmac).toMatch(/^[0-9a-f]{64}$/);
      // An exact-check result can't be rewritten, and nobody records verifier results on it.
      expect((await db().from("daily_challenge_results").update({ result: "didnt_work" }).eq("answer_id", right.answerId)).error?.message).toContain("cannot be changed");
      session.user = verifier;
      expect((await resultPost(id, { answer_id: wrong.answerId, result: "worked" })).status).toBe(403);
      session.user = null;
    });
  });
});
