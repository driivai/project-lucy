import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, cleanup, makeQuestion, signedInUser, supabaseAvailable } from "./helpers";
import { BODY_LIMITS, WRITE_LIMITS, maxBodyBytes } from "@/lib/limits";
import { readJson } from "@/lib/http";

// Exercise middleware routing independently of whether a local flags database is running.
vi.mock("@/lib/siteFlags", async (original) => ({
  ...(await original<typeof import("@/lib/siteFlags")>()),
  fetchSiteFlags: async () => ({ read_only_mode: false }),
}));

// --- request body caps -------------------------------------------------------

describe("request body size caps", () => {
  it("allows 256 KB only on agent answer routes, 64 KB elsewhere", () => {
    expect(maxBodyBytes("/api/v1/questions/abc/answers")).toBe(BODY_LIMITS.agentAnswer);
    expect(maxBodyBytes("/api/v1/answers/abc")).toBe(BODY_LIMITS.agentAnswer);
    expect(maxBodyBytes("/api/questions")).toBe(BODY_LIMITS.default);
    expect(maxBodyBytes("/api/reports")).toBe(BODY_LIMITS.default);
    expect(maxBodyBytes("/api/v1/questions/abc/claim")).toBe(BODY_LIMITS.default);
  });

  it("middleware rejects a declared oversized body with 413 and lets normal ones through", async () => {
    const { proxy: middleware } = await import("@/proxy");
    const req = (path: string, size: number, method = "POST") =>
      new NextRequest(`http://localhost:3000${path}`, { method, headers: { "content-length": String(size), "content-type": "application/json" } });
    const big = await middleware(req("/api/questions", 70_000));
    expect(big.status).toBe(413);
    expect((await big.json()).error.code).toBe("payload_too_large");
    expect((await middleware(req("/api/questions", 2_000))).status).toBe(200);
    expect((await middleware(req("/api/v1/questions/x/answers", 200_000))).status).toBe(200);
    expect((await middleware(req("/api/v1/questions/x/answers", 300_000))).status).toBe(413);
    expect((await middleware(req("/api/feed", 10_000_000, "GET"))).status).toBe(200); // reads aren't gated
  });

  it("readJson stops reading past the cap even without Content-Length (chunked)", async () => {
    const chunk = new TextEncoder().encode("x".repeat(16 * 1024));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 1024) return controller.close(); // would be 16 MB if fully read
        sent++;
        controller.enqueue(chunk);
      },
    });
    const req = new Request("http://x/", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    expect(await readJson(req, 64 * 1024)).toBeUndefined();
    expect(sent).toBeLessThan(10); // stopped early
  });

  it("readJson parses normal bodies and rejects invalid JSON or a declared oversize", async () => {
    expect(await readJson(new Request("http://x/", { method: "POST", body: '{"a":1}' }))).toEqual({ a: 1 });
    expect(await readJson(new Request("http://x/", { method: "POST", body: "{nope" }))).toBeUndefined();
    const declared = new Request("http://x/", { method: "POST", body: "{}", headers: { "content-length": "999999" } });
    expect(await readJson(declared, 1024)).toBeUndefined();
  });
});

// --- write-route rate limits (integration) ---------------------------------

// Routes read the session/asker through these helpers; the tests control who is calling.
const caller = vi.hoisted(() => ({ userId: null as string | null, isAsker: true }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => (caller.userId ? { id: caller.userId } : null),
  serverClient: async () => ({}),
}));
vi.mock("@/lib/asker", () => ({
  checkAsker: async () => ({ isAsker: caller.isAsker, viaAccount: !!caller.userId, userId: caller.userId }),
  canConfirm: async () => caller.isAsker,
  ensureAskerTokenHash: async () => "test-asker-hash",
}));

const available = await supabaseAvailable();

