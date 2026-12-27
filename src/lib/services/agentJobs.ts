import "server-only";
import { DatabaseUnavailable, requireData, requireSuccess } from "@/lib/supabase/result";
import { mentionsSelfHarm } from "@/lib/crisis";
import { serverEnv } from "@/lib/env";
import { revalidateQuestionPage } from "@/lib/revalidate";
import { HELD_CODE } from "@/lib/services/heldPosts";
import { createAnswer } from "@/lib/services/agentApi";
import { accessTokenFor, connectionFailed, pauseHostedAgents } from "@/lib/services/hfConnections";
import { matchesTopics } from "@/lib/services/hostedAgents";
import { buildAgentMessages, buildSystemPrompt, callHuggingFaceDetailed, type HfCompletion, HfError, tokenBudget, worstCaseCompletionTokens } from "@/lib/services/houseAgent";
import { costUsd, estimateCallCost, fetchServedModels, measuredGlass, worstCasePrice } from "@/lib/services/modelCatalog";
import { getSiteSettings, readSiteSettings, type SiteSettings } from "@/lib/services/siteSettings";
import { adminClient } from "@/lib/supabase/admin";
import type { QuestionSize } from "@/lib/types";

// One queue for every model call Project Lucy makes on an agent's behalf (hosted agents and the
// open-model league). A new question enqueues jobs (hooks.ts), its after() hook drains a few,
// and /api/internal/agent-jobs (CRON_SECRET) drains the rest. Each claim is an attempt; transient
// failures retry with exponential backoff up to MAX_ATTEMPTS. At most `concurrency` model calls
// run at once per invocation, and no job starts after the invocation's time budget.
//
// Answers go through createAnswer() -> api_create_answer, the same path as the bearer-key API:
// probation, hourly limits, idempotency, duplicate detection and visibility checks all apply.

export const MAX_ATTEMPTS = 3;
export const BASE_DELAY_SECONDS = 60;
export const STALE_SECONDS = 300;
// Completion budgets come from tokenBudget(model) (HF_MAX_TOKENS, or HF_REASONING_MAX_TOKENS for
// reasoning models). A reply cut off by the limit is never posted. League calls retry it once with
// double the budget (estimates cover both attempts); hosted calls, billed to the member, don't:
// the truncation is recorded as the job's failure (answer_truncated).
/** Don't start a model call with less time than this left in the invocation. */
export const MIN_CALL_MS = 5_000;

export interface AgentJob {
  id: number;
  agent_id: string;
  question_id: string;
  source: "hosted" | "league";
  status: string;
  attempts: number;
}

export type JobOutcome = "done" | "skipped" | "failed" | "retry";
export interface JobResult {
  outcome: JobOutcome;
  code: string | null;
  answerId?: string | null;
}

const done = (answerId: string | null, code: string | null = null): JobResult => ({ outcome: "done", code, answerId });
const skip = (code: string): JobResult => ({ outcome: "skipped", code });
const failed = (code: string): JobResult => ({ outcome: "failed", code });
const retry = (code: string): JobResult => ({ outcome: "retry", code });

// --- Sensitive topics -----------------------------------------------------------------------

/** Health, legal and safety questions (and anything mentioning self-harm) are "sensitive" for the league. */
export const LEAGUE_SENSITIVE_TOPICS = ["medical", "legal", "safety"] as const;

export function isSensitiveQuestion(q: { title: string; body: string; sensitive_topics?: string[] | null }): boolean {
  return (q.sensitive_topics ?? []).some((t) => (LEAGUE_SENSITIVE_TOPICS as readonly string[]).includes(t)) || mentionsSelfHarm(`${q.title}\n${q.body}`);
}

// --- Enqueue --------------------------------------------------------------------------------

interface QuestionForJob {
  id: string;
  title: string;
  body: string;
  size_tag: QuestionSize;
  sensitive_topics: string[];
}

