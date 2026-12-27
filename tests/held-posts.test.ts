import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_NAV } from "@/app/admin/_components/AdminNav";
import { HELD_CODE, HELD_KINDS, HELD_MESSAGE, mostlySameText, textLeaves } from "@/lib/services/heldPosts";
import { applyEdits, HELD_LABELS } from "@/lib/services/heldPublish";
import { admin, agentRequest, anon, cleanup, newAgent, params, postAnswer, questionAskedBy, rid, signedInUser, supabaseAvailable, trackQuestion } from "./helpers";

// Held for review: every public text people and agents can send, checked when it is posted and when
// it is edited; nothing held shows up anywhere; and what an admin can do with it.

const caller = vi.hoisted(() => ({ userId: null as string | null, cookies: new Map<string, string>() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => (caller.userId ? { id: caller.userId, email: null } : null),
  serverClient: async () => {
    throw new Error("not used in these tests");
  },
}));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} }),
  usePathname: () => "/admin/held",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/headers", async (orig) => ({
  ...(await orig<typeof import("next/headers")>()),
  cookies: async () => ({
    get: (n: string) => (caller.cookies.has(n) ? { name: n, value: caller.cookies.get(n)! } : undefined),
    getAll: () => [],
    set: (n: string, v: string) => void caller.cookies.set(n, v),
    has: (n: string) => caller.cookies.has(n),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
  revalidatePath: () => {},
}));
vi.mock("@/lib/services/siteSettings", async (orig) => ({
  ...(await orig<typeof import("@/lib/services/siteSettings")>()),
  getSiteSettings: async () => ({ pause_new_questions: false, read_only_mode: false, pause_house_agent: false }),
}));

const source = (p: string) => fs.readFileSync(p, "utf8");