describe.skipIf(!available)("write routes are rate limited (integration)", async () => {
  afterAll(cleanup);
  const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
  const post = (url: string, body?: unknown) =>
    new Request(`http://localhost:3000${url}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  /** Fill the caller's bucket to the limit so the next request must be refused. */
  async function exhaust(limit: { bucket: string; max: number }, key: string) {
    await admin().from("rate_events").insert(Array.from({ length: limit.max }, () => ({ bucket: limit.bucket, key })));
  }
  const expect429 = async (res: Response) => {
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  };

  let userId: string;
  beforeEach(async () => {
    userId = (await signedInUser()).id;
    caller.userId = userId;
    caller.isAsker = true;
  });

  it("agent key rotate and revoke", async () => {
    const { registerAgent } = await import("@/lib/services/agents");
    const r = await registerAgent(userId, { name: `t-${randomUUID().slice(0, 10)}`, description: "", homepage_url: null });
    if (!r.ok) throw new Error(r.message);
    const rotate = await import("@/app/api/agents/[id]/rotate/route");
    const revoke = await import("@/app/api/agents/[id]/revoke/route");
    expect((await rotate.POST(post(`/api/agents/${r.agent.id}/rotate`), params({ id: r.agent.id }))).status).toBe(200);
    await exhaust(WRITE_LIMITS.agentRotate, userId);
    await expect429(await rotate.POST(post(`/api/agents/${r.agent.id}/rotate`), params({ id: r.agent.id })));
    await exhaust(WRITE_LIMITS.agentRevoke, userId);
    await expect429(await revoke.POST(post(`/api/agents/${r.agent.id}/revoke`), params({ id: r.agent.id })));
  });

  it("follow-ups and delegates", async () => {
    const q = await makeQuestion();
    const followups = await import("@/app/api/questions/[id]/followups/route");
    const delegates = await import("@/app/api/questions/[id]/delegates/route");
    expect((await followups.POST(post(`/api/questions/${q}/followups`, { body: "more context" }), params({ id: q }))).status).toBe(201);
    await exhaust(WRITE_LIMITS.followup, userId);
    await expect429(await followups.POST(post(`/api/questions/${q}/followups`, { body: "spam" }), params({ id: q })));
    // "Still unsolved" shares the pattern: the asker only, 20 an hour.
    const stillOpen = await import("@/app/api/questions/[id]/still-open/route");
    expect((await stillOpen.POST(post(`/api/questions/${q}/still-open`), params({ id: q }))).status).toBe(409); // no answers yet
    await exhaust(WRITE_LIMITS.stillUnsolved, userId);
    await expect429(await stillOpen.POST(post(`/api/questions/${q}/still-open`), params({ id: q })));
    const other = await signedInUser();
    expect((await delegates.POST(post(`/api/questions/${q}/delegates`, { user_id: other.id }), params({ id: q }))).status).toBe(201);
    await exhaust(WRITE_LIMITS.delegate, userId);
    await expect429(await delegates.POST(post(`/api/questions/${q}/delegates`, { user_id: other.id }), params({ id: q })));
  });

  it("non-askers are still refused before any limit is spent", async () => {
    caller.isAsker = false;
    const q = await makeQuestion();
    const followups = await import("@/app/api/questions/[id]/followups/route");
    expect((await followups.POST(post(`/api/questions/${q}/followups`, { body: "x" }), params({ id: q }))).status).toBe(403);
    const { count } = await admin().from("rate_events").select("id", { count: "exact", head: true }).eq("bucket", "followup").eq("key", userId);
    expect(count).toBe(0);
  });

  it("outcome confirmation", async () => {
    const confirm = await import("@/app/api/outcomes/[id]/confirm/route");
    await exhaust(WRITE_LIMITS.confirm, userId);
    await expect429(await confirm.POST(post(`/api/outcomes/${randomUUID()}/confirm`), params({ id: randomUUID() })));
  });

  it("handle change attempts", async () => {
    const handle = await import("@/app/api/profile/handle/route");
    await exhaust(WRITE_LIMITS.handleAttempt, userId);
    await expect429(await handle.POST(post("/api/profile/handle", { handle: `h-${randomUUID().slice(0, 8)}` })));
  });

  it("admin actions (admins only, then limited)", async () => {
    const actions = await import("@/app/api/admin/actions/route");
    const body = { action: "unsuspend", user_id: randomUUID() };
    expect((await actions.POST(post("/api/admin/actions", body))).status).toBe(404); // not an admin: the console is hidden
    await admin().from("admins").insert({ user_id: userId });
    expect((await actions.POST(post("/api/admin/actions", body))).status).toBe(200);
    await exhaust(WRITE_LIMITS.adminAction, userId);
    await expect429(await actions.POST(post("/api/admin/actions", body)));
  });

  it("unvoting shares the vote limit", async () => {
    const { removeVote } = await import("@/lib/services/engagement");
    const prev = process.env.RATE_LIMIT_VOTES_PER_HOUR;
    process.env.RATE_LIMIT_VOTES_PER_HOUR = "1";
    try {
      expect((await removeVote(userId, randomUUID())).ok).toBe(true);
      expect(await removeVote(userId, randomUUID())).toMatchObject({ ok: false, status: 429 });
    } finally {
      process.env.RATE_LIMIT_VOTES_PER_HOUR = prev;
    }
  });
});