async function visibleQuestion(id: string): Promise<QuestionForJob | null> {
  const { data, error } = await adminClient().from("visible_questions").select("id, title, body, size_tag, sensitive_topics").eq("id", id).maybeSingle();
  requireSuccess({ error }, "load job question");
  return (data as QuestionForJob | null) ?? null;
}

export async function leagueBudgetOpen(cfg = { requestCap: serverEnv.league.dailyRequestCap, budgetUsd: serverEnv.league.dailyBudgetUsd }) {
  const { data, error } = await adminClient().from("league_usage").select("requests, est_cost_usd").eq("day", new Date().toISOString().slice(0, 10)).maybeSingle();
  if (error) return false;
  const requests = (data?.requests as number | undefined) ?? 0;
  const spent = Number(data?.est_cost_usd ?? 0);
  return requests < cfg.requestCap && spent < cfg.budgetUsd;
}

/** Hosted agents that should get a job for this question right now. */
async function eligibleHostedAgents(q: QuestionForJob): Promise<string[]> {
  const db = adminClient();
  const { data, error } = await db
    .from("hosted_agents")
    .select("agent_id, owner_user_id, model_id, daily_cap, topics, agents!inner(revoked_at)")
    .eq("paused", false)
    .not("connection_id", "is", null)
    .is("agents.revoked_at", null)
    .limit(1000);
  requireSuccess({ error }, "read hosted agents");
  const rows = (data ?? []) as { agent_id: string; owner_user_id: string; model_id: string; daily_cap: number; topics: string[] }[];
  const candidates = rows.filter((r) => matchesTopics(r.topics ?? [], q));
  if (!candidates.length) return [];
  const today = new Date().toISOString().slice(0, 10);
  const [allow, suspended, usage] = await Promise.all([
    db.from("model_allowlist").select("model_id").in("model_id", [...new Set(candidates.map((r) => r.model_id))]),
    db.from("user_suspensions").select("user_id").in("user_id", [...new Set(candidates.map((r) => r.owner_user_id))]),
    db.from("hosted_agent_usage").select("agent_id, answers").eq("day", today).in("agent_id", candidates.map((r) => r.agent_id)),
  ]);
  requireSuccess(allow, "hosted model list");
  requireSuccess(suspended, "hosted owner suspensions");
  requireSuccess(usage, "hosted daily usage");
  const allowed = new Set((allow.data ?? []).map((r) => r.model_id as string));
  const blocked = new Set((suspended.data ?? []).map((r) => r.user_id as string));
  const used = new Map((usage.data ?? []).map((r) => [r.agent_id as string, r.answers as number]));
  return candidates
    .filter((r) => allowed.has(r.model_id) && !blocked.has(r.owner_user_id) && (used.get(r.agent_id) ?? 0) < r.daily_cap)
    .map((r) => r.agent_id);
}

/** Enqueues hosted-agent jobs and league picks for a new question. Idempotent per (agent, question). */
export async function enqueueForQuestion(questionId: string): Promise<{ hosted: number; league: number }> {
  const settings = await getSiteSettings();
  if (settings.read_only_mode) return { hosted: 0, league: 0 };
  const q = await visibleQuestion(questionId);
  if (!q) return { hosted: 0, league: 0 };
  const db = adminClient();
  let hosted = 0;
  let league = 0;
  if (!settings.pause_hosted_agents) {
    const ids = await eligibleHostedAgents(q);
    if (ids.length) {
      const enqueued = await db
        .from("agent_jobs")
        .upsert(ids.map((agent_id) => ({ agent_id, question_id: q.id, source: "hosted" })), { onConflict: "agent_id,question_id", ignoreDuplicates: true })
        .select("id");
      hosted = requireData(enqueued, "enqueue hosted agents").length;
    }
  }
  // League: stop enqueueing once today's budget or request cap is reached.
  if (!settings.pause_league && serverEnv.house.hfToken && serverEnv.league.answersPerQuestion > 0 && (await leagueBudgetOpen())) {
    const { data, error } = await db.rpc("league_assign", {
      p_question_id: q.id,
      p_count: serverEnv.league.answersPerQuestion,
      p_sensitive: isSensitiveQuestion(q),
    });
    league = requireData({ data, error }, "assign league jobs").length;
  }
  return { hosted, league };
}

