import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQuestion } from "@/lib/services/questions";
import { generateOAuthSecret, identityHash } from "@/lib/crypto";
import * as admin from "@/lib/supabase/admin";
import { DatabaseUnavailable } from "@/lib/supabase/result";
import { clearSiteFlagsCache, fetchSiteFlags } from "@/lib/siteFlags";
import { clearSettingsCache, getSiteSettings, SETTING_KEYS } from "@/lib/services/siteSettings";
import { adminRevokeAgent, dismissReports, isSuspended, unhideContent } from "@/lib/services/moderation";
import { exportAccountData, mutedQuestionIds, usersWithAnswersMuted } from "@/lib/services/account";
import { notifySubscribers } from "@/lib/services/notify";
import { redactAndRestore, runRedactionBackfill } from "@/lib/services/privacy";
import { blindAnswerRefusal, openBlindQuestionIds } from "@/lib/services/blind";
import { POST as revoke } from "@/app/oauth/revoke/route";
import { finishJob, runLeagueJob, type AgentJob } from "@/lib/services/agentJobs";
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
    // Then only a look for a held version of the same post; that failing doesn't fail the ask.
    expect(gateway.mock.calls.map(([url]) => table(url))).toEqual(["create_question_atomic", "held_posts"]);
    const [, init] = gateway.mock.calls[0]!;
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

  it("checks the persisted outcome and answer on a lost finish response", async () => {
    const job: AgentJob = { id: 42, attempts: 2, source: "hosted", agent_id: "a", question_id: "q", status: "running" };
    const result = { outcome: "done" as const, code: null, answerId: "answer" };
    const receipt = { status: "done", error_code: null, answer_id: "answer" };
    gateway.mockResolvedValueOnce(unavailable()).mockResolvedValueOnce(ok([receipt]));
    expect(await finishJob(job, result)).toBe("done");
    expect(JSON.parse(String(gateway.mock.calls[0]![1]?.body))).toMatchObject({ p_job_id: 42, p_attempt: 2 });
    const params = new URL(String(gateway.mock.calls[1]![0])).searchParams;
    expect(params.get("attempts")).toBe("eq.2");
    expect(params.get("id")).toBe("eq.42");
    for (const data of [[], [{ ...receipt, answer_id: "other" }], [{ ...receipt, status: "running" }]]) {
      gateway.mockResolvedValueOnce(unavailable()).mockResolvedValueOnce(ok(data));
      expect(await finishJob(job, result)).toBeNull();
    }
  });

  it("refuses partial or failed exports, including missing child collections", async () => {
    const user = { id: "member", email: "person@example.invalid" };
    const data = { account: { handle: "member", joined_at: "today" }, settings: { topics: [] },
      votes: [], questions: [], outcome_reports: [], email_subscriptions: [], red_team: { access_request: null, issues: [], sightings: [], comments: [], confirmations: [], reports: [] } };
    await expect(exportAccountData(user)).rejects.toBeInstanceOf(DatabaseUnavailable);
    for (const broken of [{ ...data, votes: null }, { ...data, red_team: undefined }, { ...data, red_team: { ...data.red_team, comments: null } }, { ...data, questions: [{ env_tags: [] }] }, { ...data, outcome_reports: [{}] }]) {
      gateway.mockResolvedValueOnce(ok(broken));
      await expect(exportAccountData(user)).rejects.toBeInstanceOf(DatabaseUnavailable);
    }
    // The posts held for review can't be read: no partial export.
    gateway.mockResolvedValueOnce(ok(data));
    await expect(exportAccountData(user)).rejects.toBeInstanceOf(DatabaseUnavailable);
    gateway.mockResolvedValueOnce(ok(data)).mockResolvedValueOnce(ok([]));
    expect(await exportAccountData(user)).toMatchObject({ ok: true, data: { held_posts: [], account: { email: user.email }, version: 1 } });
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

describe("scheduled sweep health", () => {
  const previous = "2026-01-01T00:00:00.000Z";
  async function sweep(failure?: "read" | "write" | "retention" | "blind" | "settings") {
    vi.stubEnv("CRON_SECRET", "scheduled-test");
    const blind = await import("@/lib/services/blind");
    if (failure === "blind") vi.spyOn(blind, "revealDueBlindComparisons").mockRejectedValueOnce(new Error("private detail"));
    const { POST } = await import("@/app/api/internal/sweep/route");
    const writes: string[] = [];
    gateway.mockImplementation(async (url, init) => {
      switch (table(url)) {
        case "site_settings": return failure === "settings" ? unavailable() : ok(SETTING_KEYS.map((key) => ({ key, value: true })));
        case "prune_expired_data": return failure === "retention" ? unavailable() : ok({ rate_events: 4 });
        case "prune_released_handles": return ok(0);
        case "prune_held_posts": return ok(0);
        case "reveal_due_blind_comparisons": return ok([]);
        case "system_status":
          if (init?.method === "GET") {
            return failure === "read" ? unavailable() : ok([{ value: { tasks: { retention: { last_success_at: previous } } } }]);
          }
          writes.push(String(init?.body));
          return failure === "write" ? unavailable() : new Response(null, { status: 204 });
        default: return unavailable();
      }
    });
    const res = await POST(new Request("https://lucy.invalid/api/internal/sweep", {
      method: "POST", headers: { Authorization: "Bearer scheduled-test" },
    }));
    const body = await res.json();
    expect(JSON.stringify({ body, writes })).not.toContain("private");
    return { status: res.status, body, saved: writes.length ? JSON.parse(writes[0]!).value : null };
  }

  it("records each task separately and treats maintenance skips as intentional", async () => {
    const { status, body, saved } = await sweep();
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, recorded: true, failed_tasks: [], rate_events_removed: 4 });
    expect(saved.tasks.house.status).toBe("skipped");
    expect(saved.tasks.retention).toMatchObject({ status: "ok", last_success_at: saved.ran_at, duration_ms: expect.any(Number) });
  });

  it.each(["retention", "blind"] as const)("flags partial failure of %s without discarding healthy tasks", async (failure) => {
    const { status, body, saved } = await sweep(failure);
    const key = failure === "retention" ? "retention" : "blind_reveals";
    expect(status).toBe(503);
    expect(body).toMatchObject({ ok: false, recorded: true, failed_tasks: [key], released_handles: { removed: 0 } });
    expect(saved.tasks[key].status).toBe("failed");
    if (failure === "retention") expect(saved.tasks.retention.last_success_at).toBe(previous);
  });

  it("distinguishes unavailable switches from maintenance without starting model work", async () => {
    const { status, body, saved } = await sweep("settings");
    expect(status).toBe(503);
    expect(body.failed_tasks).toEqual(["site_settings"]);
    expect(saved.mode).toBe("settings_unavailable");
    expect(saved.tasks.house.status).toBe("skipped");
  });

  it.each(["read", "write"] as const)("signals an unavailable status store on %s failure", async (failure) => {
    const { status, body, saved } = await sweep(failure);
    expect(status).toBe(503);
    expect(body).toMatchObject({ ok: false, recorded: false });
    if (failure === "read") expect(saved).toBeNull();
  });
});

