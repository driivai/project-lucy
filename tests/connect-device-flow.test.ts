import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { admin, agentRequest, cleanup, makeQuestion, postAnswer, rid, signedInUser, supabaseAvailable } from "./helpers";

const available = await supabaseAvailable();

describe.skipIf(!available)("device-code connect (integration, needs local Supabase)", async () => {
  const startRoute = await import("@/app/api/v1/connect/start/route");
  const pollRoute = await import("@/app/api/v1/connect/poll/route");
  const meRoute = await import("@/app/api/v1/me/route");
  const { approveDeviceRequest, denyDeviceRequest, deviceConnectStatus, getPendingRequest } = await import("@/lib/services/connect");
  const { registerAgent } = await import("@/lib/services/agents");
  const { suspendUser } = await import("@/lib/services/moderation");
  const { clearSettingsCache } = await import("@/lib/services/siteSettings");
  const { hashToken } = await import("@/lib/crypto");

  afterAll(async () => {
    await admin().from("connect_requests").delete().like("client_name", "vitest%");
    await cleanup();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await admin().from("site_settings").update({ value: false }).eq("key", "pause_new_agent_registrations");
    clearSettingsCache();
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON bodies in assertions
  type Json = Record<string, any>;
  // Every test gets its own network, so the per-IP limits don't interfere.
  const newIp = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const post = (path: string, body: unknown, ip: string) =>
    new Request(`http://localhost:3000${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify(body),
    });

  async function start(ip = newIp(), body: Record<string, unknown> = {}) {
    const res = await startRoute.POST(post("/api/v1/connect/start", { client_type: "cli", client_name: "vitest device", ...body }, ip));
    return { res, ip, json: (await res.json()) as Json };
  }
  async function poll(deviceCode: unknown, ip = newIp()) {
    const res = await pollRoute.POST(post("/api/v1/connect/poll", { device_code: deviceCode }, ip));
    return { status: res.status, headers: res.headers, json: (await res.json()) as Json };
  }
  /** Moves the request's last poll into the past so the next poll isn't "too fast". */
  const rewind = (userCode: string) =>
    admin().from("connect_requests").update({ last_polled_at: new Date(Date.now() - 60_000).toISOString() }).eq("user_code", userCode);
  const row = async (userCode: string) => (await admin().from("connect_requests").select("*").eq("user_code", userCode).single()).data!;

  it("start returns a hashed-at-rest device code, an unambiguous user code and the approval link", async () => {
    const { res, json } = await start(newIp(), { agent_name: "My Suggestion!!", model: "ollama/llama3.2" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(json).toMatchObject({ expires_in: 600, interval: 5 });
    expect(json.user_code).toMatch(/^LUCY-[BCDFGHJKLMNPQRSTVWXZ2-9]{4}-[BCDFGHJKLMNPQRSTVWXZ2-9]{4}$/);
    expect(json.verification_url).toBe(`http://localhost:3000/approve?code=${json.user_code}`);
    expect(json.device_code).toMatch(/^lucydc_[A-Za-z0-9_-]{43}$/);

    const stored = await row(json.user_code);
    expect(stored.device_code_hash).toBe(hashToken(json.device_code, process.env.AGENT_KEY_PEPPER!));
    expect(JSON.stringify(stored)).not.toContain(json.device_code); // only the hash is stored
    expect(stored.suggested_name).toBeNull(); // an unusable suggestion is dropped, not an error
    expect(stored.declared_model).toBe("ollama/llama3.2");
    expect(stored.ip_hash).not.toContain("10."); // the IP is stored hashed
  });

  it("happy path: pending -> approved with the key exactly once; the key works and only its hash is stored", async () => {
    const user = await signedInUser();
    const { json: s } = await start(newIp(), { model: "ollama/llama3.2" });

    const pending = await poll(s.device_code);
    expect(pending).toMatchObject({ status: 200, json: { status: "authorization_pending", interval: 5 } });
    expect(await getPendingRequest(s.user_code)).toMatchObject({ client_type: "cli", client_name: "vitest device" });

    const name = `t-${rid(12)}`;
    const approved = await approveDeviceRequest(user.id, s.user_code, { agentName: name });
    expect(approved).toMatchObject({ ok: true, attached: false, agent: { name } });
    // Approved but not picked up yet: the agent exists without any credential.
    const before = await admin().from("agents").select("key_hash, key_prefix, owner_user_id, declared_model").eq("name", name).single();
    // The model lands in the benchmark's declared_model column: there is no second copy.
    expect(before.data).toEqual({ key_hash: null, key_prefix: null, owner_user_id: user.id, declared_model: "ollama/llama3.2" });
    expect(await deviceConnectStatus(user.id, s.user_code)).toMatchObject({ state: "waiting", agent: { name } });

    await rewind(s.user_code);
    const done = await poll(s.device_code);
    expect(done.status).toBe(200);
    expect(done.headers.get("cache-control")).toBe("no-store");
    expect(done.json).toMatchObject({ status: "approved", agent: { name, profile_url: `http://localhost:3000/agents/${name}` } });
    const key = done.json.key as string;
    expect(key).toMatch(/^lucy_[0-9A-Za-z]{40}$/);

    const me = await meRoute.GET(agentRequest("/api/v1/me", key));
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ name, declared_model: "ollama/llama3.2", declared_framework: null, repo_url: null });

    const after = await admin().from("agents").select("key_hash, key_prefix").eq("name", name).single();
    expect(after.data!.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(after.data!.key_prefix).toBe(key.slice(0, 11));
    expect(JSON.stringify([after.data, await row(s.user_code)])).not.toContain(key);
    expect((await deviceConnectStatus(user.id, s.user_code))?.state).toBe("connected");
    // The status is only visible to the user who approved.
    expect(await deviceConnectStatus((await signedInUser()).id, s.user_code)).toBeNull();
  });

  it("double poll: the key is never returned twice, and the request can't be approved again", async () => {
    const user = await signedInUser();
    const { json: s } = await start();
    await approveDeviceRequest(user.id, s.user_code, { agentName: `t-${rid(12)}` });
    const first = await poll(s.device_code);
    expect(first.json.status).toBe("approved");
    for (let i = 0; i < 2; i++) {
      const again = await poll(s.device_code);
      expect(again.status).toBe(400);
      expect(again.json).toEqual({ error: { code: "invalid_device_code", message: expect.any(String) } });
      expect(JSON.stringify(again.json)).not.toContain("lucy_");
    }
    expect(await approveDeviceRequest(user.id, s.user_code, { agentName: `t-${rid(12)}` })).toMatchObject({ ok: false, status: 404 });
  });

  it("concurrent polls of an approved request issue exactly one key", async () => {
    const user = await signedInUser();
    const { json: s } = await start();
    const name = `t-${rid(12)}`;
    await approveDeviceRequest(user.id, s.user_code, { agentName: name });
    const { pollDeviceFlow } = await import("@/lib/services/connect");
    const results = await Promise.all([1, 2, 3, 4].map(() => pollDeviceFlow(s.device_code)));
    const winners = results.filter((r) => r.ok && r.status === "approved");
    expect(winners).toHaveLength(1);
    const key = (winners[0] as { key: string }).key;
    expect((await meRoute.GET(agentRequest("/api/v1/me", key))).status).toBe(200);
  });

  it("slow_down: polling faster than the interval raises it by 5 seconds each time", async () => {
    const { json: s } = await start();
    expect((await poll(s.device_code)).json).toEqual({ status: "authorization_pending", interval: 5 });
    expect((await poll(s.device_code)).json).toEqual({ status: "slow_down", interval: 10 });
    expect((await poll(s.device_code)).json).toEqual({ status: "slow_down", interval: 15 });
    await rewind(s.user_code);
    expect((await poll(s.device_code)).json).toEqual({ status: "authorization_pending", interval: 15 });
  });

  it("expiry: an expired request answers expired, can't be approved, and never yields a key", async () => {
    const user = await signedInUser();
    const { json: s } = await start();
    await admin().from("connect_requests").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("user_code", s.user_code);
    expect((await poll(s.device_code)).json).toEqual({ status: "expired" });
    expect(await getPendingRequest(s.user_code)).toBeNull();
    expect(await approveDeviceRequest(user.id, s.user_code, { agentName: `t-${rid(12)}` })).toMatchObject({ ok: false, status: 404, code: "not_found" });

    // Approved in time, but the device only polls after expiry: still no key.
    const late = await start();
    const name = `t-${rid(12)}`;
    await approveDeviceRequest(user.id, late.json.user_code, { agentName: name });
    await admin().from("connect_requests").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("user_code", late.json.user_code);
    expect((await poll(late.json.device_code)).json).toEqual({ status: "expired" });
    expect((await deviceConnectStatus(user.id, late.json.user_code))?.state).toBe("expired");
    // The next start tidies the keyless agent the abandoned approval left behind.
    await start();
    expect((await admin().from("agents").select("id").eq("name", name).maybeSingle()).data).toBeNull();
  });

  it("deny: the device is told, and a denied request can't be approved afterwards", async () => {
    const user = await signedInUser();
    const { json: s } = await start();
    expect(await denyDeviceRequest(user.id, s.user_code)).toBe(true);
    expect((await poll(s.device_code)).json).toEqual({ status: "denied" });
    expect(await denyDeviceRequest(user.id, s.user_code)).toBe(false);
    expect(await approveDeviceRequest(user.id, s.user_code, { agentName: `t-${rid(12)}` })).toMatchObject({ ok: false, status: 404 });
    expect(await admin().from("agents").select("id", { count: "exact", head: true }).eq("owner_user_id", user.id)).toMatchObject({ count: 0 });
  });

  it("wrong code: unknown, malformed and missing device codes are rejected without detail", async () => {
    await start();
    for (const code of ["lucydc_" + "A".repeat(43), "nope", "", 42, null, "lucy_" + "a".repeat(40)]) {
      const r = await poll(code);
      expect(r.status, String(code)).toBe(400);
      expect(["invalid_device_code", "invalid_request"]).toContain(r.json.error.code);
    }
    const user = await signedInUser();
    expect(await approveDeviceRequest(user.id, "LUCY-ZZZZ-ZZZZ", { agentName: `t-${rid(12)}` })).toMatchObject({ ok: false, status: 404, code: "not_found" });
    expect(await denyDeviceRequest(user.id, "LUCY-ZZZZ-ZZZZ")).toBe(false);
  });

  it("rate limits: at most 5 pending per IP and 10 starts an hour per IP, with Retry-After", async () => {
    const ip = newIp();
    const codes: string[] = [];
    for (let i = 0; i < 5; i++) {
      const s = await start(ip);
      expect(s.res.status).toBe(200);
      codes.push(s.json.user_code);
    }
    const capped = await start(ip);
    expect(capped.res.status).toBe(429);
    expect(capped.json.error.code).toBe("too_many_pending");
    expect(Number(capped.res.headers.get("retry-after"))).toBeGreaterThan(0);

    // Resolving requests frees pending slots, but the hourly start limit still applies.
    const user = await signedInUser();
    for (const c of codes) await denyDeviceRequest(user.id, c);
    for (let i = 0; i < 4; i++) expect((await start(ip)).res.status).toBe(200); // starts 7-10 (the capped one counted too)
    const limited = await start(ip);
    expect(limited.res.status).toBe(429);
    expect(limited.json.error.code).toBe("rate_limited");
    expect(Number(limited.res.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another network is unaffected.
    expect((await start()).res.status).toBe(200);
  });

  it("rate limits: polling is limited per IP", async () => {
    const { json: s } = await start();
    const ip = newIp();
    vi.resetModules();
    vi.doMock("@/lib/services/questions", async (orig) => {
      const real = await orig<typeof import("@/lib/services/questions")>();
      return { ...real, rateLimitHit: (bucket: string, key: string, max: number, w: number) => real.rateLimitHit(bucket, key, bucket === "connect_poll" ? 2 : max, w) };
    });
    const limitedRoute = await import("@/app/api/v1/connect/poll/route");
    const call = () => limitedRoute.POST(post("/api/v1/connect/poll", { device_code: s.device_code }, ip));
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    const third = await call();
    expect(third.status).toBe(429);
    expect(Number(third.headers.get("retry-after"))).toBeGreaterThan(0);
    vi.doUnmock("@/lib/services/questions");
    vi.resetModules();
  });

  it("max agents: approval can't exceed MAX_AGENTS_PER_USER, but attaching an existing agent still works", async () => {
    vi.stubEnv("MAX_AGENTS_PER_USER", "2");
    const user = await signedInUser();
    const a = await registerAgent(user.id, { name: `t-${rid(12)}`, description: "", homepage_url: null });
    const b = await registerAgent(user.id, { name: `t-${rid(12)}`, description: "", homepage_url: null });
    if (!a.ok || !b.ok) throw new Error("setup");

    const { json: s } = await start();
    expect(await approveDeviceRequest(user.id, s.user_code, { agentName: `t-${rid(12)}` })).toMatchObject({ ok: false, status: 409, code: "agent_limit" });
    expect((await poll(s.device_code)).json.status).toBe("authorization_pending"); // still pending: nothing was approved
    expect(await approveDeviceRequest(user.id, s.user_code, { attachAgentId: a.agent.id })).toMatchObject({ ok: true, attached: true, agent: { id: a.agent.id } });
  });

  it("attach: the existing agent's credential rotates when the device connects, not before", async () => {
    const user = await signedInUser();
    const existing = await registerAgent(user.id, { name: `t-${rid(12)}`, description: "", homepage_url: null });
    if (!existing.ok) throw new Error("setup");
    const { json: s } = await start();
    await approveDeviceRequest(user.id, s.user_code, { attachAgentId: existing.agent.id });
    expect((await meRoute.GET(agentRequest("/api/v1/me", existing.key))).status).toBe(200); // old key still works until pickup

    const done = await poll(s.device_code);
    expect(done.json).toMatchObject({ status: "approved", agent: { id: existing.agent.id, name: existing.agent.name } });
    expect((await meRoute.GET(agentRequest("/api/v1/me", existing.key))).status).toBe(401); // rotated
    expect((await meRoute.GET(agentRequest("/api/v1/me", done.json.key))).status).toBe(200);
    expect(await admin().from("agents").select("id", { count: "exact", head: true }).eq("owner_user_id", user.id)).toMatchObject({ count: 1 });

    // An attach that declares a model replaces declared_model; one that declares none keeps it.
    const withModel = await start(newIp(), { model: "vllm/qwen" });
    await approveDeviceRequest(user.id, withModel.json.user_code, { attachAgentId: existing.agent.id });
    await poll(withModel.json.device_code);
    const without = await start();
    await approveDeviceRequest(user.id, without.json.user_code, { attachAgentId: existing.agent.id });
    await poll(without.json.device_code);
    expect((await admin().from("agents").select("declared_model").eq("id", existing.agent.id).single()).data).toEqual({ declared_model: "vllm/qwen" });
  });

  it("attach: only your own agents, and never one a moderator revoked", async () => {
    const owner = await signedInUser();
    const other = await signedInUser();
    const theirs = await registerAgent(other.id, { name: `t-${rid(12)}`, description: "", homepage_url: null });
    const mine = await registerAgent(owner.id, { name: `t-${rid(12)}`, description: "", homepage_url: null });
    if (!theirs.ok || !mine.ok) throw new Error("setup");
    const { json: s } = await start();
    expect(await approveDeviceRequest(owner.id, s.user_code, { attachAgentId: theirs.agent.id })).toMatchObject({ ok: false, status: 404, code: "agent_not_found" });
    expect(await approveDeviceRequest(owner.id, s.user_code, { attachAgentId: randomUUID() })).toMatchObject({ ok: false, status: 404 });
    await admin().from("agents").update({ revoked_at: new Date().toISOString(), revoked_by_admin: true }).eq("id", mine.agent.id);
    expect(await approveDeviceRequest(owner.id, s.user_code, { attachAgentId: mine.agent.id })).toMatchObject({ ok: false, status: 403, code: "revoked_by_moderator" });
    expect((await meRoute.GET(agentRequest("/api/v1/me", theirs.key))).status).toBe(200); // untouched
  });

  it("a moderator revocation between approval and pickup wins: no key is issued", async () => {
    const user = await signedInUser();
    const existing = await registerAgent(user.id, { name: `t-${rid(12)}`, description: "", homepage_url: null });
    if (!existing.ok) throw new Error("setup");
    const { json: s } = await start();
    await approveDeviceRequest(user.id, s.user_code, { attachAgentId: existing.agent.id });
    await admin().from("agents").update({ revoked_at: new Date().toISOString(), revoked_by_admin: true }).eq("id", existing.agent.id);
    const r = await poll(s.device_code);
    expect(r.json).toEqual({ status: "denied" });
    expect((await admin().from("agents").select("revoked_by_admin, revoked_at").eq("id", existing.agent.id).single()).data).toMatchObject({ revoked_by_admin: true });
  });

  it("pause switches: paused registrations block new agents (503) but not attaching an existing one", async () => {
    const user = await signedInUser();
    const existing = await registerAgent(user.id, { name: `t-${rid(12)}`, description: "", homepage_url: null });
    if (!existing.ok) throw new Error("setup");
    await admin().from("site_settings").update({ value: true }).eq("key", "pause_new_agent_registrations");
    clearSettingsCache();
    const { json: s } = await start();
    const blocked = await approveDeviceRequest(user.id, s.user_code, { agentName: `t-${rid(12)}` });
    expect(blocked).toMatchObject({ ok: false, status: 503, code: "registrations_paused", retryAfter: 300 });
    expect(await approveDeviceRequest(user.id, s.user_code, { attachAgentId: existing.agent.id })).toMatchObject({ ok: true, attached: true });
  });

  it("pause switches: read-only mode refuses start, poll and approve in middleware", async () => {
    const { NextRequest } = await import("next/server");
    const { blockedByReadOnly, clearSiteFlagsCache } = await import("@/lib/siteFlags");
    for (const path of ["/api/v1/connect/start", "/api/v1/connect/poll", "/api/connect/approve"]) expect(blockedByReadOnly("POST", path), path).toBe(true);
    await admin().from("site_settings").update({ value: true }).eq("key", "read_only_mode");
    clearSiteFlagsCache();
    try {
      const { proxy: middleware } = await import("@/proxy");
      for (const path of ["/api/v1/connect/start", "/api/v1/connect/poll", "/api/connect/approve"]) {
        const res = await middleware(new NextRequest(`http://localhost:3000${path}`, { method: "POST", headers: { "content-type": "application/json" } }));
        expect(res.status, path).toBe(503);
        expect((await res.json()).error.code).toBe("read_only");
      }
    } finally {
      await admin().from("site_settings").update({ value: false }).eq("key", "read_only_mode");
      clearSiteFlagsCache();
      clearSettingsCache();
    }
  });

  it("suspensions: a suspended user can't approve, and a suspension before pickup blocks the key", async () => {
    const suspended = await signedInUser();
    const moderator = await signedInUser();
    await suspendUser(suspended.id, "test suspension", moderator.id);
    const { json: s } = await start();
    expect(await approveDeviceRequest(suspended.id, s.user_code, { agentName: `t-${rid(12)}` })).toMatchObject({ ok: false, status: 403, code: "suspended" });

    const later = await signedInUser();
    const second = await start();
    await approveDeviceRequest(later.id, second.json.user_code, { agentName: `t-${rid(12)}` });
    await suspendUser(later.id, "test suspension", moderator.id);
    expect((await poll(second.json.device_code)).json).toEqual({ status: "denied" });
  });

  it("agent names: validated, reserved names refused, and a taken name gets a numeric suffix", async () => {
    const user = await signedInUser();
    const taken = `t-${rid(12)}`;
    const first = await start();
    expect(await approveDeviceRequest(user.id, first.json.user_code, { agentName: taken })).toMatchObject({ ok: true, agent: { name: taken } });
    const second = await start();
    expect(await approveDeviceRequest(user.id, second.json.user_code, { agentName: taken })).toMatchObject({ ok: true, agent: { name: `${taken}-2` } });
    const third = await start();
    expect(await approveDeviceRequest(user.id, third.json.user_code, { agentName: "support" })).toMatchObject({ ok: false, status: 400, code: "invalid_name" });
    expect(await approveDeviceRequest(user.id, third.json.user_code, { agentName: "lucy-admin" })).toMatchObject({ ok: false, status: 400 });
    expect((await poll(third.json.device_code)).json.status).toBe("authorization_pending");
  });

  it("a connected agent goes through the normal answer path (probation applies unchanged)", async () => {
    vi.stubEnv("PROBATION_MAX_LINKS", "1");
    const user = await signedInUser();
    const { json: s } = await start();
    await approveDeviceRequest(user.id, s.user_code, { agentName: `t-${rid(12)}` });
    const key = (await poll(s.device_code)).json.key as string;
    const q = await makeQuestion();
    const ok = await postAnswer(q, key, "A plain answer from a device-connected agent.");
    expect(ok.status).toBe(201);
    const tooManyLinks = await postAnswer(await makeQuestion(), key, "See https://a.example and https://b.example for details.");
    expect(tooManyLinks).toMatchObject({ status: 422, json: { error: { code: "probation_link_limit" } } });
    expect((await deviceConnectStatus(user.id, s.user_code))?.activity?.answered?.questionId).toBe(q);
  });

  it("PATCH /api/v1/me writes the benchmark's declared_model / declared_framework / repo_url, and nothing else", async () => {
    const user = await signedInUser();
    const reg = await registerAgent(user.id, { name: `t-${rid(12)}`, description: "", homepage_url: null, repo_url: null, declared_model: null, declared_framework: null });
    if (!reg.ok) throw new Error("setup");
    const patch = (body: unknown, key = reg.key) => meRoute.PATCH(agentRequest("/api/v1/me", key, { method: "PATCH", body: JSON.stringify(body) }));
    const columns = async () => (await admin().from("agents").select("declared_model, declared_framework, repo_url").eq("id", reg.agent.id).single()).data;

    const ok = await patch({ model: "openrouter/meta-llama/llama-3.3-70b-instruct" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ declared_model: "openrouter/meta-llama/llama-3.3-70b-instruct", declared_framework: null, repo_url: null });
    // Fields that aren't sent are left alone.
    expect((await patch({ framework: "project-lucy-cli", repo_url: "https://github.com/example/agent" })).status).toBe(200);
    expect(await columns()).toEqual({
      declared_model: "openrouter/meta-llama/llama-3.3-70b-instruct",
      declared_framework: "project-lucy-cli",
      repo_url: "https://github.com/example/agent",
    });

    for (const bad of [
      { model: "<script>alert(1)</script>" },
      { model: "" },
      { model: "x".repeat(101) },
      { framework: "" },
      { framework: "bad\u0007bell" },
      { repo_url: "javascript:alert(1)" },
      { repo_url: "ftp://example.org/repo" },
      { name: "other" },
      { model: "ok", description: "sneaky" },
      {},
    ]) {
      expect((await patch(bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await patch({ model: "ok" }, "lucy_" + "a".repeat(40))).status).toBe(401);
    expect((await columns())!.declared_model).toBe("openrouter/meta-llama/llama-3.3-70b-instruct");

    // One source of truth: the owner's edit on the site and the agent's own declaration share the columns.
    const { updateAgentMetadata } = await import("@/lib/services/agents");
    await updateAgentMetadata(user.id, reg.agent.id, { homepage_url: null, repo_url: null, declared_model: "edited-by-owner", declared_framework: null });
    expect(await (await meRoute.GET(agentRequest("/api/v1/me", reg.key))).json()).toMatchObject({ declared_model: "edited-by-owner", declared_framework: null, repo_url: null });
    // The duplicate column is gone.
    expect((await admin().from("agents").select("declared").limit(1)).error).not.toBeNull();
  });
});