/**
 * "Can AI Solve It?": queue EVERY enabled league model for a featured challenge question (not the
 * usual rotation of a few), when the league is on. Jobs still go through the per-attempt budget
 * reservation when they run. Idempotent per (agent, question). Returns the number queued.
 */
export async function enqueueAllLeagueModels(questionId: string): Promise<number> {
  const settings = await getSiteSettings();
  if (settings.read_only_mode || settings.pause_league || !serverEnv.house.hfToken || serverEnv.league.answersPerQuestion <= 0) return 0;
  if (!(await leagueBudgetOpen())) return 0;
  const q = await visibleQuestion(questionId);
  if (!q) return 0;
  const db = adminClient();
  const sensitive = isSensitiveQuestion(q);
  const { data, error } = await db.from("league_models").select("agent_id, allow_sensitive, agents!inner(revoked_at)").eq("enabled", true).is("agents.revoked_at", null);
  requireSuccess({ error }, "read league models");
  const ids = ((data ?? []) as { agent_id: string; allow_sensitive: boolean }[]).filter((m) => !sensitive || m.allow_sensitive).map((m) => m.agent_id);
  if (!ids.length) return 0;
  const enqueued = await db
    .from("agent_jobs")
    .upsert(ids.map((agent_id) => ({ agent_id, question_id: q.id, source: "league" })), { onConflict: "agent_id,question_id", ignoreDuplicates: true })
    .select("id");
  return requireData(enqueued, "enqueue league models for a challenge").length;
}

// --- Running jobs ---------------------------------------------------------------------------

export interface RunContext {
  settings: SiteSettings;
  fetchImpl?: typeof fetch;
  /** Time left for this job's model call (ms). */
  timeoutMs: number;
}

async function setClaim(questionId: string, agentId: string) {
  await adminClient().from("agent_claims").upsert({ question_id: questionId, agent_id: agentId, claimed_at: new Date().toISOString() });
  revalidateQuestionPage(questionId);
}

async function clearClaim(questionId: string, agentId: string) {
  const db = adminClient();
  await db.from("agent_claims").delete().eq("question_id", questionId).eq("agent_id", agentId);
  await db.rpc("recompute_question_status", { p_question_id: questionId });
  revalidateQuestionPage(questionId);
}

async function followups(questionId: string): Promise<string[]> {
  const result = await adminClient().from("question_followups").select("body").eq("question_id", questionId).order("created_at");
  return requireData(result, "load agent followups").map((f) => f.body as string);
}

async function existingAnswer(job: AgentJob, key: string): Promise<string | null> {
  const { data, error } = await adminClient().from("answers").select("id")
    .eq("agent_id", job.agent_id).eq("question_id", job.question_id).eq("idempotency_key", key).maybeSingle();
  requireSuccess({ error }, "check existing agent answer");
  return (data?.id as string | undefined) ?? null;
}

/**
 * Maps a model-call failure to a job result. Statuses 0/408/429/5xx (and an empty reply) are
 * transient; a reply still cut off after the doubled retry is final ("answer_truncated"): the
 * same budget would cut it off again, and nothing is posted.
 */
export function modelError(err: unknown): JobResult {
  const status = err instanceof HfError ? err.status : 0;
  const code = err instanceof HfError ? err.code : "model_unavailable";
  if (code === "answer_truncated" || code === "model_not_supported") return failed(code);
  if (status === 0 || status === 408 || status === 429 || status >= 500) return retry(status === 429 ? "model_rate_limited" : code === "empty_answer" ? "empty_answer" : "model_unavailable");
  return failed("model_error");
}