describe("retryable HTTP errors", () => {
  it("never offers an incomplete account export as a download", async () => {
    const session = await import("@/lib/supabase/server");
    const { GET } = await import("@/app/api/me/export/route");
    const current = vi.spyOn(session, "currentUser").mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect(gateway).not.toHaveBeenCalled();
    current.mockResolvedValue({ id: "member", email: "person@example.invalid", app_metadata: {}, user_metadata: {}, aud: "authenticated", created_at: "today" });
    const res = await GET();
    expect(res.status).toBe(503);
    expect(res.headers.get("content-disposition")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("retry-after")).toBe("30");
    expect(await res.text()).not.toContain("private database detail");
    gateway.mockResolvedValueOnce(ok({ retry_after: 120 }));
    const limited = await GET();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("120");
  });

  it("reports failed queue claims and unconfirmed completions as unavailable", async () => {
    const worker = await import("@/lib/services/agentJobs");
    const { POST } = await import("@/app/api/internal/agent-jobs/route");
    vi.stubEnv("CRON_SECRET", "scheduled-test");
    vi.stubEnv("HOSTED_TOKEN_ENC_KEY", "");
    const run = vi.spyOn(worker, "processAgentJobs").mockRejectedValueOnce(new Error("private database detail"))
      .mockResolvedValueOnce({ stoppedBy: "empty", processed: 1, outcomes: { unconfirmed: 1 }, answers: [] });
    const request = () => new Request("https://lucy.invalid/api/internal/agent-jobs", {
      method: "POST", headers: { Authorization: "Bearer scheduled-test" },
    });
    const failed = await POST(request());
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("private database detail");
    const unconfirmed = await POST(request());
    expect(unconfirmed.status).toBe(503);
    expect(await unconfirmed.json()).toMatchObject({ jobs: { outcomes: { unconfirmed: 1 }, answers: [] } });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe("scheduled worker health", () => {
  it("distinguishes overdue, missing, malformed and unreadable heartbeats", async () => {
    const { readWorkerStatus } = await import("@/lib/services/workerStatus");
    const now = Date.parse("2026-12-14T01:00:00Z");
    const row = (key: string, minutes: number) => ({
      key, value: { ran_at: new Date(now - minutes * 60_000).toISOString(), failed_tasks: ["example"] },
    });
    gateway.mockResolvedValueOnce(ok([row("agent_jobs", 6), row("sweep", 14)]))
      .mockResolvedValueOnce(ok([row("sweep", 15)]))
      .mockResolvedValueOnce(ok([{ key: "sweep", value: { ran_at: "bad date" } }, row("agent_jobs", 5)]));
    expect(await readWorkerStatus(now)).toMatchObject({
      queue: { state: "late", failedTasks: ["example"] }, sweep: { state: "recent" },
    });
    expect(await readWorkerStatus(now)).toMatchObject({ queue: { state: "missing" }, sweep: { state: "late" } });
    expect(await readWorkerStatus(now)).toMatchObject({ queue: { state: "recent" }, sweep: { state: "unavailable" } });
    expect(await readWorkerStatus(now)).toMatchObject({ queue: { state: "unavailable" }, sweep: { state: "unavailable" } });
  });

  it("requires a confirmed status write even on an empty queue", async () => {
    const worker = await import("@/lib/services/agentJobs");
    const { POST } = await import("@/app/api/internal/agent-jobs/route");
    vi.stubEnv("CRON_SECRET", "scheduled-test");
    vi.stubEnv("HOSTED_TOKEN_ENC_KEY", "");
    vi.spyOn(worker, "processAgentJobs").mockResolvedValue({ stoppedBy: "empty", processed: 0, outcomes: {}, answers: [] });
    const request = () => new Request("https://lucy.invalid/api/internal/agent-jobs", {
      method: "POST", headers: { Authorization: "Bearer scheduled-test" },
    });
    const failed = await POST(request());
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ recorded: false });
    gateway.mockResolvedValueOnce(new Response(null, { status: 201 }));
    const healthy = await POST(request());
    expect(healthy.status).toBe(200);
    expect(await healthy.json()).toMatchObject({ recorded: true });
    expect(JSON.parse(String(gateway.mock.calls[1]![1]?.body))).toMatchObject({
      key: "agent_jobs", value: { failed_tasks: [], ran_at: expect.any(String) },
    });
  });

  it("counts only persisted rotation writes and keeps storage failures separate from token failures", async () => {
    const { reencryptStaleConnections } = await import("@/lib/services/hfConnections");
    const { encryptToken } = await import("@/lib/tokenCrypto");
    const first = { version: 1, key: Buffer.alloc(32, 1) };
    const ring = { current: { version: 2, key: Buffer.alloc(32, 2) }, old: new Map([[1, first.key]]) };
    const row = {
      id: "connection", owner_user_id: "owner", key_version: 1, updated_at: "2026-12-14T00:00:00Z",
      access_token_enc: encryptToken("fixture", "hf:owner:access", { current: first, old: new Map() }).value,
      refresh_token_enc: null,
    };
    await expect(reencryptStaleConnections(1, ring)).rejects.toThrow(DatabaseUnavailable);
    gateway.mockResolvedValueOnce(ok([row])).mockResolvedValueOnce(unavailable());
    await expect(reencryptStaleConnections(1, ring)).rejects.toThrow(DatabaseUnavailable);
    expect(gateway).toHaveBeenCalledTimes(3);
    const params = new URL(String(gateway.mock.calls[2]![0])).searchParams;
    expect(params.get("updated_at")).toBe("eq." + row.updated_at);
    expect(params.get("key_version")).toBe("eq.1");
    gateway.mockResolvedValueOnce(ok([row])).mockResolvedValueOnce(ok([]))
      .mockResolvedValueOnce(ok([row])).mockResolvedValueOnce(ok([{ id: row.id }]));
    expect(await reencryptStaleConnections(1, ring)).toBe(0);
    expect(await reencryptStaleConnections(1, ring)).toBe(1);
  });
});
