import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQuestion } from "@/lib/services/questions";
import { generateOAuthSecret, identityHash } from "@/lib/crypto";
import * as admin from "@/lib/supabase/admin";
import { DatabaseUnavailable } from "@/lib/supabase/result";
import { clearSiteFlagsCache, fetchSiteFlags } from "@/lib/siteFlags";
import { clearSettingsCache, getSiteSettings, SETTING_KEYS } from "@/lib/services/siteSettings";
import { adminRevokeAgent, dismissReports, isSuspended, unhideContent } from "@/lib/services/moderation";
import { mutedQuestionIds, usersWithAnswersMuted } from "@/lib/services/account";
import { notifySubscribers } from "@/lib/services/notify";
import { redactAndRestore, runRedactionBackfill } from "@/lib/services/privacy";
import { blindAnswerRefusal, openBlindQuestionIds } from "@/lib/services/blind";
import { POST as revoke } from "@/app/oauth/revoke/route";
import { runLeagueJob, type AgentJob } from "@/lib/services/agentJobs";
import * as agentApi from "@/lib/services/agentApi";

// Exercise the real Supabase response parser with an in-memory HTTP transport.
const gateway = vi.fn<typeof fetch>();
const ok = (data: unknown) => Response.json(data);
const unavailable = () => Response.json({ code: "XX000", message: "private database detail" }, { status: 400 });
const table = (url: Parameters<typeof fetch>[0]) => new URL(String(url)).pathname.split("/").pop();
const flags = Object.fromEntries(SETTING_KEYS.map((key) => [key, false]));

beforeEach(() => {
  vi.stubEnv("AGENT_KEY_PEPPER", "fixture-pepper");
  vi.stubEnv("IDENTITY_HASH_SECRET", "fixture-identity");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.invalid");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test");
  gateway.mockReset().mockImplementation(async () => unavailable());
  vi.spyOn(admin, "adminClient").mockReturnValue(createClient("https://db.invalid", "test", {
    auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: gateway },
  }));
});