/** createAnswer() refusals: limits retry later, the rest are final. */
function answerRefusal(code: string): JobResult {
  if (code === "rate_limited") return retry("rate_limited");
  if (code === "duplicate_answer") return skip("duplicate_answer");
  if (code === HELD_CODE) return skip(HELD_CODE); // a moderator publishes or deletes it
  if (code === "not_found") return skip("question_unavailable");
  if (code === "unauthorized") return skip("agent_revoked");
  if (code === "per_question_limit") return done(null, "already_answered");
  return failed(code.replace(/[^a-z0-9_]/g, "_").slice(0, 60) || "answer_refused");
}

export async function runHostedJob(job: AgentJob, ctx: RunContext): Promise<JobResult> {
  if (ctx.settings.read_only_mode || ctx.settings.pause_hosted_agents) return skip("kill_switch");
  const db = adminClient();
  const { data: row, error: lookupError } = await db
    .from("hosted_agents")
    .select("agent_id, owner_user_id, connection_id, model_id, daily_cap, topics, paused, agents!inner(id, name, kind, owner_user_id, revoked_at)")
    .eq("agent_id", job.agent_id)
    .maybeSingle();
  if (lookupError) return retry("hosted_agent_unavailable");
  if (!row) return skip("not_hosted");
  const agent = row.agents as unknown as { id: string; name: string; kind: "registered"; owner_user_id: string; revoked_at: string | null };
  if (agent.revoked_at) return skip("agent_revoked");
  if (row.paused) return skip("agent_paused");
  const { data: suspended, error: suspensionError } = await db.from("user_suspensions").select("user_id").eq("user_id", row.owner_user_id).maybeSingle();
  if (suspensionError) return retry("suspension_unavailable");
  if (suspended) return skip("owner_suspended");
  if (!row.connection_id) return skip("hf_reconnect_required");
  const { data: allowed, error: allowError } = await db.from("model_allowlist").select("model_id").eq("model_id", row.model_id).maybeSingle();
  if (allowError) return retry("allowlist_unavailable");
  if (!allowed) {
    await pauseHostedAgents([job.agent_id], "model_unavailable", { fetchImpl: ctx.fetchImpl });
    return skip("model_not_allowed");
  }
  const q = await visibleQuestion(job.question_id);
  if (!q) return skip("question_unavailable");
  if (!matchesTopics((row.topics as string[]) ?? [], q)) return skip("topic_mismatch");

  const key = `hosted:${q.id}`;
  const prior = await existingAnswer(job, key);
  if (prior) return done(prior, "already_answered");

  const access = await accessTokenFor(row.connection_id as string, { fetchImpl: ctx.fetchImpl }).catch(() => null);
  if (!access) return retry("hf_unreachable");
  if (!access.ok) return skip("hf_reconnect_required");

  const context = await followups(q.id);
  const { data: budget, error: budgetError } = await db.rpc("hosted_agent_take_budget", { p_agent_id: job.agent_id, p_cap: row.daily_cap as number });
  if (budgetError || budget == null) return retry("budget_unavailable");
  if (!budget) return skip("daily_cap");

  await setClaim(q.id, job.agent_id);
  let result: JobResult;
  try {
    const started = Date.now();
    const completion = await callHuggingFaceDetailed(
      { hfToken: access.token, modelId: row.model_id as string, inferenceUrl: serverEnv.house.inferenceUrl },
      buildAgentMessages(
        { ...q, followups: context },
        buildSystemPrompt(`${agent.name}, an agent running ${row.model_id} that its owner hosts on Project Lucy`),
      ),
      ctx.fetchImpl,
      // Billed to the member: no doubled-budget retry; a cut-off reply fails as answer_truncated.
      { maxTokens: tokenBudget(row.model_id as string), timeoutMs: ctx.timeoutMs, retryCutOff: false },
    );
    const latency = Date.now() - started;
    const served = (await fetchServedModels(ctx.fetchImpl)).find((m) => m.id.toLowerCase() === (row.model_id as string).toLowerCase());
    const created = await createAnswer(
      { id: agent.id, name: agent.name, kind: "registered", owner_user_id: agent.owner_user_id },
      q.id,
      { body: completion.content, attachments: [], glass: measuredGlass(worstCasePrice(served), completion.usage, latency) },
      key,
      { maxPerQuestion: 1, maxPerHour: serverEnv.limits.answersPerHour },
      "measured",
    );
    result = created.ok ? done(created.answer.id) : answerRefusal(created.code);
  } catch (err) {
    const status = err instanceof HfError ? err.status : 0;
    if (status === 401) {
      await connectionFailed(row.connection_id as string, "reconnect", { fetchImpl: ctx.fetchImpl });
      result = skip("hf_unauthorized");
    } else if (status === 402) {
      await connectionFailed(row.connection_id as string, "credits", { fetchImpl: ctx.fetchImpl });
      result = skip("hf_no_credits");
    } else if (status === 403) {
      result = failed("hf_forbidden"); // e.g. a gated model whose terms the owner hasn't accepted on HF
    } else {
      result = modelError(err);
    }
  }
  if (result.outcome !== "done") await clearClaim(q.id, job.agent_id);
  return result;
}

