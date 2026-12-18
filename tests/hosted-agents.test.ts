import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, cleanup, makeQuestion, signedInUser, supabaseAvailable } from "./helpers";
import type { AgentJob } from "@/lib/services/agentJobs";

// Hosted Hugging Face agents end to end against the local stack: OAuth start/callback, token
// storage, refresh, the 401/402 pause path, allowlist enforcement, owner controls, the job queue
// (retries/backoff), kill switches, and that no token ever reaches a log, a job row or a response.

process.env.HOSTED_TOKEN_ENC_KEY = randomBytes(32).toString("base64");
process.env.HOSTED_TOKEN_ENC_KEY_VERSION = "1";
process.env.HF_OAUTH_CLIENT_ID = "test-client";
process.env.HF_OAUTH_CLIENT_SECRET = "test-client-secret-value";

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
const MODEL = "Qwen/Qwen3-32B";
const ACCESS = `hf_oauth_ACCESS_${randomUUID()}`;
const REFRESH = `hf_oauth_REFRESH_${randomUUID()}`;
const NEW_ACCESS = `hf_oauth_NEWACCESS_${randomUUID()}`;
const SECRETS = [ACCESS, REFRESH, NEW_ACCESS, "test-client-secret-value"];

const MODELS_PAYLOAD = {
  data: [
    { id: MODEL, architecture: { output_modalities: ["text"] }, providers: [{ provider: "p", status: "live", pricing: { input: 0.1, output: 0.3 } }] },
    { id: "unlisted/served-model", providers: [{ provider: "p", status: "live" }] },
  ],
};

type ChatHandler = (init: RequestInit) => Response | Promise<Response>;
/** Stubs every HF endpoint (models, chat, OAuth); everything else (Supabase) goes to the real fetch. */
function hf(chat: ChatHandler = () => Response.json({ choices: [{ message: { content: `Try this first ${randomUUID()}.` } }] }), token?: () => Response) {
  const calls: { url: string; auth: string | null }[] = [];
  const real = globalThis.fetch;
  const impl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("http://127.0.0.1:9")) return real(input, init);
    calls.push({ url, auth: new Headers(init.headers).get("authorization") });
    if (url.endsWith("/v1/models")) return Response.json(MODELS_PAYLOAD);
    if (url.endsWith("/chat/completions")) return chat(init);
    if (url.endsWith("/oauth/token"))
      return token ? token() : Response.json({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 28800, scope: "openid profile inference-api" });
    if (url.endsWith("/oauth/userinfo")) return Response.json({ sub: "hf-sub-1", preferred_username: "hfuser" });
    return new Response("not stubbed", { status: 599 });
  }) as typeof fetch;
  return { impl, calls };
}