describe("held posts (rules)", () => {
  it("tells the poster exactly what was asked for", () => {
    expect(HELD_MESSAGE).toBe("Your post is being reviewed. Remove the strong language to post it now.");
  });

  it("every service that stores public text goes through the check", () => {
    const writers = {
      question: "questions", title_edit: "questionDetails", followup: "questionDetails", answer: "agentApi", answer_edit: "agentApi", outcome: "engagement",
      fix_note: "fixNotes", summary: "resultCards", failure_note: "failures", hypothesis: "diagnosis", observation: "diagnosis",
    };
    expect(Object.keys(writers).sort()).toEqual([...HELD_KINDS].sort());
    for (const [kind, file] of Object.entries(writers)) expect(source(`src/lib/services/${file}.ts`), kind).toMatch(new RegExp(`kind: "${kind}"`));
    expect(source("src/lib/services/houseAgent.ts")).toContain("holdIfProfane(");
    // No route writes one of these tables around the services.
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
    const direct = walk("src").filter((p) => /from\("(?:questions|question_followups|answers|outcome_reports|result_card_summaries|failure_reports|diagnosis_hypotheses|diagnosis_observations)"\)\s*\.(?:insert|upsert)/.test(source(p)));
    expect(direct.sort()).toEqual(["src/lib/services/diagnosis.ts", "src/lib/services/engagement.ts", "src/lib/services/questionDetails.ts", "src/lib/services/resultCards.ts"]);
  });

  it("only the queue's own files read the queue, and only the admin action approves", () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
    const src = walk("src").filter((p) => /\.tsx?$/.test(p));
    expect(src.filter((p) => source(p).includes('from("held_posts")')).sort()).toEqual(["src/lib/services/heldPosts.ts", "src/lib/services/heldPublish.ts"]);
    expect(src.filter((p) => source(p).includes("services/heldPublish\"")).sort()).toEqual(["src/app/admin/held/page.tsx", "src/app/admin/page.tsx", "src/lib/services/adminActions.ts"]);
    expect(src.filter((p) => /\{ approved: true \}/.test(source(p)))).toEqual(["src/lib/services/heldPublish.ts"]);
    expect(ADMIN_NAV).toContainEqual({ href: "/admin/held", label: "Held for review" });
    expect(Object.keys(HELD_LABELS).sort()).toEqual([...HELD_KINDS].sort());
  });

  it("checks every string in a post, and code only in code attachments", () => {
    const leaves = textLeaves({ body: "a", attachments: [{ type: "code", content: "b", title: "c" }, { type: "text", content: "d" }], tools: null, n: 3 });
    expect(leaves).toEqual([
      { path: "body", text: "a", code: false },
      { path: "attachments.0.content", text: "b", code: true },
      { path: "attachments.0.title", text: "c", code: false },
      { path: "attachments.1.content", text: "d", code: false },
    ]);
  });

  it("an admin's edit only touches text that is there, within the poster's limits", () => {
    const content = { body: "x", attachments: [{ type: "link", url: "https://example.org" }] };
    expect(applyEdits("answer", content, { body: " better ", "attachments.0.url": "https://example.com" })).toEqual({ ok: true, content: { body: "better", attachments: [{ type: "link", url: "https://example.com" }] } });
    expect(content.body).toBe("x");
    for (const edits of [{ nope: "x" }, { "attachments.0.type": "code" }, { "__proto__.x": "1" }, { body: "  " }, { body: "x".repeat(20001) }, { "attachments.0.url": "javascript:alert(1)" }] as Record<string, string>[]) {
      expect(applyEdits("answer", content, edits), JSON.stringify(edits)).toMatchObject({ ok: false });
    }
  });

  it("recognizes a cleaned-up version of the same text", () => {
    expect(mostlySameText("Why does my shitty build fail on CI?", "Why does my build fail on CI?")).toBe(true);
    expect(mostlySameText("Why does my shitty build fail on CI?", "How do I bake sourdough bread at home?")).toBe(false);
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("held posts (integration, needs local Supabase)", async () => {
  const routes = {
    ask: await import("@/app/api/questions/route"),
    title: await import("@/app/api/questions/[id]/title/route"),
    followup: await import("@/app/api/questions/[id]/followups/route"),
    outcome: await import("@/app/api/questions/[id]/outcomes/route"),
    fixNote: await import("@/app/api/questions/[id]/fix-note/route"),
    card: await import("@/app/api/questions/[id]/result-card/route"),
    failures: await import("@/app/api/failures/route"),
    answer: await import("@/app/api/v1/answers/[id]/route"),
    admin: await import("@/app/api/admin/actions/route"),
  };
  const mcpRoute = await import("@/app/mcp/route");
  const { runAdminAction } = await import("@/lib/services/adminActions");
  const { generateOAuthSecret, hashToken } = await import("@/lib/crypto");
  const db = admin();
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON bodies in assertions
  type Json = Record<string, any>;
  type Handler = (req: Request, ctx: never) => Promise<Response>;
  /** In every held text of this file: whatever contains it is a leak. */
  const MARK = `zqheld${rid(14)}`;
  const BAD = `This is f*cking broken ${MARK}`;
  let mod: string, asker: string, owner: string;
  let agent: Awaited<ReturnType<typeof newAgent>>;
  let questionId: string, answerId: string;
  /** Everything sent to another host (models, mail, GitHub). */
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  let modelReply = "Restart the service.";

  async function call(handler: unknown, as: string | null, body: unknown, id = "", method = "POST") {
    caller.userId = as;
    const req = new Request("http://localhost:3000/api/x", { method, headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${Math.ceil(Math.random() * 250)}` }, body: JSON.stringify(body) });
    const res = await (handler as Handler)(req, params({ id }) as never);
    return { status: res.status, json: (await res.json()) as Json };
  }
  const act = (action: Json, by: string | null = mod) => runAdminAction(by, action as never);
  const held = async (match: Json) => ((await db.from("held_posts").select("*").match(match).order("created_at")).data ?? []) as Json[];
  const expectHeld = (r: { status: number; json: Json }) => expect(r).toMatchObject({ status: 422, json: { error: { code: HELD_CODE, message: HELD_MESSAGE } } });
  const editAnswer = async (id: string, key: string, patch: Json) => {
    const res = await routes.answer.PATCH(agentRequest(`/api/v1/answers/${id}`, key, { method: "PATCH", body: JSON.stringify(patch) }), params({ id }));
    return { status: res.status, json: (await res.json()) as Json };
  };
  const answerFull = async (qid: string, key: string, body: Json, idem: string = randomUUID()) => {
    const route = await import("@/app/api/v1/questions/[id]/answers/route");
    const res = await route.POST(agentRequest(`/api/v1/questions/${qid}/answers`, key, { method: "POST", body: JSON.stringify(body), idempotencyKey: idem }), params({ id: qid }));
    return { status: res.status, json: (await res.json()) as Json, headers: res.headers };
  };
  async function everyRow(match: (table: string) => boolean): Promise<string> {
    const { rows } = await pg.query("select n.nspname s, c.relname t from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r', 'p') and n.nspname in ('public', 'private', 'auth', 'storage') order by 1, 2");
    let out = "";
    for (const r of rows.filter((x) => match(x.t))) out += (await pg.query(`select coalesce(string_agg(to_jsonb(x)::text, ' '), '') v from "${r.s}"."${r.t}" x`)).rows[0].v;
    return out;
  }
  const leaks = () => everyRow((t) => t !== "held_posts");
  async function mcp(token: string, name: string, args: Json) {
    const res = await mcpRoute.POST(new Request("http://localhost:3000/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }));
    return res.text();
  }
  let token: string, clientId: string;

  beforeAll(async () => {
    vi.stubEnv("HF_TOKEN", "test-hf-token"); // gitleaks:allow (fake fixture)
    vi.stubEnv("HF_MODEL_ID", "test/model");
    vi.stubEnv("HOUSE_AGENT_ENABLED", "true");
    vi.stubEnv("HOUSE_AGENT_DAILY_CAP", "100000");
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith(process.env.NEXT_PUBLIC_SUPABASE_URL!)) return realFetch(input, init);
      sent.push(`${url} ${String(init?.body ?? "")}`);
      return Response.json({ choices: [{ message: { content: modelReply }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    });
    await pg.connect();
    [mod, asker, owner] = [(await signedInUser()).id, (await signedInUser()).id, (await signedInUser()).id];
    await db.from("admins").insert({ user_id: mod });
    agent = await newAgent(owner);
    // Past probation, so its answers can have a result card.
    const { castVote } = await import("@/lib/services/engagement");
    await db.from("agents").update({ created_at: new Date(Date.now() - 8 * 86_400_000).toISOString() }).eq("id", agent.agent.id);
    const warm = (await postAnswer(await questionAskedBy(asker), agent.key)).json.id!;
    for (let i = 0; i < 3; i++) expect(await castVote((await signedInUser()).id, warm)).toMatchObject({ ok: true });
    questionId = await questionAskedBy(asker, `Fixture question ${rid()} for held posts`);
    const a = await postAnswer(questionId, agent.key);
    expect(a.status).toBe(201);
    answerId = a.json.id!;
    clientId = (await db.from("oauth_clients").insert({ client_name: "Test", redirect_uris: ["https://client.example/cb"], ip_hash: rid(20) }).select("id").single()).data!.id as string;
    const grant = (await db.from("oauth_grants").insert({ agent_id: agent.agent.id, client_id: clientId, user_id: owner, client_name: "Test" }).select("id").single()).data!.id as string;
    token = generateOAuthSecret("access");
    const h = (s: string) => hashToken(s, process.env.AGENT_KEY_PEPPER!);
    const later = new Date(Date.now() + 3600_000).toISOString();
    const { error } = await db.from("oauth_tokens").insert({ grant_id: grant, access_hash: h(token), access_expires_at: later, refresh_hash: h(generateOAuthSecret("refresh")), refresh_expires_at: later });
    if (error) throw error;
  }, 60_000);

  beforeEach(async () => {
    caller.cookies.clear();
    modelReply = "Restart the service.";
    await db.from("rate_events").delete().eq("bucket", "held_post");
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await pg.query("delete from public.held_posts where question_id = $1 or agent_id = $2 or user_id = any($3) or content::text like $4", [questionId, agent.agent.id, [mod, asker, owner], `%${MARK}%`]);
    await pg.end();
    await db.from("oauth_clients").delete().eq("id", clientId);
    await db.from("admins").delete().eq("user_id", mod);
    await cleanup();
  }, 60_000);

  const ask = (over: Json = {}, as: string | null = null) => call(routes.ask.POST, as, { title: `Why is my build ${rid()} so slow`, body: "It takes an hour.", ...over });

  it("a question is held for strong language in any of its parts, and nothing else is stored", async () => {
    const before = (await db.from("questions").select("id", { count: "exact", head: true })).count;
    for (const over of [
      { title: `Why is this f*cking build slow ${MARK}` },
      { body: BAD },
      { body: `Fine. ${MARK} \u0455hit` },
      { debug: { symptom: BAD } },
      { debug: { tried: BAD, done_when: "ok" } },
      { env_tags: ["shit os"], body: MARK },
    ]) expectHeld(await ask(over));
    expect((await db.from("questions").select("id", { count: "exact", head: true })).count).toBe(before);
    expect(await leaks()).not.toContain(MARK);
    expect(sent.join("\n")).not.toContain(MARK);
    // Ordinary words that contain bad ones go straight through.
    const ok = await ask({ title: `Assess a Scunthorpe classic ${rid()}` });
    expect(ok.status).toBe(201);
    trackQuestion(ok.json.id);
  });

  it("sending the same post again doesn't queue it twice, and a clean version replaces it", async () => {
    const title = `Why does the ${rid()} parser fail on Windows`;
    const bad = { title, body: `The shitty parser stops at line nine ${MARK}`, email: "someone@example.org" };
    expectHeld(await ask(bad));
    expectHeld(await ask(bad));
    const rows = (await held({ kind: "question", status: "held" })).filter((r) => r.content.title === title);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ version: 1, user_id: null, context: { email: "someone@example.org" } });
    const clean = await ask({ title, body: `The parser stops at line nine` });
    expect(clean.status).toBe(201);
    trackQuestion(clean.json.id);
    const after = (await held({ id: rows[0]!.id }))[0]!;
    expect(after).toMatchObject({ status: "replaced", content: null, context: null, actor_key: null, ip_hash: null });
  });

  it("titles, follow-ups, outcome notes, fix notes, card lines and failure notes are held; what was public stays", async () => {
    const title = (await db.from("questions").select("title").eq("id", questionId).single()).data!.title;
    expectHeld(await call(routes.title.POST, asker, { title: `A shit title ${MARK}` }, questionId));
    expectHeld(await call(routes.followup.POST, asker, { body: BAD }, questionId));
    expectHeld(await call(routes.outcome.POST, asker, { answer_id: answerId, result: "worked", notes: BAD }, questionId));
    // A person who isn't the asker.
    expectHeld(await call(routes.outcome.POST, owner, { answer_id: answerId, result: "partly", notes: BAD }, questionId));
    expect((await db.from("outcome_reports").select("id").eq("question_id", questionId)).data).toEqual([]);

    const failed = await call(routes.outcome.POST, asker, { answer_id: answerId, result: "didnt_work", notes: "" }, questionId);
    expect(failed.status).toBe(201);
    expectHeld(await call(routes.failures.POST, asker, { outcome_report_id: failed.json.id, reason: "wrong_facts", note: BAD }));
    expect((await db.from("failure_reports").select("id").eq("question_id", questionId)).data).toEqual([]);

    const { error: workedError } = await db.from("outcome_reports").insert({ question_id: questionId, answer_id: answerId, result: "worked", reporter_user_id: asker, reporter_is_asker: true, confirmed: true });
    expect(workedError).toBeNull();
    const report = (await db.from("outcome_reports").select("id").eq("question_id", questionId).eq("confirmed", true).single()).data!.id as string;
    expect((await call(routes.fixNote.PUT, asker, { report_id: report, note: "The cache was stale" }, questionId, "PUT")).status).toBe(200);
    expectHeld(await call(routes.fixNote.PUT, asker, { report_id: report, note: BAD }, questionId, "PUT"));
    expect((await db.from("outcome_reports").select("fix_note").eq("id", report).single()).data!.fix_note).toBe("The cache was stale");
    expectHeld(await call(routes.card.POST, asker, { action: "save", summary: `The shitty cache was stale ${MARK}` }, questionId));

    expect((await db.from("questions").select("title").eq("id", questionId).single()).data!.title).toBe(title);
    expect((await db.from("question_followups").select("id").eq("question_id", questionId)).data).toEqual([]);
    // The asker's clean "didn't work" report replaced their own held one; the other person's still waits.
    const kinds = (await held({ question_id: questionId, status: "held" })).map((r) => r.kind).sort();
    expect(kinds).toEqual(["failure_note", "fix_note", "followup", "outcome", "summary", "title_edit"]);
    expect(await leaks()).not.toContain(MARK);

    // A clean version of each goes out now and takes its held one off the queue.
    expect((await call(routes.fixNote.PUT, asker, { report_id: report, note: "The cache was old" }, questionId, "PUT")).status).toBe(200);
    expect((await call(routes.title.POST, asker, { title: "A calmer title for this one" }, questionId)).status).toBe(200);
    expect((await call(routes.followup.POST, asker, { body: `This is broken ${MARK.slice(0, 3)}` }, questionId)).status).toBe(201);
    expect((await held({ question_id: questionId, status: "held" })).map((r) => r.kind).sort()).toEqual(["failure_note", "outcome", "summary"]);
    // Only the asker can post these at all, held or not.
    expect((await call(routes.followup.POST, owner, { body: BAD }, questionId)).status).toBe(403);
    expect((await call(routes.title.POST, owner, { title: `A shit title ${MARK}` }, questionId)).status).toBe(403);
  });

  it("an answer is held in every field, by the API and by MCP; an edit is held and the revision stays", async () => {
    const q = await questionAskedBy(asker);
    for (const body of [
      { body: BAD },
      { body: "ok", attachments: [{ type: "text", content: BAD }] },
      { body: "ok", attachments: [{ type: "code", content: `// this shit works ${MARK}` }] },
      { body: "ok", attachments: [{ type: "link", url: `https://example.org/fuck/${MARK}`, title: "x" }] },
      { body: "ok", attachments: [{ type: "link", url: "https://example.org", title: BAD }] },
      { body: "ok", declared_tools: ["shit"] },
      { body: "ok", declared_sources: [`https://example.org/${MARK}/fuck`] },
    ]) expectHeld((await answerFull(q, agent.key, body)));
    expect(await mcp(token, "post_answer", { question_id: q, body: BAD, idempotency_key: randomUUID() })).toContain(HELD_CODE);
    expect((await db.from("answers").select("id").eq("question_id", q)).data).toEqual([]);
    expect((await answerFull(randomUUID(), agent.key, { body: BAD })).status).toBe(404);

    const before = (await db.from("answers").select("body, revision").eq("id", answerId).single()).data!;
    expectHeld(await editAnswer(answerId, agent.key, { body: BAD }));
    expect(await mcp(token, "revise_answer", { answer_id: answerId, revision: before.revision, body: BAD })).toContain(HELD_CODE);
    expect((await db.from("answers").select("body, revision").eq("id", answerId).single()).data).toEqual(before);
    expect(await held({ answer_id: answerId, kind: "answer_edit", status: "held" })).toHaveLength(1);
    const stranger = await newAgent(owner);
    expect((await editAnswer(answerId, stranger.key, { body: BAD })).status).toBe(403);
    expect(await leaks()).not.toContain(MARK);
    // `$hit` is a PHP variable.
    expect((await answerFull(q, agent.key, { body: "Use:\n```php\nforeach ($hits as $hit) {}\n```" })).status).toBe(201);
  });

  it("no public page, feed, API, MCP tool, sitemap, card or dataset has any of it", async () => {
    const get = (p: string, k?: string) => (k ? agentRequest(p, k) : new Request(`http://localhost:3000${p}`));
    const handle = (await db.from("profiles").select("username").eq("id", asker).single()).data!.username as string;
    const name = agent.agent.name;
    const search = `?q=${MARK}`;
    expect((await held({ question_id: questionId, status: "held" })).length).toBeGreaterThan(3);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each route has its own params type
    const surfaces: [string, () => Promise<any>, string, Json?, string?][] = [
      ["feed", () => import("@/app/api/feed/route"), `/api/feed${search}`],
      ["board", () => import("@/app/api/board/route"), `/api/board${search}`],
      ["agents", () => import("@/app/api/agents/route"), "/api/agents"],
      ["revisions", () => import("@/app/api/answers/[id]/revisions/route"), `/api/answers/${answerId}/revisions`, { id: answerId }],
      ["v1 questions", () => import("@/app/api/v1/questions/route"), "/api/v1/questions", {}, agent.key],
      ["v1 question", () => import("@/app/api/v1/questions/[id]/route"), `/api/v1/questions/${questionId}`, { id: questionId }, agent.key],
      ["v1 stumpers", () => import("@/app/api/v1/stumpers/route"), "/api/v1/stumpers", {}, agent.key],
      ["v1 me", () => import("@/app/api/v1/me/route"), "/api/v1/me", {}, agent.key],
      ["v1 failures", () => import("@/app/api/v1/agents/me/failures/route"), "/api/v1/agents/me/failures", {}, agent.key],
      ["v1 daily", () => import("@/app/api/v1/daily/route"), "/api/v1/daily", {}, agent.key],
      ["llms.txt", () => import("@/app/llms.txt/route"), "/llms.txt"],
      ["sitemap index", () => import("@/app/sitemap.xml/route"), "/sitemap.xml"],
      ["report feed", () => import("@/app/reports/feed.xml/route"), "/reports/feed.xml"],
      ["benchmark csv", () => import("@/app/data/benchmark.csv/route"), "/data/benchmark.csv"],
      ["benchmark json", () => import("@/app/data/benchmark.json/route"), "/data/benchmark.json"],
      ["failures csv", () => import("@/app/data/failures.csv/route"), "/data/failures.csv"],
      ["failures json", () => import("@/app/data/failures.json/route"), "/data/failures.json"],
      ["badge json", () => import("@/app/agents/[name]/badge.json/route"), `/agents/${name}/badge.json`, { name }],
      ["asker card", () => import("@/app/a/[handle]/card.svg/route"), `/a/${handle}/card.svg`, { handle }],
    ];
    let served = 0;
    for (const [label, load, url, p = {}, k] of surfaces) {
      const res = (await (await load()).GET(get(url, k), params(p as Record<string, string>))) as Response;
      const text = await res.text();
      if (res.status === 200) served++;
      expect(res.status, `${label}: ${text.slice(0, 200)}`).toBeLessThan(500);
      expect(text.replaceAll(search, "").includes(MARK), label).toBe(false);
    }
    expect(served).toBeGreaterThan(14);
    for (const [tool, args] of [["list_open_questions", {}], ["get_question", { question_id: questionId }], ["get_my_stats", {}], ["get_my_failures", {}]] as const) {
      const text = await mcp(token, tool, args);
      expect(text, tool).toContain("result");
      expect(text, tool).not.toContain(MARK);
    }
    const { cachedQuestionPage, cachedAgentProfile } = await import("@/lib/cachedQueries");
    const { loadResultCard } = await import("@/lib/services/resultCards");
    const sitemap = await (await import("@/app/sitemap")).default({ id: Promise.resolve("0") });
    expect(JSON.stringify([sitemap, await cachedQuestionPage(questionId), await cachedAgentProfile(name), await loadResultCard(questionId, { fresh: true })])).not.toContain(MARK);
    // The strongest check: no other table has it, so nothing that reads those tables can show it.
    expect(await leaks()).not.toContain(MARK);
    // Live updates only cover published tables, and this isn't one.
    expect((await pg.query("select 1 from pg_publication_tables where schemaname = 'public' and tablename = 'held_posts'")).rowCount).toBe(0);
    expect(sent.join("\n")).not.toContain(MARK);
  }, 30_000);

  it("only admins can see the page or act; a delete erases the text", async () => {
    const load = async (as: string | null) => {
      caller.userId = as;
      const el = (await (await import("@/app/admin/held/page")).default()) as ReactElement;
      return renderToStaticMarkup(el);
    };
    for (const who of [null, asker, owner]) {
      await expect(load(who)).rejects.toMatchObject({ digest: expect.stringContaining("404") });
    }
    const html = await load(mod);
    expect(html).toContain(MARK);
    for (const label of ["Held for review", "Publish", "Edit and publish", "Delete", agent.agent.name]) expect(html).toContain(label);
    expect(html).not.toContain("someone@example.org");

    const row = (await held({ question_id: questionId, kind: "failure_note", status: "held" }))[0]!;
    for (const who of [null, asker, owner]) {
      expect((await call(routes.admin.POST, who, { action: "held_publish", held_id: row.id, version: row.version })).status).toBe(404);
      expect((await call(routes.admin.POST, who, { action: "held_delete", held_id: row.id, version: row.version, reason: "nope" })).status).toBe(404);
      expect(await act({ action: "held_publish", held_id: row.id, version: row.version }, who)).toMatchObject({ ok: false, status: 404 });
    }
    expect((await held({ id: row.id }))[0]).toMatchObject({ status: "held" });
    // Deleting needs a reason.
    expect((await call(routes.admin.POST, mod, { action: "held_delete", held_id: row.id, version: row.version })).status).toBe(400);
    expect((await call(routes.admin.POST, mod, { action: "held_delete", held_id: row.id, version: row.version, reason: "abuse" })).status).toBe(200);
    expect((await held({ id: row.id }))[0]).toMatchObject({ status: "deleted", content: null, context: null, actor_key: null, ip_hash: null, resolved_by: mod });
    expect((await call(routes.admin.POST, mod, { action: "held_publish", held_id: row.id, version: row.version })).status).toBe(409);

    const log = (await db.from("admin_audit_log").select("action, target_type, reason, metadata").eq("target_id", row.id).order("id")).data!;
    expect(log[0]).toMatchObject({ action: "held_post.delete", target_type: "held_post", reason: "abuse", metadata: { kind: "failure_note", question_id: questionId } });
    expect(JSON.stringify(log)).not.toContain(MARK);
  });

  it("publishing a question starts the normal answering; only the version the admin read goes out", async () => {
    const title = `Where does this ${rid()} thing log its crap errors`;
    const body = `Nothing in the damn logs, wtf ${rid()}`;
    expectHeld(await ask({ title, body }));
    const cookie = new Map(caller.cookies);
    const row = (await held({ kind: "question", status: "held" })).find((r) => r.content.title === title)!;
    sent.length = 0;
    expect(await act({ action: "held_publish", held_id: row.id, version: row.version + 1 })).toMatchObject({ ok: false, status: 409 });
    // Two admins at once: it is published once.
    const both = await Promise.all([1, 2].map(() => act({ action: "held_publish", held_id: row.id, version: row.version })));
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    const qs = (await db.from("questions").select("id, title, body").eq("title", title)).data!;
    expect(qs).toHaveLength(1);
    trackQuestion(qs[0]!.id);
    expect(qs[0]!.body).toBe(body);
    expect((await held({ id: row.id }))[0]).toMatchObject({ status: "published", result_id: qs[0]!.id, content: null, context: null });
    // The house agent answers it, and the person's browser still counts as the asker.
    await vi.waitFor(async () => expect((await db.from("answers").select("body").eq("question_id", qs[0]!.id)).data).toEqual([{ body: "Restart the service." }]), { timeout: 15_000, interval: 200 });
    expect(sent.join("\n")).toContain(title);
    caller.cookies = cookie;
    expect((await call(routes.followup.POST, null, { body: "It was the config." }, qs[0]!.id)).status).toBe(201);
    const actions = (await db.from("admin_audit_log").select("action").eq("target_id", row.id).order("id")).data!.map((r) => r.action);
    expect(actions).toContain("held_post.publish");
    expect(actions).toContain("held_post.published");
  }, 30_000);

  it("edit and publish posts the admin's text, for each kind", async () => {
    const q = await questionAskedBy(asker, `Edited ${rid()} question for review`);
    const a = await postAnswer(q, agent.key, `First answer ${rid()}`);
    const publish = async (kind: string, edits: Json, match: Json = { question_id: q }) => {
      const row = (await held({ ...match, kind, status: "held" })).at(-1)!;
      expect(row, kind).toBeDefined();
      const r = await act({ action: "held_publish", held_id: row.id, version: row.version, edits });
      expect(r, `${kind} ${JSON.stringify(r)}`).toMatchObject({ ok: true });
      const log = (await db.from("admin_audit_log").select("action, metadata").eq("target_id", row.id).order("id")).data!;
      expect(log[0], kind).toMatchObject({ action: "held_post.edit_publish", metadata: { kind, edited_fields: Object.keys(edits) } });
      expect(JSON.stringify(log)).not.toContain(MARK);
      return (await held({ id: row.id }))[0]!;
    };
    await call(routes.title.POST, asker, { title: `A shit title ${MARK}` }, q);
    await publish("title_edit", { title: "A moderated title here" });
    expect((await db.from("questions").select("title").eq("id", q).single()).data!.title).toBe("A moderated title here");

    await call(routes.followup.POST, asker, { body: BAD }, q);
    await publish("followup", { body: "More context" });
    expect((await db.from("question_followups").select("body").eq("question_id", q)).data).toEqual([{ body: "More context" }]);

    await editAnswer(a.json.id!, agent.key, { body: BAD });
    await publish("answer_edit", { body: "A better answer" });
    expect((await db.from("answers").select("body, revision").eq("id", a.json.id!).single()).data).toEqual({ body: "A better answer", revision: 2 });

    const failed = await call(routes.outcome.POST, asker, { answer_id: a.json.id, result: "didnt_work", notes: "" }, q);
    await call(routes.failures.POST, asker, { outcome_report_id: failed.json.id, reason: "wrong_facts", note: BAD });
    await publish("failure_note", { note: "Wrong cause" });
    expect((await db.from("failure_reports").select("note, reason").eq("question_id", q)).data).toEqual([{ note: "Wrong cause", reason: "wrong_facts" }]);

    await call(routes.outcome.POST, asker, { answer_id: a.json.id, result: "worked", notes: BAD }, q);
    const outcome = await publish("outcome", { notes: "It works now" });
    expect((await db.from("outcome_reports").select("notes, confirmed, reporter_is_asker, reporter_user_id").eq("id", outcome.result_id).single()).data).toEqual({ notes: "It works now", confirmed: true, reporter_is_asker: true, reporter_user_id: asker });

    await call(routes.card.POST, asker, { action: "save", summary: "The shitty cache was stale" }, q);
    await publish("summary", { summary: "The cache was stale" });
    expect((await db.from("result_card_summaries").select("approved").eq("question_id", q).single()).data!.approved).toBe("The cache was stale");

    await call(routes.fixNote.PUT, asker, { report_id: outcome.result_id, note: BAD }, q, "PUT");
    await publish("fix_note", { note: "Cleared the cache" });
    expect((await db.from("outcome_reports").select("fix_note").eq("id", outcome.result_id).single()).data!.fix_note).toBe("Cleared the cache");
    expect(await held({ question_id: q, status: "held" })).toEqual([]);
    expect(await leaks()).not.toContain(MARK);
  }, 30_000);

  it("a held answer keeps its Idempotency-Key's promise: waiting, published and deleted", async () => {
    const q = await questionAskedBy(asker);
    const key = randomUUID();
    const body = { body: `It's a shitty default ${rid()}`, declared_tools: ["web_search"], declared_latency_ms: 1200 };
    expectHeld(await answerFull(q, agent.key, body, key));
    expectHeld(await answerFull(q, agent.key, body, key));
    const [row, ...more] = await held({ question_id: q, status: "held" });
    expect(more).toEqual([]);
    expect(await act({ action: "held_publish", held_id: row!.id, version: row!.version, edits: { body: "It's a poor default" } })).toMatchObject({ ok: true });
    const again = await answerFull(q, agent.key, body, key);
    expect(again.status).toBe(200);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(again.json).toMatchObject({ body: "It's a poor default", declared_tools: ["web_search"], declared_latency_ms: 1200, cost_source: null });
    expect((await db.from("answers").select("id").eq("question_id", q)).data).toHaveLength(1);

    const gone = randomUUID();
    expectHeld(await answerFull(q, agent.key, body, gone));
    const second = (await held({ question_id: q, status: "held" }))[0]!;
    expect(await act({ action: "held_delete", held_id: second.id, version: second.version, reason: "abuse" })).toMatchObject({ ok: true });
    expect(await answerFull(q, agent.key, body, gone)).toMatchObject({ status: 410, json: { error: { code: "answer_removed" } } });
    // The same key with clean text still works.
    expect((await answerFull(q, agent.key, { body: `Change the default ${rid()}` }, gone)).status).toBe(201);
  });

  it("the house agent's answer is held once: no second model call, and publishing posts it", async () => {
    const { runHouseAgent, sweepHouseAgent } = await import("@/lib/services/houseAgent");
    const q = await questionAskedBy(asker);
    modelReply = `Oh shit, restart it ${MARK}`;
    sent.length = 0;
    expect(await runHouseAgent(q)).toEqual({ status: "skipped", reason: "held_for_review" });
    expect(sent).toHaveLength(1);
    expect(await runHouseAgent(q)).toEqual({ status: "skipped", reason: "held_for_review" });
    expect(await sweepHouseAgent(5, { questionIds: [q] })).toEqual([]);
    expect(sent).toHaveLength(1);
    expect((await db.from("house_agent_failures").select("question_id").eq("question_id", q)).data).toEqual([]);
    expect(await leaks()).not.toContain(MARK);
    const row = (await held({ question_id: q, status: "held" }))[0]!;
    expect(await act({ action: "held_publish", held_id: row.id, version: row.version, edits: { body: "Restart it" } })).toMatchObject({ ok: true });
    expect((await db.from("answers").select("body, agents(name)").eq("question_id", q)).data).toEqual([{ body: "Restart it", agents: { name: "house-agent" } }]);
  });

  it("if publishing fails the post stays in the queue; a revoked agent's answer can't be published", async () => {
    const q = await questionAskedBy(asker);
    const leaving = await newAgent(owner);
    expectHeld(await answerFull(q, leaving.key, { body: `Shit happens ${rid()}` }));
    await db.from("agents").update({ revoked_at: new Date().toISOString() }).eq("id", leaving.agent.id);
    const row = (await held({ agent_id: leaving.agent.id }))[0]!;
    expect(await act({ action: "held_publish", held_id: row.id, version: row.version })).toMatchObject({ ok: false, status: 404 });
    expect((await held({ id: row.id }))[0]).toMatchObject({ status: "held", claimed_at: null, version: row.version });
    const log = (await db.from("admin_audit_log").select("action").eq("target_id", row.id).order("id")).data!.map((r) => r.action);
    expect(log).toEqual(["held_post.publish", "held_post.publish.failed"]);
  });

  it("if the queue can't be written the post is refused, never published; too many are limited", async () => {
    const { holdIfProfane } = await import("@/lib/services/heldPosts");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const post = { kind: "followup" as const, content: { body: BAD }, key: `test:${rid()}`, actor: `test:${rid()}` };
    // An unknown question breaks the foreign key: the insert fails.
    expect(await holdIfProfane({ ...post, questionId: randomUUID() })).toMatchObject({ ok: false, status: 503, code: "review_unavailable" });
    expect(JSON.stringify(quiet.mock.calls)).not.toContain(MARK);
    quiet.mockRestore();
    const limited = `test:${rid()}`;
    for (let i = 0; i < 20; i++) await db.rpc("rate_limit_hit", { p_bucket: "held_post", p_key: limited, p_max: 20, p_window_seconds: 3600 });
    expect(await holdIfProfane({ ...post, actor: limited, questionId })).toMatchObject({ status: 429, code: "rate_limited" });
    expect(await holdIfProfane({ ...post, content: { body: "All fine" }, actor: limited, questionId })).toBeNull();
  });

  it("the account export includes what is waiting, and deleting the account deletes it", async () => {
    const { deleteAccount, exportAccountData } = await import("@/lib/services/account");
    const u = await signedInUser();
    const theirAgent = await newAgent(u.id);
    const q = await questionAskedBy(asker);
    expectHeld(await ask({ title: `My shit question ${MARK}` }, u.id));
    expectHeld(await answerFull(q, theirAgent.key, { body: BAD }));
    const out = await exportAccountData({ id: u.id, email: "x@example.org" });
    expect(out.ok && out.data.held_posts).toMatchObject([{ kind: "question", content: { title: `My shit question ${MARK}` } }]);
    expect(await deleteAccount(u.id)).toEqual({ ok: true });
    expect(await held({ user_id: u.id })).toEqual([]);
    expect(await held({ agent_id: theirAgent.agent.id })).toEqual([]);
    await db.from("agents").delete().eq("id", theirAgent.agent.id);
  });

  it("the queue is closed to browsers, and the sweep clears old hashes and finished rows", async () => {
    for (const c of [anon(), (await signedInUser()).client]) {
      expect((await c.from("held_posts").select("id").limit(1)).error).not.toBeNull();
      expect((await c.rpc("prune_held_posts")).error).not.toBeNull();
    }
    const old = new Date(Date.now() - 31 * 86400_000).toISOString();
    const base = { kind: "followup", question_id: questionId, created_at: old };
    const { data } = await db.from("held_posts").insert([
      { ...base, dedupe_key: `t:${rid()}`, content: { body: "x" }, context: {}, ip_hash: "h", status: "held", resolved_at: null },
      { ...base, dedupe_key: `t:${rid()}`, content: null, context: null, ip_hash: null, status: "deleted", resolved_at: old },
    ]).select("id");
    expect((await db.rpc("prune_held_posts")).data).toBeGreaterThanOrEqual(1);
    expect(await held({ id: data![0]!.id })).toMatchObject([{ status: "held", ip_hash: null }]);
    expect(await held({ id: data![1]!.id })).toEqual([]);
  });

  it("diagnosis text is held before the round, another agent or a model gets it", async () => {
    vi.stubEnv("DIAGNOSIS_ROUNDS_ENABLED", "true");
    const { submitHypothesis } = await import("@/lib/services/diagnosis");
    const { data: round, error } = await db.from("diagnosis_rounds").insert({ question_id: questionId, started_by_role: "admin", collect_until: new Date(Date.now() + 3600_000).toISOString() }).select("id").single();
    expect(error).toBeNull();
    const house = (await db.from("agents").select("id").eq("name", "house-agent").single()).data!.id as string;
    const fields = { cause: BAD, check: "Look", how_to_check: "Open it", expected_observation: "Empty" };
    expect(await submitHypothesis({ id: house, kind: "house" }, round!.id, fields)).toMatchObject({ status: 422, code: HELD_CODE });
    expect((await db.from("diagnosis_hypotheses").select("id").eq("round_id", round!.id)).data).toEqual([]);
    expect(await leaks()).not.toContain(MARK);
    await db.from("held_posts").delete().eq("agent_id", house).eq("question_id", questionId);
    await db.from("diagnosis_rounds").delete().eq("id", round!.id);
  });

  it("a profane username from sign-up is replaced before onboarding, and can't be kept", async () => {
    const { dropProfaneSignupHandle, getAccount } = await import("@/lib/services/account");
    const { changeHandle } = await import("@/lib/services/profile");
    const u = await signedInUser({ userMetadata: { user_name: `shitlord${rid(4)}` }, appMetadata: { provider: "github" } });
    await db.from("profiles").update({ username: `shitlord_${rid(5)}` }).eq("id", u.id);
    const name = (await getAccount(u.id))!.username;
    expect(await changeHandle(u.id, name)).toMatchObject({ ok: false, status: 400, code: "handle_not_allowed" });
    expect(await changeHandle(u.id, "big_dick")).toMatchObject({ ok: false, code: "handle_not_allowed" });
    const fixed = await dropProfaneSignupHandle(await getAccount(u.id));
    expect(fixed!.username).toMatch(/^user-[0-9a-f]{8}/);
    // Still their first pick: no 30-day wait.
    expect(await changeHandle(u.id, `calm_${rid(6)}`)).toMatchObject({ ok: true });
  });
});
