import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as approve } from "@/app/api/connect/approve/route";

// Exercise middleware routing independently of whether a local flags database is running.
vi.mock("@/lib/siteFlags", async (original) => ({
  ...(await original<typeof import("@/lib/siteFlags")>()),
  fetchSiteFlags: async () => ({ read_only_mode: false }),
}));

// /api/connect/approve: session + same-origin + Turnstile, before anything is approved.
const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  approveDeviceRequest: vi.fn(),
  denyDeviceRequest: vi.fn(),
  enforceLimit: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/services/connect", () => ({ approveDeviceRequest: mocks.approveDeviceRequest, denyDeviceRequest: mocks.denyDeviceRequest }));
vi.mock("@/lib/rateLimit", () => ({ enforceLimit: mocks.enforceLimit }));

const request = (body: Record<string, unknown>) =>
  new Request("https://app.example.org/api/connect/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const approveBody = (extra: Record<string, unknown> = {}) => ({ action: "approve", user_code: "LUCY-BCDF-GHJK", agent_name: "sample-agent", ...extra });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.currentUser.mockResolvedValue({ id: "user-1" });
  mocks.enforceLimit.mockResolvedValue(null);
  mocks.approveDeviceRequest.mockResolvedValue({ ok: true, agent: { id: "agent-1", name: "sample-agent" }, attached: false });
  mocks.denyDeviceRequest.mockResolvedValue(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("POST /api/connect/approve", () => {
  it("requires a session for approve and deny", async () => {
    mocks.currentUser.mockResolvedValue(null);
    for (const body of [approveBody(), { action: "deny", user_code: "LUCY-BCDF-GHJK" }]) {
      const res = await approve(request(body));
      expect(res.status).toBe(401);
      expect((await res.json()).error.code).toBe("unauthorized");
    }
    expect(mocks.approveDeviceRequest).not.toHaveBeenCalled();
    expect(mocks.denyDeviceRequest).not.toHaveBeenCalled();
  });

  it("requires Turnstile: fails closed in production without a secret, rejects a missing or foreign token", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const unconfigured = await approve(request(approveBody()));
    expect(unconfigured.status).toBe(503);
    expect((await unconfigured.json()).error.code).toBe("bot_protection_unavailable");

    vi.stubEnv("TURNSTILE_SECRET_KEY", "test-only");
    const missing = await approve(request(approveBody()));
    expect(missing.status).toBe(403);
    expect((await missing.json()).error.code).toBe("turnstile_failed");

    const verify = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ success: false, "error-codes": ["invalid-input-response"] }))
      .mockResolvedValueOnce(Response.json({ success: true, action: "register_agent" })) // a token from another form
      .mockResolvedValueOnce(Response.json({ success: true, action: "approve_connect" }));
    expect((await approve(request(approveBody({ turnstile_token: "bad" })))).status).toBe(403);
    expect((await approve(request(approveBody({ turnstile_token: "other-form" })))).status).toBe(403);
    expect(mocks.approveDeviceRequest).not.toHaveBeenCalled();

    const ok = await approve(request(approveBody({ turnstile_token: "good" })));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, status: "approved", agent: { id: "agent-1", name: "sample-agent" }, attached: false });
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(verify).toHaveBeenCalledTimes(3);
    expect(mocks.approveDeviceRequest).toHaveBeenCalledExactlyOnceWith("user-1", "LUCY-BCDF-GHJK", { agentName: "sample-agent" });
  });

  it("never returns a key or device code", async () => {
    const res = await approve(request(approveBody()));
    const text = await res.text();
    expect(text).not.toMatch(/lucy_|lucydc_|key/);
  });

  it("validates the code and the agent choice", async () => {
    const bad: Record<string, unknown>[] = [
      { action: "approve", user_code: "nope", agent_name: "sample-agent" },
      { action: "approve", user_code: "LUCY-BCDF-GHJK" }, // no agent chosen
      { action: "approve", user_code: "LUCY-BCDF-GHJK", agent_name: "Bad Name!" },
      { action: "approve", user_code: "LUCY-BCDF-GHJK", agent_name: "support" }, // reserved
      { action: "approve", user_code: "LUCY-BCDF-GHJK", attach_agent_id: "not-a-uuid", confirm_rotate: true },
      { action: "approve", user_code: "LUCY-BCDF-GHJK", attach_agent_id: "00000000-0000-4000-8000-000000000001" }, // rotation not confirmed
      { action: "approve", user_code: "LUCY-BCDF-GHJK", attach_agent_id: "00000000-0000-4000-8000-000000000001", confirm_rotate: true, agent_name: "sample-agent" },
      { action: "grant", user_code: "LUCY-BCDF-GHJK" },
      {},
    ];
    for (const body of bad) expect((await approve(request(body))).status, JSON.stringify(body)).toBe(400);
    expect(mocks.approveDeviceRequest).not.toHaveBeenCalled();

    // What people type is normalized; attaching needs the explicit confirmation.
    expect((await approve(request({ action: "approve", user_code: " lucy bcdf ghjk ", agent_name: "Sample-Agent" }))).status).toBe(200);
    expect(mocks.approveDeviceRequest).toHaveBeenLastCalledWith("user-1", "LUCY-BCDF-GHJK", { agentName: "sample-agent" });
    const attach = { action: "approve", user_code: "LUCY-BCDF-GHJK", attach_agent_id: "00000000-0000-4000-8000-000000000001", confirm_rotate: true };
    expect((await approve(request(attach))).status).toBe(200);
    expect(mocks.approveDeviceRequest).toHaveBeenLastCalledWith("user-1", "LUCY-BCDF-GHJK", { attachAgentId: "00000000-0000-4000-8000-000000000001" });
  });

  it("deny needs no Turnstile, and reports a code that isn't pending", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "test-only");
    const res = await approve(request({ action: "deny", user_code: "LUCY-BCDF-GHJK" }));
    expect(await res.json()).toEqual({ ok: true, status: "denied" });
    expect(mocks.denyDeviceRequest).toHaveBeenCalledExactlyOnceWith("user-1", "LUCY-BCDF-GHJK");
    mocks.denyDeviceRequest.mockResolvedValue(false);
    expect((await approve(request({ action: "deny", user_code: "LUCY-BCDF-GHJK" }))).status).toBe(404);
  });

  it("is rate limited per user and passes service errors through with Retry-After", async () => {
    mocks.enforceLimit.mockResolvedValueOnce(Response.json({ error: { code: "rate_limited" } }, { status: 429, headers: { "Retry-After": "60" } }));
    expect((await approve(request(approveBody()))).status).toBe(429);
    expect(mocks.approveDeviceRequest).not.toHaveBeenCalled();

    mocks.approveDeviceRequest.mockResolvedValue({ ok: false, status: 503, code: "registrations_paused", message: "paused", retryAfter: 300 });
    const paused = await approve(request(approveBody()));
    expect(paused.status).toBe(503);
    expect(paused.headers.get("retry-after")).toBe("300");
    mocks.approveDeviceRequest.mockResolvedValue({ ok: false, status: 409, code: "agent_limit", message: "cap" });
    expect((await (await approve(request(approveBody()))).json()).error.code).toBe("agent_limit");
  });

  it("is covered by the CSRF gate (cookie-authenticated), unlike the device endpoints", async () => {
    const { proxy: middleware } = await import("@/proxy");
    const call = (path: string) =>
      middleware(new NextRequest(`http://localhost:3000${path}`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" } }));
    expect((await call("/api/connect/approve")).status).toBe(403);
    expect((await call("/api/v1/connect/start")).status).toBe(200);
    expect((await call("/api/v1/connect/poll")).status).toBe(200);
  });
});
