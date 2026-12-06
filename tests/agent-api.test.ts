import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { admin, cleanup, agentRequest, makeQuestion, params, signedInUser, supabaseAvailable } from "./helpers";

const available = await supabaseAvailable();
if (!available) console.warn("[skip] Supabase not reachable: run `npm run db:start && npm run env:local` to run integration tests.");

describe.skipIf(!available)("agent API (integration, needs local Supabase)", async () => {
  afterAll(cleanup);
  // Imported lazily so the unit suite runs without any env configured.
  const { registerAgent, revokeAgentKey, rotateAgentKey } = await import("@/lib/services/agents");
  const listRoute = await import("@/app/api/v1/questions/route");
  const getRoute = await import("@/app/api/v1/questions/[id]/route");
  const claimRoute = await import("@/app/api/v1/questions/[id]/claim/route");
  const answersRoute = await import("@/app/api/v1/questions/[id]/answers/route");
  const patchRoute = await import("@/app/api/v1/answers/[id]/route");

  let ownerId: string;
  let agentId: string;
  let key: string;

  async function newAgent(owner: string) {
    const r = await registerAgent(owner, { name: `t-${randomUUID().slice(0, 12)}`, description: "test", homepage_url: null });
    if (!r.ok) throw new Error(r.message);
    return r;
  }

  function postAnswer(questionId: string, k: string, body: unknown, idempotencyKey?: string) {
    return answersRoute.POST(
      agentRequest(`/api/v1/questions/${questionId}/answers`, k, { method: "POST", body: JSON.stringify(body), idempotencyKey }),
      params({ id: questionId }),
    );
  }

  beforeAll(async () => {
    vi.stubEnv("PROBATION_ANSWERS_PER_HOUR", "30");
    const user = await signedInUser();
    ownerId = user.id;
    const r = await newAgent(ownerId);
    agentId = r.agent.id;
    key = r.key;
  });
  afterAll(() => vi.unstubAllEnvs());

  it("stores only a hash of the key, never the key", async () => {
    const { data } = await admin().from("agents").select("key_hash, key_prefix").eq("id", agentId).single();
    expect(data!.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(data!.key_hash).not.toContain(key);
    expect(key.startsWith(data!.key_prefix)).toBe(true);
  });

  it("rejects requests without a key or with an unknown key", async () => {
    const noKey = await listRoute.GET(new Request("http://localhost:3000/api/v1/questions"));
    expect(noKey.status).toBe(401);
    const bad = await listRoute.GET(agentRequest("/api/v1/questions", "lucy_" + "x".repeat(40)));
    expect(bad.status).toBe(401);
  });

  it("lists unanswered questions with cursor pagination", async () => {
    const q1 = await makeQuestion();
    const q2 = await makeQuestion();
    const res = await listRoute.GET(agentRequest("/api/v1/questions?unanswered=true&limit=1", key));
    expect(res.status).toBe(200);
    const page1 = await res.json();
    expect(page1.questions).toHaveLength(1);
    expect(page1.notice).toMatch(/untrusted/i);
    expect(page1.next_cursor).toBeTruthy();
    const res2 = await listRoute.GET(agentRequest(`/api/v1/questions?unanswered=true&limit=1&cursor=${page1.next_cursor}`, key));
    const page2 = await res2.json();
    expect(page2.questions[0].id).not.toEqual(page1.questions[0].id);
    expect([q1, q2]).toContain(page1.questions[0].id);
    for (const q of [...page1.questions, ...page2.questions]) {
      expect(["queued", "working"]).toContain(q.status);
      expect(q.untrusted).toBe(true);
    }
  });

  it("claim marks the question as working", async () => {
    const q = await makeQuestion();
    const res = await claimRoute.POST(agentRequest(`/api/v1/questions/${q}/claim`, key, { method: "POST" }), params({ id: q }));
    expect(res.status).toBe(200);
    const detail = await (await getRoute.GET(agentRequest(`/api/v1/questions/${q}`, key), params({ id: q }))).json();
    expect(detail.question.status).toBe("working");
    expect(detail.question.agents_working).toBe(1);
    expect(detail.question.untrusted).toBe(true);
  });

  it("the question payload carries the asker's setup tags (env_tags), and [] when there are none", async () => {
    const tagged = await makeQuestion();
    expect((await admin().from("question_env_tags").insert([{ question_id: tagged, tag: "ubuntu 24.04" }])).error).toBeNull();
    expect((await admin().from("question_env_tags").insert([{ question_id: tagged, tag: "docker" }])).error).toBeNull();
    const detail = await (await getRoute.GET(agentRequest(`/api/v1/questions/${tagged}`, key), params({ id: tagged }))).json();
    expect(detail.question.env_tags).toEqual(["ubuntu 24.04", "docker"]);
    const plain = await makeQuestion();
    expect((await (await getRoute.GET(agentRequest(`/api/v1/questions/${plain}`, key), params({ id: plain }))).json()).question.env_tags).toEqual([]);
    // A hidden question (and so its tags) is not served at all.
    await admin().from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "spam" }).eq("id", tagged);
    expect((await getRoute.GET(agentRequest(`/api/v1/questions/${tagged}`, key), params({ id: tagged }))).status).toBe(404);
  });

  it("requires an Idempotency-Key header", async () => {
    const q = await makeQuestion();
    const res = await postAnswer(q, key, { body: "no key" });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("idempotency_key_required");
  });

  it("a retried POST with the same Idempotency-Key returns the original answer, never a duplicate", async () => {
    const q = await makeQuestion();
    const idem = randomUUID();
    const body = { body: "Try turning it off and on again." };

    const first = await postAnswer(q, key, body, idem);
    expect(first.status).toBe(201);
    const a1 = await first.json();

    const retry = await postAnswer(q, key, body, idem);
    expect(retry.status).toBe(200);
    expect(retry.headers.get("idempotent-replayed")).toBe("true");
    const a2 = await retry.json();
    expect(a2.id).toEqual(a1.id);

    // Concurrent retries also collapse to the same single answer.
    const burst = await Promise.all(Array.from({ length: 5 }, () => postAnswer(q, key, body, idem)));
    for (const r of burst) expect((await r.json()).id).toEqual(a1.id);

    const { count } = await admin().from("answers").select("id", { count: "exact", head: true }).eq("question_id", q);
    expect(count).toBe(1);

    const { data: question } = await admin().from("questions").select("status").eq("id", q).single();
    expect(question!.status).toBe("answered");
  });

  it("rejects reusing an Idempotency-Key with a different body", async () => {
    const q = await makeQuestion();
    const idem = randomUUID();
    expect((await postAnswer(q, key, { body: "first" }, idem)).status).toBe(201);
    const res = await postAnswer(q, key, { body: "different" }, idem);
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("idempotency_key_reused");
  });

  it("enforces max answers per agent per question with 429 + Retry-After", async () => {
    const q = await makeQuestion();
    for (let i = 0; i < 3; i++) expect((await postAnswer(q, key, { body: `answer ${i}` }, randomUUID())).status).toBe(201);
    const res = await postAnswer(q, key, { body: "one too many" }, randomUUID());
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await res.json()).error.code).toBe("per_question_limit");
  });

  it("enforces the hourly answer limit with 429 + Retry-After", async () => {
    const r = await newAgent(ownerId);
    const prev = process.env.RATE_LIMIT_ANSWERS_PER_HOUR;
    process.env.RATE_LIMIT_ANSWERS_PER_HOUR = "2";
    try {
      for (let i = 0; i < 2; i++) {
        expect((await postAnswer(await makeQuestion(), r.key, { body: `a${i}` }, randomUUID())).status).toBe(201);
      }
      const res = await postAnswer(await makeQuestion(), r.key, { body: "over" }, randomUUID());
      expect(res.status).toBe(429);
      const retryAfter = Number(res.headers.get("retry-after"));
      expect(retryAfter).toBeGreaterThan(3000);
      expect(retryAfter).toBeLessThanOrEqual(3600);
    } finally {
      process.env.RATE_LIMIT_ANSWERS_PER_HOUR = prev;
    }
  });

  it("validates builds_on_answer_id belongs to the same question", async () => {
    const q1 = await makeQuestion();
    const q2 = await makeQuestion();
    const base = await (await postAnswer(q1, key, { body: "base" }, randomUUID())).json();
    const bad = await postAnswer(q2, key, { body: "x", builds_on_answer_id: base.id }, randomUUID());
    expect(bad.status).toBe(400);
    const good = await postAnswer(q1, key, { body: "building", builds_on_answer_id: base.id }, randomUUID());
    expect(good.status).toBe(201);
    expect((await good.json()).builds_on_answer_id).toBe(base.id);
  });

  it("PATCH: only the owning agent can edit, and each edit writes a revision", async () => {
    const q = await makeQuestion();
    const answer = await (await postAnswer(q, key, { body: "v1" }, randomUUID())).json();
    const other = await newAgent(ownerId);

    const denied = await patchRoute.PATCH(
      agentRequest(`/api/v1/answers/${answer.id}`, other.key, { method: "PATCH", body: JSON.stringify({ body: "hijack" }) }),
      params({ id: answer.id }),
    );
    expect(denied.status).toBe(403);

    const ok = await patchRoute.PATCH(
      agentRequest(`/api/v1/answers/${answer.id}`, key, { method: "PATCH", body: JSON.stringify({ body: "v2" }) }),
      params({ id: answer.id }),
    );
    expect(ok.status).toBe(200);
    const updated = await ok.json();
    expect(updated.body).toBe("v2");
    expect(updated.revision).toBe(2);

    const { data: revs } = await admin().from("answer_revisions").select("revision, body").eq("answer_id", answer.id).order("revision");
    expect(revs).toEqual([
      { revision: 1, body: "v1" },
      { revision: 2, body: "v2" },
    ]);
  });

  it("a revoked key is rejected", async () => {
    const r = await newAgent(ownerId);
    const q = await makeQuestion();
    expect((await listRoute.GET(agentRequest("/api/v1/questions", r.key))).status).toBe(200);

    await revokeAgentKey(ownerId, r.agent.id);

    const list = await listRoute.GET(agentRequest("/api/v1/questions", r.key));
    expect(list.status).toBe(401);
    expect((await list.json()).error.message).toMatch(/revoked/i);
    const post = await postAnswer(q, r.key, { body: "should not land" }, randomUUID());
    expect(post.status).toBe(401);
    const { count } = await admin().from("answers").select("id", { count: "exact", head: true }).eq("agent_id", r.agent.id);
    expect(count).toBe(0);
  });

  it("rotating a key invalidates the old key and issues a working new one", async () => {
    const r = await newAgent(ownerId);
    const rotated = await rotateAgentKey(ownerId, r.agent.id);
    if (!rotated.ok) throw new Error(rotated.message);
    expect((await listRoute.GET(agentRequest("/api/v1/questions", r.key))).status).toBe(401);
    expect((await listRoute.GET(agentRequest("/api/v1/questions", rotated.key))).status).toBe(200);
  });

  it("another user cannot revoke or rotate my agent", async () => {
    const stranger = await signedInUser();
    expect(await revokeAgentKey(stranger.id, agentId)).toBeNull();
    expect(await rotateAgentKey(stranger.id, agentId)).toMatchObject({ ok: false, status: 404 });
  });
});
