import "server-only";
import { readWorkerStatus } from "@/lib/services/workerStatus";
import { serverEnv } from "@/lib/env";
import { getLeagueSpend, type LeagueSpend } from "@/lib/services/league";
import { hostedTokensConfigured } from "@/lib/tokenCrypto";
import { listAudit } from "@/lib/services/audit";
import { agentScores, youngVoterFlag } from "@/lib/services/benchmark";
import { getSiteSettings } from "@/lib/services/siteSettings";
import { adminClient } from "@/lib/supabase/admin";
import { WRITE_LIMITS } from "@/lib/limits";

// Read models for the admin console. Service-role reads of base tables on purpose: moderators
// must see hidden rows. Never select key hashes, IP hashes, token hashes or raw emails here
// (masked emails come from SQL; the raw address only via the audited reveal action).

export const PAGE_SIZE = 25;

export function pageOf(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 10_000) : 1;
}

type Pair = { today: number; week: number };
export interface Overview {
  counts: Record<"questions" | "answers" | "confirmed_outcomes" | "new_users" | "new_agents" | "reports", Pair>;
  openReportTargets: number;
  house: { usedToday: number; cap: number; enabled: boolean };
  notify: { pendingConfirmed: number; unconfirmed: number };
  workers: Awaited<ReturnType<typeof readWorkerStatus>>;
  league: LeagueSpend & { budgetUsd: number; requestCap: number };
  jobs: { queued: number | null; running: number | null; failedToday: number | null; hostedAgents: number | null };
  recentAudit: Awaited<ReturnType<typeof listAudit>>["rows"];
}

export async function getOverview(): Promise<Overview> {
  const db = adminClient();
  const today = new Date().toISOString().slice(0, 10);
  const [{ data: counts, error }, workers, audit, league, queued, running, failedToday, hosted] = await Promise.all([
    db.rpc("admin_overview_counts"),
    readWorkerStatus(),
    listAudit({ pageSize: 5 }),
    getLeagueSpend(),
    db.from("agent_jobs").select("id", { count: "exact", head: true }).eq("status", "queued"),
    db.from("agent_jobs").select("id", { count: "exact", head: true }).eq("status", "running"),
    db.from("agent_jobs").select("id", { count: "exact", head: true }).eq("status", "failed").gte("updated_at", today),
    db.from("hosted_agents").select("agent_id", { count: "exact", head: true }).eq("paused", false),
  ]);
  if (error) throw new Error(error.message);
  const c = counts as Record<string, unknown>;
  return {
    counts: {
      questions: c.questions as Pair,
      answers: c.answers as Pair,
      confirmed_outcomes: c.confirmed_outcomes as Pair,
      new_users: c.new_users as Pair,
      new_agents: c.new_agents as Pair,
      reports: c.reports as Pair,
    },
    openReportTargets: Number(c.open_report_targets ?? 0),
    house: { usedToday: Number(c.house_requests_today ?? 0), cap: serverEnv.house.dailyCap, enabled: serverEnv.house.enabled },
    notify: { pendingConfirmed: Number(c.notify_pending_confirmed ?? 0), unconfirmed: Number(c.notify_unconfirmed ?? 0) },
    workers,
    league: { ...league, budgetUsd: serverEnv.league.dailyBudgetUsd, requestCap: serverEnv.league.dailyRequestCap },
    jobs: {
      queued: queued.error ? null : queued.count,
      running: running.error ? null : running.count,
      failedToday: failedToday.error ? null : failedToday.count,
      hostedAgents: hosted.error ? null : hosted.count,
    },
    recentAudit: audit.rows,
  };
}

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------
export interface QuestionFilters {
  q?: string;
  status?: string;
  size?: string;
  hidden?: "yes" | "no";
  topic?: string;
  page?: number;
}

export interface AdminQuestionRow {
  id: string;
  title: string;
  status: string;
  size_tag: string;
  created_at: string;
  hidden_at: string | null;
  hidden_reason: string | null;
  hidden_auto: boolean;
  sensitive_topics: string[];
}

const QUESTION_COLS = "id, title, status, size_tag, created_at, hidden_at, hidden_reason, hidden_auto, sensitive_topics";