afterEach(() => {
  clearSettingsCache();
  clearSiteFlagsCache();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("required database decisions", () => {
  const request = () => new Request("https://lucy.invalid/oauth/revoke", {
    method: "POST", body: new URLSearchParams({ token: generateOAuthSecret("access") }),
  });

  it.each(["oauth_tokens", "oauth_grants"])("returns a retryable revoke response on a %s error", async (failed) => {
    gateway.mockImplementation(async (url) => {
      if (table(url) === "rate_limit_hit") return ok(0);
      if (table(url) === failed) return unavailable();
      return ok([{ grant_id: "g" }]);
    });
    const res = await revoke(request());
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("30");
    expect(await res.text()).not.toContain("private database detail");
  });

  it("keeps unknown tokens idempotent", async () => {
    gateway.mockImplementation(async (url) => ok(table(url) === "rate_limit_hit" ? 0 : []));
    expect((await revoke(request())).status).toBe(200);
  });

  it("distinguishes an unavailable suspension record from a successful empty lookup", async () => {
    await expect(isSuspended("member")).rejects.toBeInstanceOf(DatabaseUnavailable);
    gateway.mockResolvedValueOnce(ok([]));
    expect(await isSuspended("member")).toBe(false);
    gateway.mockResolvedValueOnce(ok([{ user_id: "member" }]));
    expect(await isSuspended("member")).toBe(true);
  });

  it("never resolves reports after a failed restore or acknowledges failed moderator writes", async () => {
    await expect(unhideContent("question", "q", "mod")).rejects.toBeInstanceOf(DatabaseUnavailable);
    expect(gateway.mock.calls.map(([url]) => table(url))).toEqual(["questions"]);
    await expect(dismissReports("question", "q", "mod")).rejects.toBeInstanceOf(DatabaseUnavailable);
    await expect(adminRevokeAgent("agent", "mod")).rejects.toBeInstanceOf(DatabaseUnavailable);
  });

  it("refuses stale or malformed flags at the edge and on the server", async () => {
    vi.useFakeTimers();
    gateway.mockResolvedValueOnce(ok(flags)).mockResolvedValueOnce(ok(SETTING_KEYS.map((key) => ({ key, value: false }))));
    expect((await fetchSiteFlags(gateway)).read_only_mode).toBe(false);
    expect((await getSiteSettings()).read_only_mode).toBe(false);
    vi.advanceTimersByTime(6000);
    expect((await fetchSiteFlags(gateway)).read_only_mode).toBe(true);
    expect((await getSiteSettings()).read_only_mode).toBe(true);
    gateway.mockResolvedValueOnce(ok({ read_only_mode: "false" })).mockResolvedValueOnce(ok([]));
    expect((await fetchSiteFlags(gateway)).read_only_mode).toBe(true);
    expect((await getSiteSettings()).pause_league).toBe(true);
  });

  it("submits one redacted transaction and only a hash of the manage link", async () => {
    gateway.mockResolvedValueOnce(ok({ outcome: "created", id: "q" }));
    const result = await createQuestion({
      title: "Why does my email parser stop working?", body: "Input was jane.doe.privacy@gmail.com",
      email: undefined, size_tag: "everyday", sensitive_topics: [], debug: { symptom: "Failed on jane.doe.privacy@gmail.com" },
    }, { userId: null, ipHash: "ip", askerTokenHash: "device" }, { questionsPerHour: 2 });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.code);
    expect(gateway).toHaveBeenCalledOnce();
    const [url, init] = gateway.mock.calls[0]!;
    expect(table(url)).toBe("create_question_atomic");
    const payload = String(init?.body);
    expect(payload).not.toContain(result.manageToken);
    expect(payload).not.toContain("jane.doe.privacy@gmail.com");
    expect(JSON.parse(payload)).toMatchObject({
      p_manage_hash: identityHash(`manage:${result.manageToken}`, "fixture-identity"), p_redacted: true,
      p_ip_hash: "ip", p_device_hash: "device", p_hourly_limit: 2,
    });
  });

  it("never commits progress after a failed page read or claims success after a failed commit", async () => {
    await expect(runRedactionBackfill()).rejects.toThrow("read redaction checkpoint");
    gateway.mockResolvedValueOnce(ok([]));
    await expect(runRedactionBackfill()).rejects.toThrow("read redaction page");
    expect(gateway.mock.calls.some(([url]) => table(url) === "apply_redaction_page")).toBe(false);
    gateway.mockResolvedValueOnce(ok([])).mockResolvedValueOnce(ok([]));
    await expect(runRedactionBackfill()).rejects.toThrow("commit redaction page");
  });

  it.each(["answer_revisions", "redact_revision_in_place"])("keeps an answer hidden when %s fails", async (failed) => {
    gateway.mockImplementation(async (url) => {
      if (table(url) === failed) return unavailable();
      if (table(url) === "answers") return ok([{ id: "a", question_id: "q", body: "Clean text", attachments: [] }]);
      if (table(url) === "redact_answer_in_place") return ok(true);
      if (table(url) === "answer_revisions") return ok([{ id: "r", body: "Remove private phrase", attachments: [] }]);
      return unavailable();
    });
    await expect(redactAndRestore({ target_type: "answer", target_id: "a", manual_terms: ["private phrase"] }, "mod"))
      .rejects.toBeInstanceOf(DatabaseUnavailable);
    expect(gateway.mock.calls.some(([url]) => table(url) === failed)).toBe(true);
    expect(gateway.mock.calls.some(([url, opts]) => table(url) === "answers" && opts?.method === "PATCH")).toBe(false);
    expect(gateway.mock.calls.some(([url]) => table(url) === "content_reports")).toBe(false);
  });

  it("withholds scoped results and stops global publication when visibility is unknown", async () => {
    expect(await openBlindQuestionIds(["a", "b"])).toEqual(new Set(["a", "b"]));
    await expect(openBlindQuestionIds()).rejects.toBeInstanceOf(DatabaseUnavailable);
    await expect(blindAnswerRefusal("q", "a")).rejects.toBeInstanceOf(DatabaseUnavailable);
  });

  it("seeks past the server row cap even for short pages", async () => {
    gateway.mockResolvedValueOnce(ok([{ question_id: "a" }])).mockResolvedValueOnce(ok([{ question_id: "b" }])).mockResolvedValueOnce(ok([]));
    expect(await openBlindQuestionIds()).toEqual(new Set(["a", "b"]));
    expect(new URL(String(gateway.mock.calls[1]![0])).searchParams.get("question_id")).toBe("gt.a");
  });

  it("never sends on a failed preference read", async () => {
    gateway.mockResolvedValueOnce(ok([{ id: "q", status: "confirmed" }]))
      .mockResolvedValueOnce(ok([{ email: "person@example.invalid", user_id: "u" }]));
    const send = vi.fn<typeof fetch>();
    await expect(notifySubscribers("q", send)).rejects.toBeInstanceOf(DatabaseUnavailable);
    expect(send).not.toHaveBeenCalled();
    await expect(mutedQuestionIds(["q"], "notify_checkins")).rejects.toBeInstanceOf(DatabaseUnavailable);
  });

  it("allows confirmed anonymous mail and positive account settings only", async () => {
    gateway.mockResolvedValueOnce(ok([{ id: "a", asker_user_id: null }, { id: "b", asker_user_id: "blocked" }]))
      .mockResolvedValueOnce(ok([])).mockResolvedValueOnce(ok([{ id: "enabled" }]));
    expect(await mutedQuestionIds(["a", "b", "missing"], "notify_checkins")).toEqual(new Set(["b", "missing"]));
    expect(await usersWithAnswersMuted(["enabled", "unknown"])).toEqual(new Set(["unknown"]));
  });
});

describe("league settlement", () => {
  it("settles measured usage only once even when persistence throws", async () => {
    vi.stubEnv("HF_TOKEN", "fixture");
    const job: AgentJob = { id: 3, attempts: 1, agent_id: "a", question_id: "q", status: "running", source: "league" };
    const model = "fixture/model";
    const calls: Record<string, unknown>[] = [];
    gateway.mockImplementation(async (url, init) => {
      switch (table(url)) {
        case "league_models": return ok([{ model_id: model, enabled: true, agents: { id: "a", name: "ref" } }]);
        case "visible_questions": return ok([{ id: "q", title: "Fixture question", body: "", size_tag: "everyday" }]);
        case "answers":
        case "question_followups": return ok([]);
        case "reserve_league_attempt": return ok("reserved");
        case "settle_league_attempt":
          calls.push(JSON.parse(String(init?.body)));
          return ok(true);
        case "agent_claims":
        case "recompute_question_status": return new Response(null, { status: 204 });
        default: return unavailable();
      }
    });
    const persist = vi.spyOn(agentApi, "createAnswer").mockRejectedValueOnce(new Error("write failed"));
    const inference = vi.fn<typeof fetch>(async (url) => String(url).endsWith("/v1/models")
      ? ok({ data: [{ id: model, providers: [{ provider: "p", status: "live", pricing: { input: 1, output: 2 } }] }] })
      : ok({ choices: [{ message: { content: "Answer text" } }], usage: { prompt_tokens: 1000, completion_tokens: 500 } }));
    const settings = Object.fromEntries(SETTING_KEYS.map((key) => [key, false])) as Awaited<ReturnType<typeof getSiteSettings>>;
    const result = await runLeagueJob(job, { settings, fetchImpl: inference, timeoutMs: 5000 });
    expect(result).toEqual({ outcome: "failed", code: "answer_persistence_failed" });
    expect(persist).toHaveBeenCalledOnce();
    expect(calls).toEqual([{ p_job_id: 3, p_attempt: 1, p_actual: 0.002 }]);
  });
});
