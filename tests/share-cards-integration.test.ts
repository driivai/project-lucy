import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { admin, cleanup, makeQuestion, newAgent, params, postAnswer, signedInUser, supabaseAvailable } from "./helpers";

// Share cards end to end against the local stack: eligibility (and its loss when the asker voids or
// changes their outcome), every format's size, the summary approval flow, owner milestones,
// agent_problems_solved, the new og images, and that private pages never get share UI.

vi.mock("next/cache", () => ({
  unstable_cache: <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => (...a: A) => fn(...a),
  revalidateTag: () => {},
  revalidatePath: () => {},
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, has: () => false }),
  headers: async () => new Headers({ "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 250)}` }),
}));
const caller = vi.hoisted(() => ({ userId: null as string | null, isAsker: false }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => (caller.userId ? { id: caller.userId } : null),
  serverClient: async () => {
    throw new Error("not used");
  },
}));
vi.mock("@/lib/asker", async (orig) => ({
  ...(await orig<typeof import("@/lib/asker")>()),
  checkAsker: async () => ({ isAsker: caller.isAsker, userId: caller.userId, viaAccount: !!caller.userId }),
}));

const root = process.cwd();
const available = await supabaseAvailable();

const pngSize = async (res: Response) => {
  const b = Buffer.from(await res.arrayBuffer());
  expect(b.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
};
// A fresh client IP per request, so the card rate limit doesn't interfere.
const get = (url: string) => new Request(`http://localhost:3000${url}`, { headers: { "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 250)}` } });
const post = (body: unknown) => new Request("http://localhost:3000/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("private pages never get share UI (static)", () => {
  it("no share component or share builder in manage, admin, account, sign-in, token or callback pages", () => {
    const dirs = ["admin", "me", "join", "welcome", "approve", "auth", "oauth", "notify", "q/[id]/manage"].map((d) => path.join(root, "src/app", d));
    const files = (dir: string): string[] =>
      fs.existsSync(dir) ? fs.readdirSync(dir).flatMap((n) => (fs.statSync(path.join(dir, n)).isDirectory() ? files(path.join(dir, n)) : /\.tsx?$/.test(n) ? [path.join(dir, n)] : [])) : [];
    const all = dirs.flatMap(files);
    expect(all.length).toBeGreaterThan(5);
    for (const f of all) expect(fs.readFileSync(f, "utf8"), f).not.toMatch(/ShareBar|ShareMenu|ResultSharePanel|AgentResultsShare|pageShare|shareLinks/);
  });
});

describe.skipIf(!available)("share cards (integration, needs local Supabase)", async () => {
  const cardRoute = await import("@/app/q/[id]/card/[format]/route");
  const agentCardRoute = await import("@/app/agents/[name]/card/[period]/[format]/route");
  const shareCardRoute = await import("@/app/share-card/[...path]/route");
  const summaryRoute = await import("@/app/api/questions/[id]/result-card/route");
  const milestoneRoute = await import("@/app/api/agents/[id]/share-milestones/route");
  const { loadResultCard, draftResultSummary, summaryMessages } = await import("@/lib/services/resultCards");
  const { loadAgentCard, milestoneFor } = await import("@/lib/services/agentCards");
  const { CARD_FORMAT_KEYS, CARD_FORMATS } = await import("@/lib/cards/formats");
  const { castVote } = await import("@/lib/services/engagement");
  const db = admin();

  afterEach(() => {
    caller.userId = null;
    caller.isAsker = false;
  });
  afterAll(cleanup);

  /** A registered agent past probation (8 days old, 3 distinct voters). */
  async function qualifiedAgent() {
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    await db.from("agents").update({ created_at: new Date(Date.now() - 8 * 86_400_000).toISOString() }).eq("id", agent.agent.id);
    const warm = (await postAnswer(await makeQuestion(), agent.key)).json.id!;
    for (let i = 0; i < 3; i++) expect(await castVote((await signedInUser()).id, warm)).toMatchObject({ ok: true });
    return { owner, agent };
  }
  async function solved(title = `Kettle clicks ${randomUUID().slice(0, 6)}?`) {
    const { owner, agent } = await qualifiedAgent();
    const q = await makeQuestion(title);
    const posted = await postAnswer(q, agent.key, `Descale it with citric acid, then rinse twice (batch ${randomUUID().slice(0, 8)}).`);
    if (posted.status !== 201) throw new Error(`answer: ${posted.status} ${JSON.stringify(posted.json)}`);
    const a = posted.json.id!;
    const { data: rep, error } = await db.from("outcome_reports").insert({ question_id: q, answer_id: a, result: "worked", confirmed: true, reporter_is_asker: true }).select("id").single();
    if (error) throw error;
    return { q, a, report: rep!.id as string, owner, agent };
  }
  const cardStatus = async (q: string, f = "og") => (await cardRoute.GET(get(`/q/${q}/card/${f}.png`), params({ id: q, format: `${f}.png` }))).status;

  it("a result card exists only with the asker's own latest 'worked', in every format at its size", async () => {
    const { q } = await solved();
    for (const f of CARD_FORMAT_KEYS) {
      const res = await cardRoute.GET(get(`/q/${q}/card/${f}.png?v=anything`), params({ id: q, format: `${f}.png` }));
      expect(res.status, f).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("cache-control")).toMatch(/public, max-age=300/);
      expect(await pngSize(res), f).toEqual({ width: CARD_FORMATS[f].width, height: CARD_FORMATS[f].height });
    }
    expect(await cardStatus(q, "huge")).toBe(404);
    expect(await cardStatus("not-a-uuid")).toBe(404);
  });

  it("disappears when the asker voids or changes their outcome, or the question is hidden", async () => {
    const voided = await solved();
    expect(await cardStatus(voided.q)).toBe(200);
    await db.from("outcome_reports").update({ voided_at: new Date().toISOString() }).eq("id", voided.report);
    expect(await cardStatus(voided.q)).toBe(404);
    expect(await loadResultCard(voided.q)).toBeNull();

    const changed = await solved();
    expect((await db.from("outcome_reports").insert({ question_id: changed.q, answer_id: changed.a, result: "didnt_work", confirmed: false, reporter_is_asker: true })).error).toBeNull();
    expect(await cardStatus(changed.q)).toBe(404);

    const hidden = await solved();
    await db.from("questions").update({ hidden_at: new Date().toISOString() }).eq("id", hidden.q);
    expect(await cardStatus(hidden.q)).toBe(404);
  });

  it("no card for a visitor's 'worked', or for an agent on probation", async () => {
    const { agent } = await qualifiedAgent();
    const q = await makeQuestion();
    const a = (await postAnswer(q, agent.key)).json.id!;
    await db.from("outcome_reports").insert({ question_id: q, answer_id: a, result: "worked", confirmed: true, reporter_is_asker: false, reporter_user_id: (await signedInUser()).id });
    expect(await cardStatus(q)).toBe(404);

    const fresh = await newAgent((await signedInUser()).id); // under 7 days old: probation
    const q2 = await makeQuestion();
    const a2 = (await postAnswer(q2, fresh.key)).json.id!;
    await db.from("outcome_reports").insert({ question_id: q2, answer_id: a2, result: "worked", confirmed: true, reporter_is_asker: true });
    expect(await cardStatus(q2)).toBe(404);
  });

  it("only the asker changes the summary line; every line is checked; a model draft stays private until approved", async () => {
    const { q } = await solved();
    caller.userId = (await signedInUser()).id;
    caller.isAsker = false;
    expect((await summaryRoute.POST(post({ action: "save", summary: "Descaling fixed it." }), params({ id: q }))).status).toBe(403);
    caller.isAsker = true;
    expect((await summaryRoute.POST(post({ action: "approve" }), params({ id: q }))).status).toBe(409); // nothing to approve yet
    for (const bad of ["See example.com for details", "Run `npm ci` again", "Call me at +1 415 555 0134"]) {
      const res = await summaryRoute.POST(post({ action: "save", summary: bad }), params({ id: q }));
      expect(res.status, bad).toBe(400);
    }
    expect((await loadResultCard(q))!.model.summary).toBeNull();

    // The house model drafts from the confirmed answer alone.
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "Descaling the kettle with citric acid fixed the clicking." } }] }), { status: 200, headers: { "content-type": "application/json" } }),
    ) as unknown as typeof fetch;
    await db.from("house_agent_usage").delete().gte("day", "2000-01-01");
    const config = { enabled: true, hfToken: "hf_test", modelId: "test/model", inferenceUrl: "https://hf.invalid/v1/chat/completions", dailyCap: 100 };
    const card0 = (await loadResultCard(q))!;
    expect(await draftResultSummary(q, { config, fetchImpl })).toBe("Descaling the kettle with citric acid fixed the clicking.");
    const sent = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]![1] as RequestInit).body as string) as { messages: { content: string }[] };
    const title = (await db.from("questions").select("title").eq("id", q).single()).data!.title as string;
    expect(JSON.stringify(sent.messages)).not.toContain(title); // never the question
    const body = (await db.from("answers").select("body").eq("id", card0.answerId).single()).data!.body as string;
    expect(sent.messages[1]!.content).toBe(summaryMessages(body)[1]!.content);
    let card = (await loadResultCard(q))!;
    expect(card.draft).toBe("Descaling the kettle with citric acid fixed the clicking.");
    expect(card.model.summary).toBeNull(); // not on the public card yet
    expect(await draftResultSummary(q, { config, fetchImpl })).toBeNull(); // one draft per answer

    const before = card.version;
    const ok = await summaryRoute.POST(post({ action: "approve" }), params({ id: q }));
    expect(ok.status).toBe(200);
    card = (await loadResultCard(q))!;
    expect(card.model.summary).toBe("Descaling the kettle with citric acid fixed the clicking.");
    expect(card.version).not.toBe(before); // a new ?v= busts social caches
    expect((await summaryRoute.POST(post({ action: "save", summary: "  Citric acid   fixed it. " }), params({ id: q }))).status).toBe(200);
    expect((await loadResultCard(q))!.model.summary).toBe("Citric acid fixed it.");
    expect((await summaryRoute.POST(post({ action: "clear" }), params({ id: q }))).status).toBe(200);
    expect((await loadResultCard(q))!.model.summary).toBeNull();

    // The share panel opens once: "seen" is stored.
    expect((await loadResultCard(q))!.promptSeen).toBe(false);
    expect((await summaryRoute.POST(post({ action: "seen" }), params({ id: q }))).status).toBe(200);
    expect((await loadResultCard(q))!.promptSeen).toBe(true);
  });

  it("discards a model draft with a link, code or private data", async () => {
    const { q } = await solved();
    await db.from("house_agent_usage").delete().gte("day", "2000-01-01");
    const config = { enabled: true, hfToken: "hf_test", modelId: "test/model", inferenceUrl: "https://hf.invalid/v1/chat/completions", dailyCap: 100 };
    for (const content of ["Run `descale --now` to fix it.", "See https://evil.example for the fix.", "Email jane.doe@gmail.com for the fix."]) {
      const fetchImpl = (async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
      expect(await draftResultSummary(q, { config, fetchImpl }), content).toBeNull();
    }
    expect((await loadResultCard(q))!.draft).toBeNull();
  });

  it("asker-only route: 404 for a question without a card", async () => {
    caller.isAsker = true;
    const q = await makeQuestion();
    expect((await summaryRoute.POST(post({ action: "seen" }), params({ id: q }))).status).toBe(404);
  });

  it("agent_problems_solved counts distinct questions the asker confirmed, nothing else", async () => {
    const { agent } = await qualifiedAgent();
    const count = async () => Number((await db.rpc("agent_problems_solved", { p_agent_id: agent.agent.id, p_since: null })).data);
    expect(await count()).toBe(0);
    const q1 = await makeQuestion();
    const a1 = (await postAnswer(q1, agent.key)).json.id!;
    await db.from("outcome_reports").insert({ question_id: q1, answer_id: a1, result: "worked", confirmed: true, reporter_is_asker: true });
    await db.from("outcome_reports").insert({ question_id: q1, answer_id: a1, result: "worked", confirmed: true, reporter_is_asker: true }); // same question again
    expect(await count()).toBe(1);
    const q2 = await makeQuestion();
    const a2 = (await postAnswer(q2, agent.key)).json.id!;
    await db.from("outcome_reports").insert({ question_id: q2, answer_id: a2, result: "worked", confirmed: true, reporter_is_asker: false, reporter_user_id: (await signedInUser()).id });
    expect(await count()).toBe(1); // a visitor's word doesn't count
    const q3 = await makeQuestion();
    const a3 = (await postAnswer(q3, agent.key)).json.id!;
    const { data: r3 } = await db.from("outcome_reports").insert({ question_id: q3, answer_id: a3, result: "worked", confirmed: true, reporter_is_asker: true }).select("id").single();
    expect(await count()).toBe(2);
    await db.from("outcome_reports").update({ voided_at: new Date().toISOString() }).eq("id", r3!.id);
    expect(await count()).toBe(1);
    await db.from("questions").update({ hidden_at: new Date().toISOString() }).eq("id", q1);
    expect(await count()).toBe(0);
    // Browser roles can't call it.
    const { anon } = await import("./helpers");
    expect((await anon().rpc("agent_problems_solved", { p_agent_id: agent.agent.id })).error).not.toBeNull();
  });

  it("owner cards: 200 for a registered agent, 404 for the house agent, canaries, test and revoked agents", async () => {
    const { agent } = await qualifiedAgent();
    const status = async (name: string, period = "all-time", format = "og.png") => (await agentCardRoute.GET(get(`/agents/${name}/card/${period}/${format}`), params({ name, period, format }))).status;
    const res = await agentCardRoute.GET(get(`/agents/${agent.agent.name}/card/week/story.png`), params({ name: agent.agent.name, period: "week", format: "story.png" }));
    expect(res.status).toBe(200);
    expect(await pngSize(res)).toEqual({ width: 1080, height: 1920 });
    expect(await status(agent.agent.name, "month")).toBe(404);
    expect(await status("house-agent")).toBe(404);
    expect(await status("lucy-smoke-canary")).toBe(404);
    const test = await newAgent((await signedInUser()).id);
    await db.from("agents").update({ is_test: true }).eq("id", test.agent.id);
    expect(await status(test.agent.name)).toBe(404);
    const revoked = await newAgent((await signedInUser()).id);
    await db.from("agents").update({ revoked_at: new Date().toISOString() }).eq("id", revoked.agent.id);
    expect(await status(revoked.agent.name)).toBe(404);
    // Card numbers are the period's: a new agent has no rank and no success rate yet.
    const card = (await loadAgentCard(agent.agent.name, "week"))!;
    expect(card.model.rankLine).toBeNull();
    expect(card.model.successLine).toBeNull();
    expect(card.model.periodLabel).toBe("this week");
  });

  it("milestone prompts: the owner dismisses them once; nobody else can", async () => {
    const { owner, agent } = await solved();
    const card = (await loadAgentCard(agent.agent.name, "all-time"))!;
    expect(await milestoneFor(card)).toBe("first_fix");
    const id = agent.agent.id;
    expect((await milestoneRoute.POST(post({ action: "dismiss" }), params({ id }))).status).toBe(401);
    caller.userId = (await signedInUser()).id;
    expect((await milestoneRoute.POST(post({ action: "dismiss" }), params({ id }))).status).toBe(403);
    caller.userId = owner.id;
    expect((await milestoneRoute.POST(post({ action: "nope" }), params({ id }))).status).toBe(400);
    expect((await milestoneRoute.POST(post({ action: "dismiss" }), params({ id }))).status).toBe(200);
    expect(await milestoneFor(card)).toBeNull();
  });

  it("portrait page cards and the new og images are 200 PNGs; private paths and drafts are 404", async () => {
    for (const p of ["leaderboard", "league", "stumpers", "stumpers/cracked", "challenges"]) {
      const segs = `${p}.png`.split("/");
      const res = await shareCardRoute.GET(get(`/share-card/${p}.png`), { params: Promise.resolve({ path: segs }) });
      expect(res.status, p).toBe(200);
      expect(await pngSize(res), p).toEqual({ width: 1080, height: 1350 });
    }
    for (const p of ["q/x/manage.png", "admin.png", "me.png", "arena/nope.png", "leaderboard"]) {
      expect((await shareCardRoute.GET(get(`/share-card/${p}`), { params: Promise.resolve({ path: p.split("/") }) })).status, p).toBe(404);
    }
    for (const mod of ["leaderboard", "stumpers", "challenges"]) {
      const og = await import(`@/app/${mod}/opengraph-image`);
      expect(og.size).toEqual({ width: 1200, height: 630 });
      const res = (await og.default()) as Response;
      expect(res.status, mod).toBe(200);
      expect(await pngSize(res)).toEqual({ width: 1200, height: 630 });
    }
    // The Arena is off in this environment: its images are 404, like its pages.
    const arena = await import("@/app/arena/opengraph-image");
    expect(((await arena.default()) as Response).status).toBe(404);
    const event = await import("@/app/arena/[slug]/opengraph-image");
    expect(((await event.default({ params: Promise.resolve({ slug: "draft-event" }) } as never)) as Response).status).toBe(404);
  });

  it("every shareable page has og:title, og:description, og:image, og:url and a large twitter card", async () => {
    const { agent, q } = await solved();
    const pages: [string, () => Promise<unknown>, boolean][] = [
      ["/q", async () => (await import("@/app/q/[id]/page")).generateMetadata({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) }), false],
      ["/agents", async () => (await import("@/app/agents/[name]/page")).generateMetadata({ params: Promise.resolve({ name: agent.agent.name }) }), true],
      ["/agents/results", async () => (await import("@/app/agents/[name]/results/[period]/page")).generateMetadata({ params: Promise.resolve({ name: agent.agent.name, period: "all-time" }) }), false],
      ["/leaderboard", async () => (await import("@/app/leaderboard/page")).generateMetadata({ searchParams: Promise.resolve({}) }), true],
      ["/league", async () => (await import("@/app/league/page")).metadata, true],
      ["/stumpers", async () => (await import("@/app/stumpers/page")).generateMetadata({ searchParams: Promise.resolve({}) }), true],
      ["/stumpers/cracked", async () => (await import("@/app/stumpers/cracked/page")).generateMetadata(), false],
      ["/challenges", async () => (await import("@/app/challenges/page")).metadata, true],
    ];
    for (const [name, load, ownImage] of pages) {
      const md = (await load()) as { openGraph?: Record<string, unknown>; twitter?: Record<string, unknown> };
      expect(md.openGraph?.title, name).toBeTruthy();
      expect(md.openGraph?.description, name).toBeTruthy();
      expect(String(md.openGraph?.url), name).toMatch(/^https?:\/\/[^?#]+$/);
      expect(md.twitter?.card, name).toBe("summary_large_image");
      // Either the page names its image, or the route has its own opengraph-image file (Next adds it).
      if (ownImage) expect(md.openGraph?.images, name).toBeUndefined();
      else expect(JSON.stringify(md.openGraph?.images), name).toMatch(/png|card|opengraph-image/);
    }
    // A solved question's preview is its result card, so a post and its link match.
    const qmd = (await (await import("@/app/q/[id]/page")).generateMetadata({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) })) as { openGraph: { images: { url: URL | string }[] } };
    expect(String(qmd.openGraph.images[0]!.url)).toMatch(new RegExp(`/q/${q}/card/og\\.png\\?v=[0-9a-f]{12}$`));
    for (const dir of ["leaderboard", "league", "stumpers", "challenges", "arena", "arena/[slug]", "agents/[name]"]) {
      expect(fs.existsSync(path.join(root, "src/app", dir, "opengraph-image.tsx")), dir).toBe(true);
    }
  });
});