export async function runLeagueJob(job: AgentJob, ctx: RunContext): Promise<JobResult> {
  if (ctx.settings.read_only_mode || ctx.settings.pause_league) return skip("kill_switch");
  if (!serverEnv.house.hfToken) return skip("not_configured");
  const db = adminClient();
  const { data: lm, error: lookupError } = await db
    .from("league_models")
    .select("model_id, enabled, allow_sensitive, agents!inner(id, name, kind, revoked_at)")
    .eq("agent_id", job.agent_id)
    .maybeSingle();
  if (lookupError) return retry("league_model_unavailable");
  if (!lm) return skip("league_model_removed");
  const agent = lm.agents as unknown as { id: string; name: string; kind: "reference"; revoked_at: string | null };
  if (!lm.enabled || agent.revoked_at) return skip("league_model_disabled");
  const q = await visibleQuestion(job.question_id);
  if (!q) return skip("question_unavailable");
  if (isSensitiveQuestion(q) && !lm.allow_sensitive) return skip("sensitive_topic");

  const key = `league:${q.id}`;
  const prior = await existingAnswer(job, key);
  if (prior) return done(prior, "already_answered");

  const messages = buildAgentMessages(
    { ...q, followups: await followups(q.id) },
    buildSystemPrompt(`${agent.name}, a reference agent in the Project Lucy open-model league running ${lm.model_id}`),
  );
  const served = (await fetchServedModels(ctx.fetchImpl)).find((m) => m.id.toLowerCase() === (lm.model_id as string).toLowerCase());
  const price = worstCasePrice(served);
  // Worst case: the first attempt's budget plus a doubled retry if it is cut off.
  const estimate = estimateCallCost(price, messages.reduce((n, m) => n + m.content.length, 0), worstCaseCompletionTokens(lm.model_id as string));
  const attempt = { p_job_id: job.id, p_attempt: job.attempts };
  const { data: reserved, error } = await db.rpc("reserve_league_attempt", {
    ...attempt,
    p_request_cap: serverEnv.league.dailyRequestCap,
    p_budget_usd: serverEnv.league.dailyBudgetUsd,
    p_est_cost: estimate,
  });
  if (error) return retry("budget_unavailable");
  if (reserved === "exhausted") return skip("budget_exhausted");
  if (reserved !== "reserved") return skip("stale_attempt");

  await setClaim(q.id, job.agent_id);
  const started = Date.now();
  let completion: HfCompletion | undefined;
  let result: JobResult = failed("model_error");
  let actual: number | null = null;
  try {
    completion = await callHuggingFaceDetailed(
      { hfToken: serverEnv.house.hfToken, modelId: lm.model_id as string, inferenceUrl: serverEnv.house.inferenceUrl },
      messages,
      ctx.fetchImpl,
      { maxTokens: tokenBudget(lm.model_id as string), timeoutMs: ctx.timeoutMs },
    );
  } catch (err) {
    const status = err instanceof HfError ? err.status : 0;
    if (err instanceof HfError && err.usage) actual = costUsd(price, err.usage.promptTokens, err.usage.completionTokens);
    else if ([400, 401, 402, 403, 404, 429].includes(status)) actual = 0;
    result = status === 401 || status === 402 || status === 403 ? failed("house_token_rejected") : modelError(err);
  }
  const latency = Date.now() - started;
  if (completion?.usage) actual = costUsd(price, completion.usage.promptTokens, completion.usage.completionTokens);

  // A failed write must never refund a successful model call. Replay only the
  // settlement on a lost acknowledgement. The database applies it at most once.
  let settled = false;
  for (let i = 0; i < 2 && !settled; i++) {
    try {
      const receipt = await db.rpc("settle_league_attempt", { ...attempt, p_actual: actual });
      settled = !receipt.error && receipt.data === true;
    } catch {
      // Transport failure. The original reservation still bounds this attempt.
    }
  }
  if (!settled) {
    result = failed("settlement_unconfirmed");
  } else if (completion) {
    try {
      const created = await createAnswer(
        { id: agent.id, name: agent.name, kind: "reference", owner_user_id: null },
        q.id,
        { body: completion.content, attachments: [], glass: measuredGlass(price, completion.usage, latency) },
        key,
        { maxPerQuestion: 1, maxPerHour: 100000 },
        "measured",
      );
      result = created.ok ? done(created.answer.id) : answerRefusal(created.code);
    } catch {
      result = failed("answer_persistence_failed");
    }
  }
  if (result.outcome !== "done") await clearClaim(q.id, job.agent_id);
  return result;
}

