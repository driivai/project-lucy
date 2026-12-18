import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as approve } from "@/app/api/oauth/approve/route";

// The MCP OAuth consent decision: session + same-origin + Turnstile before anything is granted.
const mocks = vi.hoisted(() => ({ currentUser: vi.fn(), approveAuthorization: vi.fn(), denyAuthorization: vi.fn(), enforceLimit: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: mocks.currentUser }));
vi.mock("@/lib/services/oauth", () => ({ approveAuthorization: mocks.approveAuthorization, denyAuthorization: mocks.denyAuthorization }));
vi.mock("@/lib/rateLimit", () => ({ enforceLimit: mocks.enforceLimit }));

const REQUEST_ID = "00000000-0000-4000-8000-0000000000aa";
const request = (body: Record<string, unknown>) =>
  new Request("https://app.example.org/api/oauth/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const approveBody = (extra: Record<string, unknown> = {}) => ({ action: "approve", request_id: REQUEST_ID, agent_name: "ada-claude", ...extra });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.currentUser.mockResolvedValue({ id: "user-1" });
  mocks.enforceLimit.mockResolvedValue(null);
  mocks.approveAuthorization.mockResolvedValue({ ok: true, redirect_to: "https://client.example/cb?code=lucyac_x&state=s", agent: { id: "a1", name: "ada-claude" }, attached: false });
  mocks.denyAuthorization.mockResolvedValue({ ok: true, redirect_to: "https://client.example/cb?error=access_denied&state=s" });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("POST /api/oauth/approve (MCP consent)", () => {
  it("requires a session", async () => {
    mocks.currentUser.mockResolvedValue(null);
    for (const body of [approveBody(), { action: "deny", request_id: REQUEST_ID }]) expect((await approve(request(body))).status).toBe(401);
    expect(mocks.approveAuthorization).not.toHaveBeenCalled();
    expect(mocks.denyAuthorization).not.toHaveBeenCalled();
  });

  it("requires Turnstile with the approve action, and fails closed in production without a secret", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await approve(request(approveBody()))).status).toBe(503);

    vi.stubEnv("TURNSTILE_SECRET_KEY", "test-only");
    expect((await approve(request(approveBody()))).status).toBe(403);
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ success: true, action: "ask" }))
      .mockResolvedValueOnce(Response.json({ success: true, action: "approve_connect" }));
    expect((await approve(request(approveBody({ turnstile_token: "from-another-form" })))).status).toBe(403);
    expect(mocks.approveAuthorization).not.toHaveBeenCalled();

    const ok = await approve(request(approveBody({ turnstile_token: "good" })));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(await ok.json()).toMatchObject({ status: "approved", redirect_to: "https://client.example/cb?code=lucyac_x&state=s", agent: { name: "ada-claude" } });
    expect(mocks.approveAuthorization).toHaveBeenCalledExactlyOnceWith("user-1", REQUEST_ID, { agentName: "ada-claude" });
  });

  it("validates the request id and the agent choice; attaching needs the rotation confirmed", async () => {
    for (const body of [
      { action: "approve", request_id: "nope", agent_name: "ada-claude" },
      { action: "approve", request_id: REQUEST_ID },
      { action: "approve", request_id: REQUEST_ID, agent_name: "support" },
      { action: "approve", request_id: REQUEST_ID, attach_agent_id: REQUEST_ID },
      { action: "approve", user_code: "LUCY-BCDF", agent_name: "ada-claude" },
    ]) {
      expect((await approve(request(body))).status, JSON.stringify(body)).toBe(400);
    }
    expect(mocks.approveAuthorization).not.toHaveBeenCalled();
    expect((await approve(request({ action: "approve", request_id: REQUEST_ID, attach_agent_id: REQUEST_ID, confirm_rotate: true }))).status).toBe(200);
    expect(mocks.approveAuthorization).toHaveBeenLastCalledWith("user-1", REQUEST_ID, { attachAgentId: REQUEST_ID });
  });

  it("deny returns the client's access_denied redirect without Turnstile; never a token", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("TURNSTILE_SECRET_KEY", "test-only");
    const res = await approve(request({ action: "deny", request_id: REQUEST_ID }));
    const json = await res.json();
    expect(json).toEqual({ ok: true, status: "denied", redirect_to: "https://client.example/cb?error=access_denied&state=s" });
    expect(JSON.stringify(json)).not.toMatch(/lucyat_|lucyrt_/);
  });

  it("is rate limited per user and covered by the CSRF gate", async () => {
    mocks.enforceLimit.mockResolvedValueOnce(Response.json({ error: { code: "rate_limited" } }, { status: 429 }));
    expect((await approve(request(approveBody()))).status).toBe(429);
    const { proxy: middleware } = await import("@/proxy");
    const cross = await middleware(new NextRequest("http://localhost:3000/api/oauth/approve", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" } }));
    expect(cross.status).toBe(403);
  });
});