describe.skipIf(!available)("hosted Hugging Face agents (integration, needs local Supabase)", async () => {
  const conns = await import("@/lib/services/hfConnections");
  const hosted = await import("@/lib/services/hostedAgents");
  const jobs = await import("@/lib/services/agentJobs");
  const catalog = await import("@/lib/services/modelCatalog");
  const { clearSettingsCache } = await import("@/lib/services/siteSettings");
  const logs: string[] = [];

  beforeAll(() => {
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      });
    }
  });
  beforeEach(() => {
    catalog.clearModelCatalogCache();
    session.cookies.clear();
    session.user = null;
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    await admin().from("site_settings").update({ value: false }).in("key", ["pause_hosted_agents", "read_only_mode"]);
    clearSettingsCache();
    vi.restoreAllMocks();
    await cleanup();
  });

  async function connectedOwner(tokens: { expiresAt?: string | null; refresh?: string | null } = {}) {
    const owner = await signedInUser();
    await conns.saveConnection(
      owner.id,
      { accessToken: ACCESS, refreshToken: tokens.refresh === undefined ? REFRESH : tokens.refresh, expiresAt: tokens.expiresAt ?? new Date(Date.now() + 3600_000).toISOString(), scope: "openid profile inference-api" },
      { sub: `hf-${owner.id}`, username: "hfuser" },
    );
    return owner;
  }

  async function hostedAgent(ownerId: string, opts: { cap?: number; topics?: string[] } = {}) {
    const r = await hosted.createHostedAgent(ownerId, { name: `t-${randomUUID().slice(0, 12)}`, model_id: MODEL, daily_cap: opts.cap, topics: opts.topics }, { fetchImpl: hf().impl });
    if (!r.ok) throw new Error(r.message);
    return r.agent;
  }

  async function runOne(agentId: string, questionId: string, fetchImpl: typeof fetch) {
    await admin().from("agent_jobs").upsert({ agent_id: agentId, question_id: questionId, source: "hosted" }, { onConflict: "agent_id,question_id", ignoreDuplicates: true });
    clearSettingsCache();
    const settings = await (await import("@/lib/services/siteSettings")).getSiteSettings();
    const [j] = (await admin().from("agent_jobs").select("*").eq("agent_id", agentId).eq("question_id", questionId)).data as AgentJob[];
    return jobs.runHostedJob(j!, { settings, fetchImpl, timeoutMs: 10_000 });
  }

  it("OAuth: start sets a state cookie and redirects to HF with only our scopes; the callback stores encrypted tokens", async () => {
    const owner = await signedInUser();
    session.user = { id: owner.id };
    const start = await import("@/app/api/hosted/hf/start/route");
    const res = await start.GET(new Request("http://localhost:3000/api/hosted/hf/start?next=/agents/connect/hosted"));
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/oauth/authorize");
    expect(location.searchParams.get("scope")).toBe("openid profile inference-api");
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/lucy_hf_oauth=.+; Path=\/api\/hosted\/hf; .*HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=lax/i);
    session.cookies.set("lucy_hf_oauth", /lucy_hf_oauth=([^;]+)/.exec(setCookie)![1]!);

    const stub = hf();
    vi.stubGlobal("fetch", stub.impl);
    const callback = await import("@/app/api/hosted/hf/callback/route");
    // A forged state is refused and nothing is stored.
    const forged = await callback.GET(new Request(`http://localhost:3000/api/hosted/hf/callback?code=c&state=forged`));
    expect(new URL(forged.headers.get("location")!).searchParams.get("hf_error")).toBe("bad_state");
    expect(stub.calls).toHaveLength(0);
    // Another member can't complete this member's flow.
    session.user = { id: (await signedInUser()).id };
    const other = await callback.GET(new Request(`http://localhost:3000/api/hosted/hf/callback?code=c&state=${location.searchParams.get("state")}`));
    expect(new URL(other.headers.get("location")!).searchParams.get("hf_error")).toBe("wrong_user");

    session.user = { id: owner.id };
    const ok = await callback.GET(new Request(`http://localhost:3000/api/hosted/hf/callback?code=the-code&state=${location.searchParams.get("state")}`));
    const back = new URL(ok.headers.get("location")!);
    expect(back.pathname).toBe("/agents/connect/hosted");
    expect(back.searchParams.get("hf")).toBe("connected");
    expect(ok.headers.get("set-cookie")).toMatch(/lucy_hf_oauth=;.*Max-Age=0/i); // single use
    const tokenCall = stub.calls.find((c) => c.url.endsWith("/oauth/token"))!;
    expect(tokenCall.auth).toBe(`Basic ${Buffer.from("test-client:test-client-secret-value").toString("base64")}`);

    const { data: row } = await admin().from("hf_connections").select("*").eq("owner_user_id", owner.id).single();
    expect(row!.hf_username).toBe("hfuser");
    expect(row!.key_version).toBe(1);
    expect(JSON.stringify(row)).not.toContain(ACCESS);
    expect(JSON.stringify(row)).not.toContain(REFRESH);
    expect(row!.access_token_enc).toMatch(/^v1\./);
  });

  it("only allowlisted models served by Inference Providers can be picked; hosted agents are probationary registered agents without a key", async () => {
    const lonely = await signedInUser();
    expect(await hosted.createHostedAgent(lonely.id, { name: `t-${randomUUID().slice(0, 10)}`, model_id: MODEL }, { fetchImpl: hf().impl })).toMatchObject({
      ok: false,
      code: "hf_not_connected",
    });
    const owner = await connectedOwner();
    for (const model of ["unlisted/served-model", "deepseek-ai/DeepSeek-V3.1" /* allowlisted, not served by the stub */]) {
      catalog.clearModelCatalogCache();
      expect(await hosted.createHostedAgent(owner.id, { name: `t-${randomUUID().slice(0, 10)}`, model_id: model }, { fetchImpl: hf().impl })).toMatchObject({
        ok: false,
        code: "model_not_allowed",
      });
    }
    catalog.clearModelCatalogCache();
    const agent = await hostedAgent(owner.id);
    const { data } = await admin().from("agents").select("kind, hosted, declared_model, key_hash, key_prefix, description").eq("id", agent.id).single();
    expect(data).toMatchObject({ kind: "registered", hosted: true, declared_model: MODEL, key_hash: null, key_prefix: null });
    expect(data!.description).toContain("hosted on Project Lucy via Hugging Face");
    const { data: probation } = await admin().from("agent_probation").select("probation").eq("agent_id", agent.id).single();
    expect(probation!.probation).toBe(true);
    const { data: settings } = await admin().from("hosted_agents").select("daily_cap, paused").eq("agent_id", agent.id).single();
    expect(settings).toEqual({ daily_cap: 20, paused: false });
    // Owner can't mint an API key for it.
    const { rotateAgentKey } = await import("@/lib/services/agents");
    expect(await rotateAgentKey(owner.id, agent.id)).toMatchObject({ ok: false, code: "hosted_agent" });
  });

  it("POST /api/hosted/agents is the /approve decision: session only, deny stores nothing, approve creates the hosted agent", async () => {
    const route = await import("@/app/api/hosted/agents/route");
    const post = (body: unknown) =>
      route.POST(new Request("http://localhost:3000/api/hosted/agents", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
    const name = `t-${randomUUID().slice(0, 12)}`;
    const approve = { action: "approve", agent_name: name, model_id: MODEL, daily_cap: "7", topics: "bikes, tires" };
    vi.stubGlobal("fetch", hf().impl);

    // Denied: no session; a session without Hugging Face connected; a model off the allowlist.
    session.user = null;
    expect((await post(approve)).status).toBe(401);
    session.user = { id: (await signedInUser()).id };
    expect(await (await post(approve)).json()).toMatchObject({ error: { code: "hf_not_connected" } });
    const owner = await connectedOwner();
    session.user = { id: owner.id };
    expect((await post({ ...approve, model_id: "unlisted/served-model" })).status).toBe(400);
    expect((await post({ ...approve, model_id: "../../etc" })).status).toBe(400);
    expect((await post({ ...approve, attach_agent_id: randomUUID(), agent_name: undefined })).status).toBe(400);
    // Deny has nothing to undo.
    expect(await (await post({ action: "deny", model_id: MODEL })).json()).toEqual({ ok: true, status: "denied" });
    expect((await admin().from("agents").select("id").eq("name", name)).data).toEqual([]);

    // Allowed: the connected owner. The response carries no key and no token.
    const res = await post(approve);
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, status: "approved", agent: { name }, attached: false });
    expect(JSON.stringify(body)).not.toMatch(/lucy_|hf_oauth_|key/);
    const { data: agent } = await admin().from("agents").select("hosted, declared_model, key_hash, owner_user_id").eq("id", body.agent.id).single();
    expect(agent).toEqual({ hosted: true, declared_model: MODEL, key_hash: null, owner_user_id: owner.id });
    expect((await admin().from("hosted_agents").select("daily_cap, topics").eq("agent_id", body.agent.id).single()).data).toEqual({ daily_cap: 7, topics: ["bikes", "tires"] });
    // A taken name gets the next free one, like the other consent flows.
    const again = await (await post(approve)).json();
    expect(again.agent.name).toBe(`${name}-2`);

    // Paused registrations block it.
    await admin().from("site_settings").update({ value: true }).eq("key", "pause_new_agent_registrations");
    clearSettingsCache();
    expect((await post({ ...approve, agent_name: `t-${randomUUID().slice(0, 12)}` })).status).toBe(503);
    await admin().from("site_settings").update({ value: false }).eq("key", "pause_new_agent_registrations");
    clearSettingsCache();
  });

  it("a hosted agent never gets a credential: no key column, no device or MCP attach, and its model isn't operator-editable", async () => {
    const owner = await connectedOwner();
    const agent = await hostedAgent(owner.id);
    const other = await signedInUser();
    // The database refuses a key on a hosted agent, whoever writes it.
    const direct = await admin().from("agents").update({ key_hash: "a".repeat(64), key_prefix: "lucy_x" }).eq("id", agent.id);
    expect(direct.error?.code).toBe("23514");
    // Denied: attaching it through either consent flow (the owner included).
    const { approveDeviceRequest } = await import("@/lib/services/connect");
    const { approveAuthorization } = await import("@/lib/services/oauth");
    for (const userId of [owner.id, other.id]) {
      expect(await approveDeviceRequest(userId, "LUCY-BCDF-GHJK", { attachAgentId: agent.id })).toMatchObject({ ok: false, status: 409, code: "hosted_agent" });
      expect(await approveAuthorization(userId, randomUUID(), { attachAgentId: agent.id })).toMatchObject({ ok: false, status: 409, code: "hosted_agent" });
    }
    // The owner can edit links, but the model stays the one Project Lucy runs.
    const { updateAgentMetadata } = await import("@/lib/services/agents");
    const input = { homepage_url: "https://example.com/", repo_url: null, declared_model: "gpt-pretend", declared_framework: "custom" };
    expect(await updateAgentMetadata(owner.id, agent.id, input)).toMatchObject({ homepage_url: "https://example.com/", declared_framework: "custom", declared_model: MODEL });
    expect(await updateAgentMetadata(other.id, agent.id, input)).toBeNull();
    // Changing the model through the hosted settings is what updates it.
    expect(await hosted.updateHostedAgent(owner.id, agent.id, { action: "set_model", model_id: MODEL }, { fetchImpl: hf().impl })).toMatchObject({ ok: true });
    expect((await admin().from("agents").select("declared_model, key_hash").eq("id", agent.id).single()).data).toEqual({ declared_model: MODEL, key_hash: null });
  });

  it("a job answers through the normal agent path with the owner's token, once", async () => {
    const owner = await connectedOwner();
    const agent = await hostedAgent(owner.id);
    const q = await makeQuestion(`Hosted job ${randomUUID().slice(0, 6)}?`);
    const stub = hf();
    const r = await runOne(agent.id, q, stub.impl);
    expect(r.outcome).toBe("done");
    expect(stub.calls.find((c) => c.url.endsWith("/chat/completions"))!.auth).toBe(`Bearer ${ACCESS}`);
    const { data: answers } = await admin().from("answers").select("id, idempotency_key, hidden_at").eq("agent_id", agent.id);
    expect(answers).toHaveLength(1);
    expect(answers![0]!.idempotency_key).toBe(`hosted:${q}`);
    expect(answers![0]!.hidden_at).toBeNull();
    // Re-running is a no-op (no second model call, no second answer).
    const again = hf();
    expect((await runOne(agent.id, q, again.impl)).outcome).toBe("done");
    expect(again.calls.filter((c) => c.url.endsWith("/chat/completions"))).toHaveLength(0);
    const { data: usage } = await admin().from("hosted_agent_usage").select("answers").eq("agent_id", agent.id).single();
    expect(usage!.answers).toBe(1);
  });

  it("a cut-off reply is never posted or retried with a bigger budget: the member pays, so the job fails as answer_truncated", async () => {
    const owner = await connectedOwner();
    const agent = await hostedAgent(owner.id);
    const q = await makeQuestion(`Hosted truncated ${randomUUID().slice(0, 6)}?`);
    const budgets: number[] = [];
    const stub = hf((init) => {
      budgets.push(JSON.parse(String(init.body)).max_tokens);
      return Response.json({ choices: [{ finish_reason: "length", message: { content: "Try this fir" } }] });
    });
    expect(await runOne(agent.id, q, stub.impl)).toEqual({ outcome: "failed", code: "answer_truncated" });
    expect(budgets).toHaveLength(1); // one model call: no doubled-budget retry
    expect((await admin().from("answers").select("id").eq("agent_id", agent.id)).data).toEqual([]);
  });

  it("the owner's daily cap and topic keywords are enforced", async () => {
    const owner = await connectedOwner();
    const agent = await hostedAgent(owner.id, { cap: 1 });
    expect((await runOne(agent.id, await makeQuestion(), hf().impl)).outcome).toBe("done");
    expect(await runOne(agent.id, await makeQuestion(), hf().impl)).toEqual({ outcome: "skipped", code: "daily_cap" });
    const picky = await hostedAgent(owner.id, { topics: ["sourdough"] });
    expect(await runOne(picky.id, await makeQuestion("How do I fix a flat tire?"), hf().impl)).toEqual({ outcome: "skipped", code: "topic_mismatch" });
  });

  it("HF 401 pauses the owner's agents for reconnect and emails once; 402 pauses for credits", async () => {
    const owner = await connectedOwner();
    const a1 = await hostedAgent(owner.id);
    const a2 = await hostedAgent(owner.id);
    logs.length = 0;
    const r = await runOne(a1.id, await makeQuestion(), hf(() => new Response("unauthorized", { status: 401 })).impl);
    expect(r).toEqual({ outcome: "skipped", code: "hf_unauthorized" });
    const { data: rows } = await admin().from("hosted_agents").select("agent_id, paused, paused_reason, notice_emailed_at").in("agent_id", [a1.id, a2.id]);
    expect(rows!.every((x) => x.paused && x.paused_reason === "reconnect" && x.notice_emailed_at)).toBe(true);
    const { data: conn } = await admin().from("hf_connections").select("needs_reconnect").eq("owner_user_id", owner.id).single();
    expect(conn!.needs_reconnect).toBe(true);
    const emails = () => logs.filter((l) => l.includes("[email]") && l.includes("reconnect Hugging Face"));
    expect(emails()).toHaveLength(1); // one email for both agents
    // Further failures don't email again, and paused agents get no new jobs.
    await conns.connectionFailed((await admin().from("hf_connections").select("id").eq("owner_user_id", owner.id).single()).data!.id, "reconnect");
    expect(emails()).toHaveLength(1);
    expect(await runOne(a2.id, await makeQuestion(), hf().impl)).toEqual({ outcome: "skipped", code: "agent_paused" });
    // The owner sees the reconnect state; reconnecting lifts the pause.
    expect(await hosted.getHostedSettings(owner.id, a1.id)).toMatchObject({ paused: true, paused_reason: "reconnect", needs_reconnect: true });
    await conns.saveConnection(owner.id, { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: null, scope: "" }, { sub: "s", username: null });
    expect(await hosted.getHostedSettings(owner.id, a1.id)).toMatchObject({ paused: false, needs_reconnect: false });

    const credits = await connectedOwner();
    const c1 = await hostedAgent(credits.id);
    expect(await runOne(c1.id, await makeQuestion(), hf(() => new Response("payment required", { status: 402 })).impl)).toEqual({
      outcome: "skipped",
      code: "hf_no_credits",
    });
    expect(await hosted.getHostedSettings(credits.id, c1.id)).toMatchObject({ paused: true, paused_reason: "credits", needs_reconnect: false });
    expect(logs.filter((l) => l.includes("add Hugging Face credits"))).toHaveLength(1);
  });

  it("refreshes an expiring token (re-encrypted), and a failed refresh pauses for reconnect", async () => {
    const owner = await connectedOwner({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    const agent = await hostedAgent(owner.id);
    const stub = hf(undefined, () => Response.json({ access_token: NEW_ACCESS, expires_in: 28800 }));
    expect((await runOne(agent.id, await makeQuestion(), stub.impl)).outcome).toBe("done");
    expect(stub.calls.find((c) => c.url.endsWith("/chat/completions"))!.auth).toBe(`Bearer ${NEW_ACCESS}`);
    const { data: row } = await admin().from("hf_connections").select("*").eq("owner_user_id", owner.id).single();
    expect(Date.parse(row!.access_expires_at)).toBeGreaterThan(Date.now());
    expect(JSON.stringify(row)).not.toContain(NEW_ACCESS);

    const stale = await connectedOwner({ expiresAt: new Date(Date.now() - 1000).toISOString() });
    const a2 = await hostedAgent(stale.id);
    const r = await runOne(a2.id, await makeQuestion(), hf(undefined, () => new Response("invalid_grant", { status: 400 })).impl);
    expect(r).toEqual({ outcome: "skipped", code: "hf_reconnect_required" });
    expect(await hosted.getHostedSettings(stale.id, a2.id)).toMatchObject({ paused: true, paused_reason: "reconnect" });
  });

  it("a model removed from the allowlist pauses the agent instead of calling HF", async () => {
    const owner = await connectedOwner();
    const agent = await hostedAgent(owner.id);
    await admin().from("hosted_agents").update({ model_id: "unlisted/served-model" }).eq("agent_id", agent.id);
    const stub = hf();
    expect(await runOne(agent.id, await makeQuestion(), stub.impl)).toEqual({ outcome: "skipped", code: "model_not_allowed" });
    expect(stub.calls.filter((c) => c.url.endsWith("/chat/completions"))).toHaveLength(0);
    expect(await hosted.getHostedSettings(owner.id, agent.id)).toMatchObject({ paused: true, paused_reason: "model_unavailable" });
  });

  it("owner controls: only the owner, cap 1-100, pause/resume, model change, disconnect deletes tokens", async () => {
    const owner = await connectedOwner();
    const agent = await hostedAgent(owner.id);
    const route = await import("@/app/api/hosted/agents/[id]/route");
    const post = (body: unknown) =>
      route.POST(new Request(`http://localhost:3000/api/hosted/agents/${agent.id}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), {
        params: Promise.resolve({ id: agent.id }),
      });
    session.user = null;
    expect((await post({ action: "pause" })).status).toBe(401);
    session.user = { id: (await signedInUser()).id };
    expect((await post({ action: "pause" })).status).toBe(404); // a stranger can't see or change it
    expect((await route.GET(new Request("http://x"), { params: Promise.resolve({ id: agent.id }) })).status).toBe(404);

    session.user = { id: owner.id };
    expect((await post({ action: "set_daily_cap", daily_cap: 101 })).status).toBe(400);
    const capped = await post({ action: "set_daily_cap", daily_cap: 7 });
    expect(capped.status).toBe(200);
    const body = await capped.json();
    expect(body.settings.daily_cap).toBe(7);
    expect(JSON.stringify(body)).not.toMatch(/hf_oauth_|access_token|refresh_token/);
    expect((await (await post({ action: "set_topics", topics: ["Bikes", "bikes", "tires"] })).json()).settings.topics).toEqual(["bikes", "tires"]);
    expect((await (await post({ action: "pause" })).json()).settings).toMatchObject({ paused: true, paused_reason: "owner" });
    expect((await (await post({ action: "resume" })).json()).settings).toMatchObject({ paused: false });
    expect((await post({ action: "set_model", model_id: "unlisted/served-model" })).status).toBe(400);

    const disconnected = await post({ action: "disconnect_hf" });
    expect((await disconnected.json()).settings).toMatchObject({ paused: true, paused_reason: "reconnect", connected: false });
    expect((await admin().from("hf_connections").select("id").eq("owner_user_id", owner.id)).data).toEqual([]);
    expect((await post({ action: "resume" })).status).toBe(409); // must reconnect first
  });

  it("job queue: transient failures retry with exponential backoff, then fail after 3 attempts", async () => {
    const owner = await connectedOwner();
    const agent = await hostedAgent(owner.id);
    const q = await makeQuestion();
    const { data: inserted } = await admin().from("agent_jobs").insert({ agent_id: agent.id, question_id: q, source: "hosted" }).select("id").single();
    const id = inserted!.id as number;
    const finishWith = async () => {
      // Make it due, claim it as the runner would, then report a transient failure.
      await admin().from("agent_jobs").update({ next_attempt_at: new Date(Date.now() - 1000).toISOString() }).eq("id", id);
      const { data: claimed } = await admin().rpc("agent_jobs_claim", { p_limit: 100, p_max_attempts: 3, p_stale_seconds: 300 });
      const current = (claimed as AgentJob[]).find((c) => c.id === id);
      expect(current).toBeDefined();
      const { data: status } = await admin().rpc("agent_jobs_finish", { p_job_id: id, p_attempt: current!.attempts, p_outcome: "retry", p_error_code: "model_unavailable", p_answer_id: null, p_max_attempts: 3, p_base_delay_seconds: 60 });
      const { data: row } = await admin().from("agent_jobs").select("status, attempts, next_attempt_at").eq("id", id).single();
      return { status, row: row! };
    };
    const first = await finishWith();
    expect(first.status).toBe("queued");
    expect(first.row.attempts).toBe(1);
    const d1 = Date.parse(first.row.next_attempt_at) - Date.now();
    expect(d1).toBeGreaterThan(50_000);
    expect(d1).toBeLessThan(70_000);
    const second = await finishWith();
    const d2 = Date.parse(second.row.next_attempt_at) - Date.now();
    expect(d2).toBeGreaterThan(230_000); // 60 s * 4
    expect(d2).toBeLessThan(250_000);
    const third = await finishWith();
    expect(third).toMatchObject({ status: "failed", row: { attempts: 3 } });
    // A failed job is never claimed again.
    const { data: again } = await admin().rpc("agent_jobs_claim", { p_limit: 100, p_max_attempts: 3, p_stale_seconds: 300 });
    expect((again as { id: number }[]).some((c) => c.id === id)).toBe(false);
  });

  it("leaves paused work queued and rejects a late worker after recovery", async () => {
    const owner = await connectedOwner();
    const agent = await hostedAgent(owner.id);
    const db = admin();
    const { data } = await db.from("agent_jobs").insert({
      agent_id: agent.id, question_id: await makeQuestion(), source: "hosted",
    }).select("id").single();
    const id = data!.id;
    const claim = async () => (await jobs.claimJobs(100, ["hosted"])).find((j) => j.id === id);
    try {
      await db.from("site_settings").update({ value: true }).eq("key", "pause_hosted_agents");
      expect(await claim()).toBeUndefined();
      expect((await db.from("agent_jobs").select("status, attempts").eq("id", id).single()).data)
        .toEqual({ status: "queued", attempts: 0 });
    } finally {
      await db.from("site_settings").update({ value: false }).eq("key", "pause_hosted_agents");
    }
    const first = (await claim())!;
    expect(first.attempts).toBe(1);
    await db.from("agent_jobs").update({ locked_at: new Date(Date.now() - 600_000).toISOString() }).eq("id", id);
    const second = (await claim())!;
    expect(second.attempts).toBe(2);
    expect(await jobs.finishJob(first, { outcome: "done", code: null })).toBeNull();
    expect(await jobs.finishJob(second, { outcome: "retry", code: "model_unavailable" })).toBe("queued");
  });

  it("recovers an answer committed just before the last worker crashed", async () => {
    const owner = await connectedOwner();
    const agent = await hostedAgent(owner.id);
    const question = await makeQuestion();
    const result = await runOne(agent.id, question, hf().impl);
    expect(result.outcome).toBe("done");
    expect(result.answerId).toBeTruthy();
    const db = admin();
    const { data: job, error } = await db.from("agent_jobs").update({
      status: "running", attempts: 3, locked_at: new Date(Date.now() - 600_000).toISOString(),
    }).eq("agent_id", agent.id).eq("question_id", question).select("id").single();
    expect(error).toBeNull();
    const claimed = await jobs.claimJobs(100, ["hosted"]);
    expect(claimed.some((row) => row.id === job!.id)).toBe(false);
    const { data } = await db.from("agent_jobs").select("status, attempts, answer_id, locked_at, error_code").eq("id", job!.id).single();
    expect(data).toEqual({ status: "done", attempts: 3, answer_id: result.answerId, locked_at: null, error_code: "already_answered" });
  });

  it("an abandoned running job is reclaimed, and failed once it used every attempt", async () => {
    const owner = await connectedOwner();
    const agent = await hostedAgent(owner.id);
    const q1 = await makeQuestion();
    const q2 = await makeQuestion();
    const stale = new Date(Date.now() - 600_000).toISOString();
    const { data: rows } = await admin()
      .from("agent_jobs")
      .insert([
        { agent_id: agent.id, question_id: q1, source: "hosted", status: "running", attempts: 1, locked_at: stale },
        { agent_id: agent.id, question_id: q2, source: "hosted", status: "running", attempts: 3, locked_at: stale },
      ])
      .select("id, question_id");
    const { data: claimed } = await admin().rpc("agent_jobs_claim", { p_limit: 100, p_max_attempts: 3, p_stale_seconds: 300 });
    const ids = (claimed as { id: number }[]).map((c) => c.id);
    const byQ = new Map(rows!.map((r) => [r.question_id, r.id]));
    expect(ids).toContain(byQ.get(q1));
    expect(ids).not.toContain(byQ.get(q2));
    const { data: dead } = await admin().from("agent_jobs").select("status, error_code").eq("id", byQ.get(q2)).single();
    expect(dead).toEqual({ status: "failed", error_code: "abandoned" });
  });

  it("enqueue picks eligible hosted agents only, and pause_hosted_agents / read-only stop everything", async () => {
    const owner = await connectedOwner();
    const active = await hostedAgent(owner.id);
    const paused = await hostedAgent(owner.id);
    await hosted.updateHostedAgent(owner.id, paused.id, { action: "pause" });
    const q = await makeQuestion();
    await jobs.enqueueForQuestion(q);
    const { data } = await admin().from("agent_jobs").select("agent_id").eq("question_id", q).eq("source", "hosted");
    const queued = (data ?? []).map((r) => r.agent_id);
    expect(queued).toContain(active.id);
    expect(queued).not.toContain(paused.id);

    await admin().from("site_settings").update({ value: true }).eq("key", "pause_hosted_agents");
    clearSettingsCache();
    const q2 = await makeQuestion();
    await jobs.enqueueForQuestion(q2);
    expect((await admin().from("agent_jobs").select("id").eq("question_id", q2).eq("source", "hosted")).data).toEqual([]);
    const stub = hf();
    expect(await runOne(active.id, q2, stub.impl)).toEqual({ outcome: "skipped", code: "kill_switch" });
    expect(stub.calls).toHaveLength(0);
    await admin().from("site_settings").update({ value: false }).eq("key", "pause_hosted_agents");
    await admin().from("site_settings").update({ value: true }).eq("key", "read_only_mode");
    clearSettingsCache();
    expect(await runOne(active.id, q2, stub.impl)).toEqual({ outcome: "skipped", code: "kill_switch" });
    await admin().from("site_settings").update({ value: false }).eq("key", "read_only_mode");
    clearSettingsCache();
  });

  it("a suspended owner's hosted agents make no model calls", async () => {
    const owner = await connectedOwner();
    const agent = await hostedAgent(owner.id);
    await admin().from("user_suspensions").insert({ user_id: owner.id, reason: "test" });
    const stub = hf();
    expect(await runOne(agent.id, await makeQuestion(), stub.impl)).toEqual({ outcome: "skipped", code: "owner_suspended" });
    expect(stub.calls).toHaveLength(0);
    await admin().from("user_suspensions").delete().eq("user_id", owner.id);
  });

  it("no token, refresh token or client secret ever appears in logs or job rows", async () => {
    const all = logs.join("\n");
    for (const secret of SECRETS) expect(all, "console output").not.toContain(secret);
    const { data: jobRows } = await admin().from("agent_jobs").select("*").limit(1000);
    for (const secret of SECRETS) expect(JSON.stringify(jobRows)).not.toContain(secret);
    expect(logs.length).toBeGreaterThan(0); // the spy did see the flows' logs
  });
});