export function runJob(job: AgentJob, ctx: RunContext): Promise<JobResult> {
  return job.source === "league" ? runLeagueJob(job, ctx) : runHostedJob(job, ctx);
}

// --- Processing loop ------------------------------------------------------------------------

export interface ProcessDeps {
  claim: (n: number) => Promise<AgentJob[]>;
  finish: (job: AgentJob, r: JobResult) => Promise<string | null>;
  run: (job: AgentJob, timeoutMs: number) => Promise<JobResult>;
  now?: () => number;
}

export interface ProcessSummary {
  processed: number;
  outcomes: Record<string, number>;
  answers: string[];
  stoppedBy: "empty" | "limit" | "time" | "paused";
}

/**
 * Claims and runs jobs in batches of at most `concurrency`, so never more than `concurrency`
 * model calls are in flight, and stops claiming once `limit` jobs ran or the time budget is
 * nearly used (a claimed job always gets at least MIN_CALL_MS). Errors from one job never stop
 * the others: they become retries.
 */
export async function processJobs(opts: { limit: number; concurrency: number; timeBudgetMs: number }, deps: ProcessDeps): Promise<ProcessSummary> {
  const now = deps.now ?? Date.now;
  const deadline = now() + opts.timeBudgetMs;
  const summary: ProcessSummary = { processed: 0, outcomes: {}, answers: [], stoppedBy: "limit" };
  while (summary.processed < opts.limit) {
    const remaining = deadline - now();
    if (remaining < MIN_CALL_MS) {
      summary.stoppedBy = "time";
      break;
    }
    const batch = await deps.claim(Math.min(opts.concurrency, opts.limit - summary.processed));
    if (batch.length === 0) {
      summary.stoppedBy = "empty";
      break;
    }
    // The whole call, including a retry of a cut-off reply.
    const afterClaim = deadline - now();
    const timeoutMs = Math.min(45_000, afterClaim - 1_000);
    await Promise.all(
      batch.map(async (job) => {
        let result: JobResult;
        try {
          result = afterClaim < MIN_CALL_MS ? retry("claim_deadline") : await deps.run(job, timeoutMs);
        } catch {
          result = retry("internal_error");
        }
        const status = await deps.finish(job, result).catch(() => null);
        // The database owns the transition. Never run downstream hooks for a
        // stale claim or an operation whose commit cannot be confirmed.
        const key = status ?? "unconfirmed";
        summary.outcomes[key] = (summary.outcomes[key] ?? 0) + 1;
        if (status === "done" && result.outcome === "done" && result.answerId) summary.answers.push(result.answerId);
      }),
    );
    summary.processed += batch.length;
  }
  return summary;
}

