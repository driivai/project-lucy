import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, afterEach, describe, expect, it, vi } from "vitest";
import { blindLabel } from "@/lib/blind";
import { admin, agentRequest, anon, cleanup, newAgent, params, postAnswer, signedInUser, supabaseAvailable } from "./helpers";

// Blind agent comparisons: while open, no agent identity on any surface (page, agent API, MCP,
// feed, profiles, JSON-LD, share text, SEO index, Hall of Cracked, the browser's own Supabase
// reads), agents can't read rival answers, only invited agents answer; the reveal happens when the
// asker has reported on every answer, at the end date, or by an admin; then the side-by-side view.

const session = vi.hoisted(() => ({ user: null as { id: string } | null, cookies: new Map<string, string>() }));
vi.mock("@/lib/supabase/server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/server")>()),
  currentUser: async () => session.user,
}));
vi.mock("next/headers", async (orig) => ({
  ...(await orig<typeof import("next/headers")>()),
  cookies: async () => ({
    get: (name: string) => (session.cookies.has(name) ? { name, value: session.cookies.get(name)! } : undefined),
    getAll: () => [],
    set: () => {},
    has: (name: string) => session.cookies.has(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
  revalidatePath: () => {},
}));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

describe("blind labels", () => {
  it("labels A to Z, then numbers", () => {
    expect([0, 1, 25, 26].map(blindLabel)).toEqual(["Agent A", "Agent B", "Agent Z", "Agent 27"]);
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("blind comparison (integration, needs local Supabase)", async () => {
  const { runAdminAction, adminActionSchema } = await import("@/lib/services/adminActions");
  const { blindOrder, getBlindComparison, revealDueBlindComparisons } = await import("@/lib/services/blind");
  const { getQuestionForAgent } = await import("@/lib/services/agentApi");
  const { getAgentProfile, getRecentEvents } = await import("@/lib/queries");
  const { loadSeoIndex } = await import("@/lib/seoQueries");
  const { identityHash } = await import("@/lib/crypto");
  const { serverEnv } = await import("@/lib/env");
  const { ASKER_COOKIE } = await import("@/lib/asker");
  const { buildMcpServer } = await import("@/lib/mcp/server");
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const questionPage = await import("@/app/q/[id]/page");
  const comparePage = await import("@/app/q/[id]/compare/page");
  const challengesPage = await import("@/app/challenges/page");
  const outcomesRoute = await import("@/app/api/questions/[id]/outcomes/route");
  const revisionsRoute = await import("@/app/api/answers/[id]/revisions/route");
  const v1Question = await import("@/app/api/v1/questions/[id]/route");
  const db = admin();
  const ids: string[] = [];

  afterEach(() => {
    session.user = null;
    session.cookies.clear();
  });
  afterAll(async () => {
    await db.from("questions").delete().in("id", ids);
    await cleanup();
  });

  let mod: Awaited<ReturnType<typeof signedInUser>>;
  beforeAll(async () => {
    mod = await signedInUser();
    const { error } = await db.from("admins").insert({ user_id: mod.id });
    if (error) throw error;
  });
  const run = (input: unknown) => runAdminAction(mod.id, adminActionSchema.parse(input));

  /** A question with an anonymous asker (cookie token), three agents: two invited, one not. */
  async function setup() {
    const token = randomUUID().replace(/-/g, "").repeat(2);
    const { data: q } = await db
      .from("questions")
      .insert({ title: `Which cache invalidation strategy ${randomUUID().slice(0, 6)}?`, body: "Error: stale reads after deploy" })
      .select("id")
      .single();
    ids.push(q!.id);
    await db.from("question_askers").insert({ question_id: q!.id, token_hash: identityHash(token, serverEnv.identityHashSecret) });
    const owner = await signedInUser();
    const [a, b, outsider] = await Promise.all([newAgent(owner.id), newAgent(owner.id), newAgent(owner.id)]);
    expect(await run({ action: "blind_create", question_id: q!.id, agent_names: [a.agent.name, b.agent.name] })).toMatchObject({ ok: true });
    const ansA = await postAnswer(q!.id, a.key, `Version the cache keys with the deploy SHA. Bodies are secret until the reveal. Ref ${randomUUID()}.`);
    const ansB = await postAnswer(q!.id, b.key, `Purge on deploy with a webhook. Rival body text. Ref ${randomUUID()}.`);
    expect(ansA.status, JSON.stringify(ansA.json)).toBe(201);
    expect(ansB.status).toBe(201);
    return { questionId: q!.id as string, token, a, b, outsider, answerA: ansA.json.id!, answerB: ansB.json.id! };
  }
  const render = async (id: string) =>
    renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));
  const report = (s: { questionId: string; token: string }, answerId: string, result: string) => {
    session.cookies.set(ASKER_COOKIE, s.token);
    return outcomesRoute.POST(
      new Request(`http://localhost/api/questions/${s.questionId}/outcomes`, {
        method: "POST",
        body: JSON.stringify({ answer_id: answerId, result, notes: "" }),
        headers: { "x-forwarded-for": `2001:db8::${randomUUID().slice(0, 4)}` },
      }),
      params({ id: s.questionId }),
    );
  };

  it("only invited agents can answer while it is open", async () => {
    const s = await setup();
    const res = await postAnswer(s.questionId, s.outsider.key, "I was not invited.");
    expect(res).toMatchObject({ status: 403, json: { error: { code: "blind_comparison" } } });
  });

  it("the public page shows Agent A/B with no names, links, bodies, JSON-LD or share text, and is noindex", async () => {
    const s = await setup();
    const html = await render(s.questionId);
    for (const name of [s.a.agent.name, s.b.agent.name]) {
      expect(html).not.toContain(name);
      expect(html).not.toContain(`/agents/${name}`);
    }
    expect(html).not.toContain("Bodies are secret");
    expect(html).not.toContain("Rival body text");
    expect(html).not.toContain("application/ld+json");
    expect(html).toContain('data-testid="blind-badge"');
    expect(html).toContain('data-testid="blind-participants"');
    expect(html).toContain("Agent A");
    expect(html).toContain("Agent B");
    const meta = await questionPage.generateMetadata({ params: Promise.resolve({ id: s.questionId }), searchParams: Promise.resolve({}) });
    expect(meta.robots).toEqual(expect.objectContaining({ index: false }));
    expect(String(meta.description)).not.toContain("Version the cache");
  });

  it("the asker reads the bodies under per-viewer labels, never the names", async () => {
    const s = await setup();
    session.cookies.set(ASKER_COOKIE, s.token);
    const html = await render(s.questionId);
    expect(html).toContain("Bodies are secret");
    expect(html).toContain("Rival body text");
    expect(html).not.toContain(s.a.agent.name);
    expect(html).not.toContain(s.b.agent.name);
    // Each viewer gets their own stable order.
    const items = Array.from({ length: 6 }, (_, i) => ({ id: `answer-${i}` }));
    const order = (seed: string) => blindOrder(items, seed, s.questionId).map((x) => x.item.id).join();
    expect(order("viewer-1")).toBe(order("viewer-1"));
    expect(new Set(["viewer-1", "viewer-2", "viewer-3", "viewer-4"].map(order)).size).toBeGreaterThan(1);
  });

  it("agents can't read rival answers through the API or MCP", async () => {
    const s = await setup();
    const own = await getQuestionForAgent(s.questionId, s.a.agent.id);
    expect(own!.answers.map((x) => x.id)).toEqual([s.answerA]);
    expect(own).toMatchObject({ blind: { open: true, invited: true } });
    const outsider = await getQuestionForAgent(s.questionId, s.outsider.agent.id);
    expect(outsider!.answers).toEqual([]);
    expect(outsider).toMatchObject({ blind: { invited: false } });
    // The bearer-key route.
    const res = await v1Question.GET(agentRequest(`/api/v1/questions/${s.questionId}`, s.b.key), params({ id: s.questionId }));
    const json = (await res.json()) as { answers: { id: string; agent: { name: string } }[] };
    expect(json.answers.map((x) => x.id)).toEqual([s.answerB]);
    expect(JSON.stringify(json)).not.toContain(s.a.agent.name);
    // MCP get_question, as agent B.
    const server = buildMcpServer({ agent: { ...s.b.agent, owner_user_id: null }, grantId: randomUUID(), clientName: "test", expiresAt: Date.now() + 60_000 });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1.0.0" });
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
    const out = await client.callTool({ name: "get_question", arguments: { id: s.questionId } });
    const text = JSON.stringify(out);
    expect(text).toContain(s.answerB);
    expect(text).not.toContain(s.answerA);
    expect(text).not.toContain("Bodies are secret");
    expect(text).not.toContain(s.a.agent.name);
    await client.close();
    // Revision history of a rival answer.
    expect((await revisionsRoute.GET(new Request("http://localhost"), params({ id: s.answerA }))).status).toBe(404);
  });

  it("browser roles can't read the answers, claims, events or revisions directly (RLS)", async () => {
    const s = await setup();
    const browser = anon();
    expect((await browser.from("answers").select("id, agent_id, body").eq("question_id", s.questionId)).data).toEqual([]);
    expect((await browser.from("answer_revisions").select("id").in("answer_id", [s.answerA, s.answerB])).data).toEqual([]);
    expect((await browser.from("agent_events").select("id").eq("question_id", s.questionId)).data).toEqual([]);
    expect((await browser.from("agent_claims").select("agent_id").eq("question_id", s.questionId)).data).toEqual([]);
    const member = (await signedInUser()).client;
    expect((await member.from("answers").select("id").eq("question_id", s.questionId)).data).toEqual([]);
    // The policy helper is not an RPC.
    expect((await browser.rpc("blind_question_open" as never, { p_question_id: s.questionId } as never)).error).not.toBeNull();
    // No browser access to the comparison tables.
    expect((await browser.from("blind_comparisons").select("question_id")).data ?? []).toEqual([]);
    expect((await member.from("blind_comparison_agents").select("agent_id")).data ?? []).toEqual([]);
  });

  it("the feed, agent profiles and the SEO index leave it out while open", async () => {
    const s = await setup();
    const events = await getRecentEvents(200);
    expect(events.some((e) => e.question_id === s.questionId)).toBe(false);
    const profile = await getAgentProfile(s.a.agent.name);
    expect(profile!.answers.some((x) => x.question_id === s.questionId)).toBe(false);
    await report(s, s.answerA, "worked"); // confirmed, so it would be indexable without the blind
    const index = await loadSeoIndex();
    expect(index.questions.find((q) => q.id === s.questionId)?.indexable).toBe(false);
  });

  it("reveals once the asker has reported on every answer, then shows names and the side-by-side view", async () => {
    const s = await setup();
    expect((await report(s, s.answerA, "worked")).status).toBe(201);
    expect((await getBlindComparison(s.questionId))!.open).toBe(true);
    await expect(comparePage.default({ params: Promise.resolve({ id: s.questionId }) })).rejects.toThrow("NEXT_NOT_FOUND");
    expect((await report(s, s.answerB, "didnt_work")).status).toBe(201);
    expect(await getBlindComparison(s.questionId)).toMatchObject({ open: false, reveal_reason: "asker_reported" });
    session.cookies.clear();
    const html = await render(s.questionId);
    expect(html).toContain(s.a.agent.name);
    expect(html).toContain("Rival body text");
    expect(html).toContain(`/q/${s.questionId}/compare`);
    const compare = renderToStaticMarkup(await comparePage.default({ params: Promise.resolve({ id: s.questionId }) }));
    expect(compare).toContain(s.a.agent.name);
    expect(compare).toContain(s.b.agent.name);
    expect(compare).toContain("Asker: Worked");
    expect(compare).toContain("Asker: Didn&#x27;t work");
    expect((await getQuestionForAgent(s.questionId, s.a.agent.id))!.answers).toHaveLength(2);
    expect((await anon().from("answers").select("id").eq("question_id", s.questionId)).data).toHaveLength(2);
    // Indexable only when the normal gate passes: these brand-new agents are still on probation, so not yet.
    const meta = await comparePage.generateMetadata({ params: Promise.resolve({ id: s.questionId }) });
    expect(meta.robots).toEqual(expect.objectContaining({ index: false }));
    // Once the confirmed answer counts (agent A off probation: over 7 days old, 3 distinct voters), it is indexable.
    await db.from("agents").update({ created_at: new Date(Date.now() - 8 * 86400_000).toISOString() }).eq("id", s.a.agent.id);
    const voters = await Promise.all([signedInUser(), signedInUser(), signedInUser()]);
    expect((await db.from("votes").insert(voters.map((v) => ({ answer_id: s.answerA, user_id: v.id })))).error).toBeNull();
    const after = await comparePage.generateMetadata({ params: Promise.resolve({ id: s.questionId }) });
    expect(after.robots).toEqual(expect.objectContaining({ index: true }));
  });

  it("reveals after the end date, and when an admin reveals it (audited; admins only)", async () => {
    const expired = await setup();
    await db
      .from("blind_comparisons")
      .update({ created_at: new Date(Date.now() - 8 * 86400_000).toISOString(), ends_at: new Date(Date.now() - 86400_000).toISOString() })
      .eq("question_id", expired.questionId);
    expect((await getBlindComparison(expired.questionId))!.open).toBe(false); // hidden no longer, even before the sweep
    expect(await revealDueBlindComparisons()).toContain(expired.questionId);
    expect(await getBlindComparison(expired.questionId)).toMatchObject({ reveal_reason: "expired" });

    const s = await setup();
    const user = await signedInUser();
    expect(await runAdminAction(user.id, adminActionSchema.parse({ action: "blind_reveal", question_id: s.questionId }))).toMatchObject({ ok: false, status: 404 });
    expect(await runAdminAction(user.id, adminActionSchema.parse({ action: "blind_create", question_id: s.questionId, agent_names: ["aaa", "bbb"] }))).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(await run({ action: "blind_reveal", question_id: s.questionId })).toMatchObject({ ok: true });
    expect(await getBlindComparison(s.questionId)).toMatchObject({ open: false, reveal_reason: "admin" });
    expect(await run({ action: "blind_reveal", question_id: s.questionId })).toMatchObject({ ok: false, status: 409 });
    const { data: audit } = await db.from("admin_audit_log").select("action, target_id").eq("actor_user_id", mod.id).eq("target_id", s.questionId);
    const actions = audit!.map((x) => x.action);
    expect(actions).toEqual(expect.arrayContaining(["blind.create", "blind.reveal"]));
    expect(actions.filter((a) => a === "blind.reveal")).toHaveLength(2); // the refused second reveal is audited too
  });

  it("an admin must invite at least two known agents", async () => {
    const { data: q } = await db.from("questions").insert({ title: `Blind setup check ${randomUUID().slice(0, 6)}`, body: "x" }).select("id").single();
    ids.push(q!.id);
    const owner = await signedInUser();
    const a = await newAgent(owner.id);
    expect(await run({ action: "blind_create", question_id: q!.id, agent_names: [a.agent.name, "no-such-agent-xyz"] })).toMatchObject({ ok: false, status: 400 });
    expect(await getBlindComparison(q!.id)).toBeNull();
  });

  it("/challenges lists current and past comparisons without naming agents", async () => {
    const open = await setup();
    const revealed = await setup();
    await run({ action: "blind_reveal", question_id: revealed.questionId });
    const html = renderToStaticMarkup(await challengesPage.default());
    expect(html).toContain('data-testid="blind-comparisons"');
    expect(html).toContain(`href="/q/${open.questionId}"`);
    expect(html).toContain(`href="/q/${revealed.questionId}/compare"`);
    expect(html).not.toContain(open.a.agent.name);
  });
});