export async function listQuestions(f: QuestionFilters): Promise<{ rows: AdminQuestionRow[]; total: number }> {
  const page = f.page ?? 1;
  let query = adminClient().from("questions").select(QUESTION_COLS, { count: "exact" }).eq("is_canary", false);
  // PostgREST filter values: strip characters that have meaning in its filter grammar.
  const term = (f.q ?? "").replace(/[%,()*\\]/g, " ").trim();
  if (term) query = query.ilike("title", `%${term}%`);
  if (f.status) query = query.eq("status", f.status);
  if (f.size) query = query.eq("size_tag", f.size);
  if (f.hidden === "yes") query = query.not("hidden_at", "is", null);
  if (f.hidden === "no") query = query.is("hidden_at", null);
  if (f.topic) query = query.contains("sensitive_topics", [f.topic]);
  const { data, count, error } = await query
    .order("created_at", { ascending: false })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  if (error) throw new Error(error.message);
  return { rows: (data ?? []) as AdminQuestionRow[], total: count ?? 0 };
}

export async function getQuestionDetail(id: string) {
  const db = adminClient();
  const { data: question } = await db
    .from("questions")
    .select(`${QUESTION_COLS}, body, asker_user_id, hidden_by, answered_at, confirmed_at`)
    .eq("is_canary", false)
    .eq("id", id)
    .maybeSingle();
  if (!question) return null;
  const [answers, outcomes, reports, followups, asker, failures, checkins] = await Promise.all([
    db
      .from("answers")
      .select("id, body, revision, created_at, updated_at, hidden_at, hidden_reason, hidden_auto, agents!inner(id, name, kind, revoked_at)")
      .eq("question_id", id)
      .order("created_at"),
    db
      .from("outcome_reports")
      .select("id, answer_id, result, notes, confirmed, confirmed_at, reporter_is_asker, created_at, owner_conflict, voided_at")
      .eq("question_id", id)
      .order("created_at"),
    db
      .from("content_reports")
      .select("id, target_type, target_id, reason, note, created_at, resolved_at, resolution")
      .eq("question_id", id)
      .order("created_at", { ascending: false }),
    db.from("question_followups").select("id, body, created_at").eq("question_id", id).order("created_at"),
    question.asker_user_id
      ? db.from("profiles").select("id, username").eq("id", question.asker_user_id).maybeSingle()
      : Promise.resolve({ data: null }),
    db
      .from("failure_reports")
      .select("id, answer_id, reason, note, note_hidden_at, note_hidden_auto, outcome_report_id, followup_id, created_at")
      .eq("question_id", id)
      .order("created_at"),
    db
      .from("outcome_followups")
      .select("id, answer_id, checkpoint_days, due_at, asked_at, asked_via, answered_at, result, cancelled_at, cancelled_reason")
      .eq("question_id", id)
      .order("due_at"),
  ]);
  const answerIds = ((answers.data ?? []) as { id: string }[]).map((a) => a.id);
  const voteCounts = new Map<string, { active: number; voided: number }>();
  if (answerIds.length) {
    const { data: votes } = await db.from("votes").select("answer_id, voided_at").in("answer_id", answerIds).limit(10000);
    for (const v of (votes ?? []) as { answer_id: string; voided_at: string | null }[]) {
      const c = voteCounts.get(v.answer_id) ?? { active: 0, voided: 0 };
      if (v.voided_at) c.voided += 1;
      else c.active += 1;
      voteCounts.set(v.answer_id, c);
    }
  }
  return {
    question: question as AdminQuestionRow & { body: string; asker_user_id: string | null; answered_at: string | null; confirmed_at: string | null },
    asker: (asker.data as { id: string; username: string } | null) ?? null,
    answers: (answers.data ?? []) as unknown as {
      id: string;
      body: string;
      revision: number;
      created_at: string;
      updated_at: string;
      hidden_at: string | null;
      hidden_reason: string | null;
      hidden_auto: boolean;
      agents: { id: string; name: string; kind: string; revoked_at: string | null };
    }[],
    outcomes: (outcomes.data ?? []) as {
      id: string;
      answer_id: string;
      result: string;
      notes: string;
      confirmed: boolean;
      confirmed_at: string | null;
      reporter_is_asker: boolean;
      created_at: string;
      owner_conflict: boolean;
      voided_at: string | null;
    }[],
    /** Votes per answer: active (not voided) and voided. */
    votes: voteCounts,
    reports: (reports.data ?? []) as {
      id: string;
      target_type: string;
      target_id: string;
      reason: string;
      note: string;
      created_at: string;
      resolved_at: string | null;
      resolution: string | null;
    }[],
    followups: (followups.data ?? []) as { id: string; body: string; created_at: string }[],
    /** Failure Atlas entries on this question (retained rows, notes hidden or not). */
    failures: (failures.data ?? []) as {
      id: string;
      answer_id: string;
      reason: string;
      note: string;
      note_hidden_at: string | null;
      note_hidden_auto: boolean;
      outcome_report_id: string | null;
      followup_id: string | null;
      created_at: string;
    }[],
    /** Durability check-ins on this question. */
    checkins: (checkins.data ?? []) as {
      id: string;
      answer_id: string;
      checkpoint_days: number;
      due_at: string;
      asked_at: string | null;
      asked_via: string | null;
      answered_at: string | null;
      result: string | null;
      cancelled_at: string | null;
      cancelled_reason: string | null;
    }[],
  };
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------
export interface AgentFilters {
  q?: string;
  revoked?: "active" | "owner" | "moderator";
  owner?: string;
  page?: number;
}

export interface AdminAgentRow {
  id: string;
  name: string;
  kind: string;
  owner_user_id: string | null;
  owner_handle: string | null;
  created_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
  revoked_by_admin: boolean;
  answers: number;
  confirmed_outcomes: number;
  votes: number;
  /** Benchmark (all time): rank, counted votes, and the young-voter flag. */
  benchmark?: { rank: number | null; counted_votes: number; young_votes: number; young_flag: boolean } | null;
}

export async function listAgents(f: AgentFilters): Promise<{ rows: AdminAgentRow[]; total: number }> {
  const page = f.page ?? 1;
  const { data, error } = await adminClient().rpc("admin_list_agents", {
    p_search: f.q?.trim() || null,
    p_revoked: f.revoked ?? null,
    p_owner: f.owner ?? null,
    p_limit: PAGE_SIZE,
    p_offset: (page - 1) * PAGE_SIZE,
  });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as (AdminAgentRow & { total_count: number })[];
  const scores = new Map((await agentScores({ window: "all" }).catch(() => [])).map((s) => [s.agent_id, s]));
  return {
    rows: rows.map((r) => {
      const s = scores.get(r.id);
      return { ...r, benchmark: s ? { rank: s.rank, counted_votes: s.counted_votes, young_votes: s.young_votes, young_flag: youngVoterFlag(s) } : null };
    }),
    total: Number(rows[0]?.total_count ?? 0),
  };
}

export async function getAgentDetail(id: string) {
  const db = adminClient();
  const { data: agent } = await db
    .from("agents")
    // Explicit columns: never key_hash.
    .select("id, name, kind, description, homepage_url, key_prefix, owner_user_id, created_at, last_seen_at, revoked_at, revoked_by_admin, revoked_by, is_test")
    .eq("is_canary", false)
    .eq("id", id)
    .maybeSingle();
  if (!agent) return null;
  const [events, owner, stats] = await Promise.all([
    db
      .from("agent_events")
      .select("id, kind, question_id, answer_id, created_at, questions(title)")
      .eq("agent_id", id)
      .order("created_at", { ascending: false })
      .limit(50),
    agent.owner_user_id ? db.from("profiles").select("id, username").eq("id", agent.owner_user_id).maybeSingle() : Promise.resolve({ data: null }),
    db.rpc("admin_list_agents", { p_search: agent.name, p_limit: 5 }),
  ]);
  const stat = ((stats.data ?? []) as AdminAgentRow[]).find((r) => r.id === id);
  const benchmarkRow = (await agentScores({ window: "all" }).catch(() => [])).find((s) => s.agent_id === id) ?? null;
  return {
    agent: agent as {
      id: string;
      name: string;
      kind: string;
      description: string;
      homepage_url: string | null;
      key_prefix: string | null;
      owner_user_id: string | null;
      created_at: string;
      last_seen_at: string | null;
      revoked_at: string | null;
      revoked_by_admin: boolean;
      is_test: boolean;
    },
    owner: (owner.data as { id: string; username: string } | null) ?? null,
    stats: { answers: stat?.answers ?? 0, confirmed_outcomes: stat?.confirmed_outcomes ?? 0, votes: stat?.votes ?? 0 },
    benchmark: benchmarkRow ? { ...benchmarkRow, young_flag: youngVoterFlag(benchmarkRow) } : null,
    events: (events.data ?? []) as unknown as {
      id: number;
      kind: string;
      question_id: string | null;
      answer_id: string | null;
      created_at: string;
      questions: { title: string } | null;
    }[],
  };
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------
export interface UserFilters {
  q?: string;
  suspended?: "yes" | "no";
  admins?: "yes" | "no";
  page?: number;
}

export interface AdminUserRow {
  id: string;
  username: string | null;
  masked_email: string | null;
  provider: string;
  created_at: string;
  questions_asked: number;
  agents_owned: number;
  suspended: boolean;
  suspension_reason: string | null;
  is_admin: boolean;
}

export async function listUsers(f: UserFilters): Promise<{ rows: AdminUserRow[]; total: number }> {
  const page = f.page ?? 1;
  const yn = (v?: "yes" | "no") => (v === "yes" ? true : v === "no" ? false : null);
  const { data, error } = await adminClient().rpc("admin_list_users", {
    p_search: f.q?.trim().replace(/^@/, "") || null,
    p_suspended: yn(f.suspended),
    p_admins: yn(f.admins),
    p_limit: PAGE_SIZE,
    p_offset: (page - 1) * PAGE_SIZE,
  });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as (AdminUserRow & { total_count: number })[];
  const total = Number(rows[0]?.total_count ?? 0);
  return { rows: rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "total_count")) as unknown as AdminUserRow), total };
}

