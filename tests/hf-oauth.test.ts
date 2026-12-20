import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  exchangeCode,
  fetchUserinfo,
  hasInferenceScope,
  HF_SCOPES,
  HfOAuthError,
  pkceChallenge,
  refreshAccessToken,
  safeReturnPath,
  startOAuth,
  verifyCallbackState,
} from "@/lib/hfOAuth";
import type { Keyring } from "@/lib/tokenCrypto";

const ring = (version = 1): Keyring => ({ current: { version, key: randomBytes(32) }, old: new Map() });
const USER = "11111111-1111-4111-8111-111111111111";

function start(r: Keyring, opts: { now?: number; next?: string } = {}) {
  const { url, cookie } = startOAuth(USER, { ring: r, clientId: "client-123", base: "https://huggingface.co", siteUrl: "https://lucy.example", ...opts });
  return { url: new URL(url), cookie };
}

describe("Sign in with Hugging Face: authorize request", () => {
  it("requests exactly openid, profile and inference-api with PKCE S256 and a random state", () => {
    const r = ring();
    const a = start(r);
    expect(a.url.origin + a.url.pathname).toBe("https://huggingface.co/oauth/authorize");
    expect(a.url.searchParams.get("scope")).toBe("openid profile inference-api");
    expect(HF_SCOPES).toEqual(["openid", "profile", "inference-api"]);
    expect(a.url.searchParams.get("response_type")).toBe("code");
    expect(a.url.searchParams.get("client_id")).toBe("client-123");
    expect(a.url.searchParams.get("redirect_uri")).toBe("https://lucy.example/api/hosted/hf/callback");
    expect(a.url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(a.url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const b = start(r);
    expect(b.url.searchParams.get("state")).not.toBe(a.url.searchParams.get("state"));
    expect(b.url.searchParams.get("code_challenge")).not.toBe(a.url.searchParams.get("code_challenge"));
    // The verifier never appears in the URL, and the cookie is ciphertext (no state/verifier in clear).
    expect(a.cookie).not.toContain(a.url.searchParams.get("state")!);
  });

  it("the callback accepts the matching state and returns the verifier whose S256 is the challenge", () => {
    const r = ring();
    const a = start(r, { next: "/agents/my-agent" });
    const check = verifyCallbackState({ cookie: a.cookie, state: a.url.searchParams.get("state"), userId: USER }, { ring: r });
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(pkceChallenge(check.verifier)).toBe(a.url.searchParams.get("code_challenge"));
    expect(check.next).toBe("/agents/my-agent");
  });

  it("rejects a missing, forged, expired, foreign-key or other-user state", () => {
    const r = ring();
    const a = start(r, { now: 1_000_000 });
    const state = a.url.searchParams.get("state");
    const v = (input: Partial<Parameters<typeof verifyCallbackState>[0]>, opts: { now?: number; ring?: Keyring } = {}) =>
      verifyCallbackState({ cookie: a.cookie, state, userId: USER, ...input }, { ring: r, now: 1_000_000, ...opts });
    expect(v({ cookie: undefined })).toEqual({ ok: false, code: "missing_state" });
    expect(v({ state: null })).toEqual({ ok: false, code: "missing_state" });
    expect(v({ state: `${state}x` })).toEqual({ ok: false, code: "bad_state" });
    // Tamper with the GCM tag's FIRST character: all 6 of its bits count. (Overwriting the last two
    // characters was a no-op about 1 run in 180, because the final one carries only 2 tag bits.)
    const [ver, iv, ct, tag] = a.cookie.split(".") as [string, string, string, string];
    const tampered = [ver, iv, ct, (tag[0] === "A" ? "B" : "A") + tag.slice(1)].join(".");
    expect(v({ cookie: tampered })).toEqual({ ok: false, code: "bad_state" });
    expect(v({}, { ring: ring() })).toEqual({ ok: false, code: "bad_state" }); // cookie made with another key
    expect(v({}, { now: 1_000_000 + 601_000 })).toEqual({ ok: false, code: "expired" });
    expect(v({ userId: "22222222-2222-4222-8222-222222222222" })).toEqual({ ok: false, code: "wrong_user" });
    // Another flow's state can't complete this one.
    const other = start(r, { now: 1_000_000 });
    expect(v({ state: other.url.searchParams.get("state") })).toEqual({ ok: false, code: "bad_state" });
  });

  it("only returns to Project Lucy agent pages", () => {
    expect(safeReturnPath("/agents/foo")).toBe("/agents/foo");
    expect(safeReturnPath("https://evil.example/agents/x")).toBe("/agents/connect/hosted");
    expect(safeReturnPath("//evil.example")).toBe("/agents/connect/hosted");
    expect(safeReturnPath("/admin")).toBe("/agents/connect/hosted");
    expect(safeReturnPath(null)).toBe("/agents/connect/hosted");
  });
});

describe("Sign in with Hugging Face: token endpoint", () => {
  afterEach(() => {
    delete process.env.HF_OAUTH_CLIENT_ID;
    delete process.env.HF_OAUTH_CLIENT_SECRET;
  });

  it("exchanges the code with client_secret_basic and the PKCE verifier", async () => {
    process.env.HF_OAUTH_CLIENT_ID = "cid";
    process.env.HF_OAUTH_CLIENT_SECRET = "csecret";
    const fetchImpl = vi.fn(async () =>
      Response.json({ access_token: "hf_oauth_ACCESS", refresh_token: "hf_oauth_REFRESH", expires_in: 28800, scope: "openid profile inference-api" }),
    ) as unknown as typeof fetch;
    const tokens = await exchangeCode("the-code", "the-verifier", fetchImpl, 0);
    expect(tokens).toEqual({ accessToken: "hf_oauth_ACCESS", refreshToken: "hf_oauth_REFRESH", expiresAt: new Date(28800_000).toISOString(), scope: "openid profile inference-api" });
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]! as [URL, RequestInit];
    expect(String(url)).toMatch(/\/oauth\/token$/);
    expect((init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("cid:csecret").toString("base64")}`);
    const form = new URLSearchParams(String(init.body));
    expect(Object.fromEntries(form)).toMatchObject({ grant_type: "authorization_code", code: "the-code", code_verifier: "the-verifier" });
    expect(form.get("client_secret")).toBeNull(); // never in the body
    expect(hasInferenceScope(tokens.scope)).toBe(true);
    expect(hasInferenceScope("openid profile")).toBe(false);
  });

  it("refreshes with grant_type=refresh_token", async () => {
    process.env.HF_OAUTH_CLIENT_ID = "cid";
    process.env.HF_OAUTH_CLIENT_SECRET = "csecret";
    const fetchImpl = vi.fn(async () => Response.json({ access_token: "hf_oauth_NEW", expires_in: 60 })) as unknown as typeof fetch;
    const t = await refreshAccessToken("hf_oauth_REFRESH", fetchImpl, 0);
    expect(t.accessToken).toBe("hf_oauth_NEW");
    expect(t.refreshToken).toBeNull();
    const init = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1] as RequestInit;
    expect(Object.fromEntries(new URLSearchParams(String(init.body)))).toEqual({ grant_type: "refresh_token", refresh_token: "hf_oauth_REFRESH" });
  });

  it("errors never carry the response body, code or tokens", async () => {
    const leaky = vi.fn(async () => new Response('{"error":"invalid_grant","code":"the-code","refresh_token":"hf_oauth_SECRET"}', { status: 400 })) as unknown as typeof fetch;
    const err = await exchangeCode("the-code", "v", leaky).catch((e) => e);
    expect(err).toBeInstanceOf(HfOAuthError);
    expect(String(err.message)).not.toMatch(/the-code|hf_oauth_SECRET|invalid_grant/);
    const err2 = await fetchUserinfo("hf_oauth_ACCESS", leaky).catch((e) => e);
    expect(String(err2.message)).not.toContain("hf_oauth_ACCESS");
  });

  it("reads the HF user id and a safe username from userinfo", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ sub: "abc123", preferred_username: "alice<script>" })) as unknown as typeof fetch;
    expect(await fetchUserinfo("t", fetchImpl)).toEqual({ sub: "abc123", username: null });
  });
});