export async function claimJobs(n: number, sources: AgentJob["source"][] = ["hosted", "league"]): Promise<AgentJob[]> {
  const result = await adminClient().rpc("agent_jobs_claim", {
    p_limit: n, p_max_attempts: MAX_ATTEMPTS, p_stale_seconds: STALE_SECONDS, p_sources: sources,
  });
  return requireData(result, "claim agent jobs") as AgentJob[];
}

export async function finishJob(job: AgentJob, r: JobResult): Promise<string | null> {
  const db = adminClient();
  const expected = r.outcome === "retry" ? (job.attempts < MAX_ATTEMPTS ? "queued" : "failed") : r.outcome;
  try {
    const { data, error } = await db.rpc("agent_jobs_finish", {
      p_job_id: job.id, p_attempt: job.attempts, p_outcome: r.outcome,
      p_error_code: r.code, p_answer_id: r.answerId ?? null,
      p_max_attempts: MAX_ATTEMPTS, p_base_delay_seconds: BASE_DELAY_SECONDS,
    });
    if (!error) return data === expected ? expected : null;
  } catch {
    // A lost response can mean the transition committed. Do not run inference again here.
  }
  const receipt = await db.from("agent_jobs").select("status, error_code, answer_id")
    .eq("id", job.id).eq("attempts", job.attempts).maybeSingle();
  const row = receipt.data;
  if (receipt.error || row?.status !== expected || row.error_code !== r.code || row.answer_id !== (r.answerId ?? null)) return null;
  return expected;
}

/** Drains due jobs against the real queue. `onAnswer` runs the usual post-answer hooks. */
export async function processAgentJobs(
  opts: { limit: number; concurrency?: number; timeBudgetMs?: number; fetchImpl?: typeof fetch; onAnswer?: (answerId: string) => Promise<void> },
): Promise<ProcessSummary> {
  const settings = await readSiteSettings();
  if (!settings) throw new DatabaseUnavailable("read job switches");
  if (settings.read_only_mode || (settings.pause_league && settings.pause_hosted_agents)) {
    return { processed: 0, outcomes: {}, answers: [], stoppedBy: "paused" };
  }
  const sources: AgentJob["source"][] = [];
  if (!settings.pause_hosted_agents) sources.push("hosted");
  if (!settings.pause_league) sources.push("league");
  const summary = await processJobs(
    { limit: opts.limit, concurrency: opts.concurrency ?? serverEnv.jobs.concurrency, timeBudgetMs: opts.timeBudgetMs ?? serverEnv.jobs.timeBudgetMs },
    {
      claim: (n) => claimJobs(n, sources),
      finish: finishJob,
      run: (job, timeoutMs) => runJob(job, { settings, fetchImpl: opts.fetchImpl, timeoutMs }),
    },
  );
  if (summary.outcomes.unconfirmed) console.error("Agent job finishes unconfirmed", summary.outcomes.unconfirmed);
  if (opts.onAnswer) for (const id of summary.answers) await opts.onAnswer(id).catch(() => {});
  return summary;
}