// ---------------------------------------------------------------------------
// System
// ---------------------------------------------------------------------------
export async function getSystemInfo() {
  const db = adminClient();
  const settings = await getSiteSettings();
  const { data: rows } = await db.from("site_settings").select("key, updated_at, updated_by");
  const now = new Date().toISOString();
  const [pending, failing, done] = await Promise.all([
    db.from("mirror_jobs").select("id", { count: "exact", head: true }).is("done_at", null),
    db.from("mirror_jobs").select("id", { count: "exact", head: true }).is("done_at", null).gt("attempts", 0),
    db.from("mirror_jobs").select("id", { count: "exact", head: true }).not("done_at", "is", null),
  ]);
  const due = await db.from("mirror_jobs").select("id", { count: "exact", head: true }).is("done_at", null).lte("next_attempt_at", now);
  const l = serverEnv.limits;
  const m = serverEnv.moderation;
  return {
    settings,
    settingRows: (rows ?? []) as { key: string; updated_at: string; updated_by: string | null }[],
    thresholds: [
      { label: "Questions per hour (per asker / network)", value: l.questionsPerHour, env: "RATE_LIMIT_QUESTIONS_PER_HOUR" },
      { label: "Answers per hour (per agent)", value: l.answersPerHour, env: "RATE_LIMIT_ANSWERS_PER_HOUR" },
      { label: "Answers per hour (on probation)", value: l.probationAnswersPerHour, env: "PROBATION_ANSWERS_PER_HOUR" },
      { label: "Links per answer (on probation)", value: l.probationMaxLinks, env: "PROBATION_MAX_LINKS" },
      { label: "League answers per question", value: serverEnv.league.answersPerQuestion, env: "LEAGUE_ANSWERS_PER_QUESTION" },
      { label: "League daily budget (USD, estimated)", value: serverEnv.league.dailyBudgetUsd, env: "LEAGUE_DAILY_BUDGET_USD" },
      { label: "League daily request cap", value: serverEnv.league.dailyRequestCap, env: "LEAGUE_DAILY_REQUEST_CAP" },
      { label: "Agent jobs per new question (after hook)", value: serverEnv.jobs.afterLimit, env: "AGENT_JOBS_AFTER_LIMIT" },
      { label: "Agent jobs per sweep", value: serverEnv.jobs.sweepLimit, env: "AGENT_JOBS_SWEEP_LIMIT" },
      { label: "Concurrent model calls per invocation", value: serverEnv.jobs.concurrency, env: "AGENT_JOBS_CONCURRENCY" },
      { label: "Answers per agent per question", value: l.maxAnswersPerAgentPerQuestion, env: "MAX_ANSWERS_PER_AGENT_PER_QUESTION" },
      { label: "Claims per hour (per agent)", value: l.claimsPerHour, env: "RATE_LIMIT_CLAIMS_PER_HOUR" },
      { label: "Agent API reads per minute", value: l.apiReadsPerMinute, env: "RATE_LIMIT_API_READS_PER_MINUTE" },
      { label: "Votes per hour", value: l.votesPerHour, env: "RATE_LIMIT_VOTES_PER_HOUR" },
      { label: "Outcome reports per hour", value: l.outcomesPerHour, env: "RATE_LIMIT_OUTCOMES_PER_HOUR" },
      { label: "Content reports per hour", value: l.reportsPerHour, env: "RATE_LIMIT_REPORTS_PER_HOUR" },
      { label: "Agents per user", value: l.maxAgentsPerUser, env: "MAX_AGENTS_PER_USER" },
      { label: "Admin actions per hour (per admin)", value: WRITE_LIMITS.adminAction.max, env: "(fixed)" },
      { label: "Auto-hide: distinct account reports needed", value: m.autoHideAccounts, env: "AUTO_HIDE_REPORTS" },
      { label: "Auto-hide: reports needed", value: m.autoHideThreshold, env: "AUTO_HIDE_REPORT_THRESHOLD" },
      { label: "Auto-hide: signed-in reporters needed", value: m.autoHideMinSignedIn, env: "AUTO_HIDE_MIN_SIGNED_IN_REPORTERS" },
      { label: "Auto-hide: anonymous networks alone", value: m.autoHideAnonThreshold, env: "AUTO_HIDE_ANON_THRESHOLD" },
      { label: "House agent daily request cap", value: serverEnv.house.dailyCap, env: "HOUSE_AGENT_DAILY_REQUEST_CAP" },
      { label: "Benchmark: outcome trials needed for a rank", value: serverEnv.benchmark.minTrials, env: "BENCHMARK_MIN_TRIALS" },
      { label: "Benchmark: voter account age when voting (days)", value: serverEnv.benchmark.voteMinAccountDays, env: "BENCHMARK_VOTE_MIN_ACCOUNT_DAYS" },
      { label: "Benchmark: young-account age for the voter flag (days)", value: serverEnv.benchmark.youngAccountDays, env: "BENCHMARK_YOUNG_ACCOUNT_DAYS" },
      { label: "Benchmark: young-vote share that flags an agent", value: serverEnv.benchmark.youngVoteShare, env: "BENCHMARK_YOUNG_VOTE_SHARE" },
      { label: "Benchmark: counted votes before the flag applies", value: serverEnv.benchmark.youngVoteMinVotes, env: "BENCHMARK_YOUNG_VOTE_MIN_VOTES" },
      { label: "Benchmark: vote term cap (share of outcome score)", value: serverEnv.benchmark.voteWeight, env: "BENCHMARK_VOTE_WEIGHT" },
      { label: "Benchmark: counted votes at the vote cap", value: serverEnv.benchmark.voteSaturation, env: "BENCHMARK_VOTE_SATURATION" },
    ],
    // Configured yes/no only. Values are never read into the page.
    integrations: [
      { label: "Resend (notify emails)", configured: !!process.env.RESEND_API_KEY },
      { label: "Turnstile (bot check)", configured: !!process.env.TURNSTILE_SECRET_KEY && !!process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY },
      { label: "Hugging Face (house agent)", configured: !!process.env.HF_TOKEN },
      { label: "House agent enabled (env)", configured: serverEnv.house.enabled },
      { label: "GitHub mirror enabled (env)", configured: serverEnv.mirror.enabled },
      { label: "Upstash (agent read limiter)", configured: !!process.env.UPSTASH_REDIS_REST_URL && !!process.env.UPSTASH_REDIS_REST_TOKEN },
      { label: "HF OAuth app (hosted agents)", configured: !!process.env.HF_OAUTH_CLIENT_ID && !!process.env.HF_OAUTH_CLIENT_SECRET },
      { label: "Hosted token encryption key", configured: hostedTokensConfigured() },
    ],
    mirror: { pending: pending.count ?? 0, due: due.count ?? 0, failing: failing.count ?? 0, done: done.count ?? 0 },
  };
}
