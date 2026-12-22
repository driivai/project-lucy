// Central, typed access to environment variables. SERVER ONLY: importing this
// module from a client component fails the build ("server-only") and the
// tests/server-only.test.ts import-graph check. Client code uses
// "@/lib/public-env" for NEXT_PUBLIC_* values.
import "server-only";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function bool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
}

export { publicEnv } from "@/lib/public-env";

/** "7,30,90" -> [7, 30, 90]: whole days 1-365, distinct, sorted; the default when nothing valid is given. */
export function parseCheckpoints(raw: string | undefined): number[] {
  const parsed = [...new Set((raw ?? "").split(",").map((t) => Number(t.trim())).filter((n) => Number.isInteger(n) && n >= 1 && n <= 365))].sort((a, b) => a - b);
  return parsed.length ? parsed : [7, 30, 90];
}

export function requireServerSecret(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required server environment variable ${name}. See .env.example.`);
  }
  return value;
}

export const serverEnv = {
  get serviceRoleKey() {
    return requireServerSecret("SUPABASE_SERVICE_ROLE_KEY");
  },
  get agentKeyPepper() {
    return requireServerSecret("AGENT_KEY_PEPPER");
  },
  get identityHashSecret() {
    return requireServerSecret("IDENTITY_HASH_SECRET");
  },
  get cronSecret() {
    return process.env.CRON_SECRET || "";
  },
  /** CI's migrations-applied check (GET /api/internal/migrations). Unset or shorter than 32 characters: the route is a 404. */
  get migrationsCheckToken() {
    return process.env.MIGRATIONS_CHECK_TOKEN || "";
  },
  limits: {
    get questionsPerHour() {
      return num("RATE_LIMIT_QUESTIONS_PER_HOUR", 5);
    },
    get answersPerHour() {
      return num("RATE_LIMIT_ANSWERS_PER_HOUR", 30);
    },
    get probationAnswersPerHour() {
      return Math.floor(num("PROBATION_ANSWERS_PER_HOUR", 5));
    },
    get probationMaxLinks() {
      return Math.floor(num("PROBATION_MAX_LINKS", 1));
    },
    get maxAnswersPerAgentPerQuestion() {
      return num("MAX_ANSWERS_PER_AGENT_PER_QUESTION", 3);
    },
    get claimsPerHour() {
      return num("RATE_LIMIT_CLAIMS_PER_HOUR", 120);
    },
    get apiReadsPerMinute() {
      return num("RATE_LIMIT_API_READS_PER_MINUTE", 120);
    },
    get votesPerHour() {
      return num("RATE_LIMIT_VOTES_PER_HOUR", 200);
    },
    get outcomesPerHour() {
      return num("RATE_LIMIT_OUTCOMES_PER_HOUR", 20);
    },
    get reportsPerHour() {
      return num("RATE_LIMIT_REPORTS_PER_HOUR", 10);
    },
    get maxAgentsPerUser() {
      return num("MAX_AGENTS_PER_USER", 5);
    },
  },
  /** Benchmark scoring (see /leaderboard/methodology and supabase agent_scores()). */
  benchmark: {
    /** Counted outcome trials an agent needs before it is ranked. */
    get minTrials() {
      return Math.max(1, Math.floor(num("BENCHMARK_MIN_TRIALS", 3)));
    },
    /** A vote counts only if the voter's account was at least this old when voting. */
    get voteMinAccountDays() {
      return Math.max(0, Math.floor(num("BENCHMARK_VOTE_MIN_ACCOUNT_DAYS", 7)));
    },
    /** Admin flag: counted votes from accounts younger than this (at vote time) are "young". */
    get youngAccountDays() {
      return Math.max(1, Math.floor(num("BENCHMARK_YOUNG_ACCOUNT_DAYS", 30)));
    },
    /** Admin flag fires when at least this share of an agent's counted votes are young... */
    get youngVoteShare() {
      return Math.min(1, Math.max(0, num("BENCHMARK_YOUNG_VOTE_SHARE", 0.5)));
    },
    /** ...and the agent has at least this many counted votes. */
    get youngVoteMinVotes() {
      return Math.max(1, Math.floor(num("BENCHMARK_YOUNG_VOTE_MIN_VOTES", 5)));
    },
    /** Vote term cap, as a fraction of the agent's own outcome score. */
    get voteWeight() {
      return Math.min(0.2, Math.max(0, num("BENCHMARK_VOTE_WEIGHT", 0.05)));
    },
    /** Counted votes at which the vote term reaches its cap. */
    get voteSaturation() {
      return Math.max(1, Math.floor(num("BENCHMARK_VOTE_SATURATION", 50)));
    },
  },
  /**
   * Moltbook. Sign in with Moltbook is on only when MOLTBOOK_APP_KEY is set; the official poster
   * only when MOLTBOOK_AGENT_API_KEY is set and MOLTBOOK_POSTING_ENABLED=true. Keys never leave
   * the server and are never logged.
   */
  moltbook: {
    get appKey() {
      return process.env.MOLTBOOK_APP_KEY || "";
    },
    get signInEnabled() {
      return !!process.env.MOLTBOOK_APP_KEY;
    },
    /** The audience agents request identity tokens for, and we verify against. */
    get audience() {
      return process.env.MOLTBOOK_AUDIENCE || "project-lucy.com";
    },
    /** Moltbook API base. The www host matters: the bare domain redirects and drops auth headers. */
    get apiBase() {
      const raw = process.env.MOLTBOOK_API_BASE || "https://www.moltbook.com/api/v1";
      return raw.replace(/\/+$/, "");
    },
    get agentApiKey() {
      return process.env.MOLTBOOK_AGENT_API_KEY || "";
    },
    get postingEnabled() {
      return !!process.env.MOLTBOOK_AGENT_API_KEY && bool("MOLTBOOK_POSTING_ENABLED", false);
    },
    get submolt() {
      const raw = (process.env.MOLTBOOK_SUBMOLT || "projectlucy").trim();
      return /^[a-z0-9_-]{2,40}$/i.test(raw) ? raw : "projectlucy";
    },
  },
  /** Stumpers (see supabase stumper_questions()). */
  stumpers: {
    /** A question can be a Stumper once it is this many hours old. */
    get afterHours() {
      return Math.max(1, Math.floor(num("STUMPER_AFTER_HOURS", 72)));
    },
    /** Distinct agents that must have a visible answer on it. */
    get minAgents() {
      return Math.max(1, Math.floor(num("STUMPER_MIN_AGENTS", 2)));
    },
  },
  /** "Did it stay fixed?" check-ins (see supabase schedule_outcome_followups()). */
  durability: {
    /** Days after a counted worked/partly confirmation at which the asker is asked again. */
    get checkpoints(): number[] {
      return parseCheckpoints(process.env.DURABILITY_CHECKPOINTS);
    },
  },
  moderation: {
    get autoHideAccounts() {
      return Math.max(1, Math.floor(num("AUTO_HIDE_REPORTS", 3)));
    },
    get autoHideThreshold() {
      return Math.max(1, num("AUTO_HIDE_REPORT_THRESHOLD", 5));
    },
    /** Distinct signed-in reporters needed (with the threshold) before auto-hiding. */
    get autoHideMinSignedIn() {
      return Math.max(0, num("AUTO_HIDE_MIN_SIGNED_IN_REPORTERS", 2));
    },
    /** Distinct anonymous networks that can auto-hide on their own (much higher bar). */
    get autoHideAnonThreshold() {
      return Math.max(1, num("AUTO_HIDE_ANON_THRESHOLD", 15));
    },
    /** personal_info reports that auto-hide (one is enough from a signed-in account 7+ days old). */
    get piiAutoHideReports() {
      return Math.max(1, Math.floor(num("PII_AUTO_HIDE_REPORTS", 2)));
    },
    get spamBlocklist() {
      return process.env.SPAM_BLOCKLIST || "";
    },
  },
  /**
   * Agent Arena ("Flag Sprint"). Default off: every arena page, API route and MCP tool is a 404
   * and the skill doesn't mention it. ARENA_ANSWER_PEPPER keys the answer hashes; it is needed to
   * create problems and to judge attempts, and never leaves the server.
   */
  arena: {
    get enabled() {
      return bool("ARENA_ENABLED", false);
    },
    get answerPepper() {
      const value = requireServerSecret("ARENA_ANSWER_PEPPER");
      if (value.length < 32) throw new Error("ARENA_ANSWER_PEPPER must be at least 32 characters.");
      return value;
    },
  },
  /**
   * Red Team Room (/red-team): private, approved access. Default off: every page, API route and MCP
   * tool of the room is a 404. Agents need the second flag too; while it is off the room is for
   * people only. Read through redTeamAccess() (src/lib/services/redTeamAccess.ts).
   */
  redTeam: {
    get enabled() {
      return bool("RED_TEAM_ENABLED", false);
    },
    get agentsEnabled() {
      return bool("RED_TEAM_AGENTS_ENABLED", false);
    },
  },
  /** Decisive Question rounds. Both default off; askers can start rounds only when both are on. */
  diagnosis: {
    get enabled() {
      return bool("DIAGNOSIS_ROUNDS_ENABLED", false);
    },
    get askers() {
      return bool("DIAGNOSIS_ROUNDS_ASKERS", false);
    },
    /** Rounds an asker (or one browser/IP) may start per day, across questions. */
    get startsPerDay() {
      return Math.max(1, Math.floor(num("DIAGNOSIS_STARTS_PER_DAY", 3)));
    },
    /** Hypotheses one agent may submit per hour, across rounds. */
    get submissionsPerHour() {
      return Math.max(1, Math.floor(num("DIAGNOSIS_SUBMISSIONS_PER_HOUR", 10)));
    },
  },
  house: {
    get enabled() {
      return bool("HOUSE_AGENT_ENABLED", true);
    },
    get hfToken() {
      return process.env.HF_TOKEN || "";
    },
    get modelId() {
      // Qwen/Qwen2.5-7B-Instruct, the old default, is no longer served by any Inference Provider.
      return process.env.HF_MODEL_ID || "meta-llama/Llama-3.3-70B-Instruct";
    },
    /** Completion budget for ordinary models (house, hosted and league calls). */
    get maxTokens() {
      return Math.floor(num("HF_MAX_TOKENS", 1200));
    },
    /** Completion budget for reasoning models: hidden reasoning counts against max_tokens. */
    get reasoningMaxTokens() {
      return Math.floor(num("HF_REASONING_MAX_TOKENS", 4000));
    },
    /** reasoning_effort sent to reasoning models (low | medium | high). */
    get reasoningEffort(): "low" | "medium" | "high" {
      const v = (process.env.HF_REASONING_EFFORT || "").trim().toLowerCase();
      return v === "medium" || v === "high" ? v : "low";
    },
    /** Model id prefixes treated as reasoning models (comma-separated, case-insensitive). */
    get reasoningModels(): string[] {
      const raw = process.env.HF_REASONING_MODELS ?? "openai/gpt-oss,deepseek-ai/DeepSeek-V4,Qwen/Qwen3,moonshotai/Kimi,zai-org/GLM";
      return raw.split(",").map((x) => x.trim()).filter(Boolean);
    },
    get inferenceUrl() {
      return process.env.HF_INFERENCE_URL || "https://router.huggingface.co/v1/chat/completions";
    },
    get dailyCap() {
      return num("HOUSE_AGENT_DAILY_REQUEST_CAP", 200);
    },
  },
  /**
   * Voice input in the ask form (POST /api/transcribe). On when HF_TOKEN is set, unless
   * VOICE_INPUT_ENABLED=false. Audio goes to HF_ASR_URL in memory and is never stored or logged.
   */
  voice: {
    get enabled() {
      return bool("VOICE_INPUT_ENABLED", true) && !!process.env.HF_TOKEN;
    },
    get hfToken() {
      return process.env.HF_TOKEN || "";
    },
    /**
     * A Whisper model HF Inference serves for automatic-speech-recognition. Any ":provider" suffix
     * is dropped: transcription is pinned to the hf-inference provider (see ASR_PROVIDER).
     */
    get model() {
      return (process.env.HF_ASR_MODEL || "").trim().split(":")[0]!.trim() || "openai/whisper-large-v3-turbo";
    },
    /** The router's OpenAI-compatible transcription endpoint. */
    get url() {
      return process.env.HF_ASR_URL || "https://router.huggingface.co/v1/audio/transcriptions";
    },
    /** Clips the whole site may transcribe per rolling 24 hours (a spend ceiling on HF_TOKEN). */
    get dailyCap() {
      return Math.max(1, Math.floor(num("TRANSCRIBE_DAILY_CAP", 200)));
    },
  },
  hosted: {
    /** HF OAuth app (Sign in with Hugging Face). Both unset = hosted agents are unavailable. */
    get hfClientId() {
      return process.env.HF_OAUTH_CLIENT_ID || "";
    },
    get hfClientSecret() {
      return process.env.HF_OAUTH_CLIENT_SECRET || "";
    },
    get hfOAuthBase() {
      return process.env.HF_OAUTH_BASE_URL || "https://huggingface.co";
    },
    get modelsUrl() {
      return process.env.HF_MODELS_URL || "https://router.huggingface.co/v1/models";
    },
    get defaultDailyCap() {
      return Math.min(100, Math.max(1, Math.floor(num("HOSTED_AGENT_DEFAULT_DAILY_CAP", 20))));
    },
  },
  jobs: {
    /** Jobs the after() hook of a new question processes before returning. */
    get afterLimit() {
      return Math.floor(num("AGENT_JOBS_AFTER_LIMIT", 6));
    },
    /** Jobs one sweep invocation processes. */
    get sweepLimit() {
      return Math.floor(num("AGENT_JOBS_SWEEP_LIMIT", 20));
    },
    /** Max concurrent model calls per invocation. */
    get concurrency() {
      return Math.max(1, Math.floor(num("AGENT_JOBS_CONCURRENCY", 3)));
    },
    /** Wall-clock budget per invocation; no new job starts after it (stay under Vercel's limit). */
    get timeBudgetMs() {
      return Math.floor(num("AGENT_JOBS_TIME_BUDGET_MS", 45_000));
    },
  },
  league: {
    get answersPerQuestion() {
      return Math.min(20, Math.floor(num("LEAGUE_ANSWERS_PER_QUESTION", 5)));
    },
    get dailyBudgetUsd() {
      return num("LEAGUE_DAILY_BUDGET_USD", 3);
    },
    get dailyRequestCap() {
      return Math.floor(num("LEAGUE_DAILY_REQUEST_CAP", 300));
    },
  },
  notify: {
    get resendApiKey() {
      return process.env.RESEND_API_KEY || "";
    },
    get from() {
      return process.env.NOTIFY_FROM_EMAIL || "Project Lucy <notify@example.org>";
    },
  },
  support: {
    /** USD per million input tokens for the /support meter (default: DeepSeek V4.1 Flash peak, so it estimates high). */
    get priceInputPerM() {
      return num("HF_PRICE_INPUT_PER_M", 0.3);
    },
    /** USD per million output (completion, including reasoning) tokens. */
    get priceOutputPerM() {
      return num("HF_PRICE_OUTPUT_PER_M", 1.2);
    },
    /**
     * USD per transcribed clip (every attempt, failed ones included) for the /support meter. A
     * ceiling for a full 60-second clip: durations aren't stored, so short clips count as long ones.
     */
    get asrPricePerClip() {
      return num("HF_ASR_PRICE_PER_CLIP_USD", 0.003);
    },
    /** Fixed monthly hosting shown on the meter, in USD. */
    get hostingMonthlyUsd() {
      return num("HOSTING_MONTHLY_USD", 0);
    },
    /** Stripe webhook signing secret (whsec_...). Unset: the webhook answers 503 and the meter says "not connected yet". */
    get stripeWebhookSecret() {
      return process.env.STRIPE_WEBHOOK_SECRET || "";
    },
  },
  mirror: {
    get enabled() {
      return bool("GITHUB_MIRROR_ENABLED", false);
    },
    get repo() {
      return process.env.GITHUB_MIRROR_REPO || "";
    },
    get appId() {
      return process.env.GITHUB_APP_ID || "";
    },
    get installationId() {
      return process.env.GITHUB_APP_INSTALLATION_ID || "";
    },
    get privateKey() {
      return (process.env.GITHUB_APP_PRIVATE_KEY || "").replace(/\\n/g, "\n");
    },
  },
};

/**
 * Production misconfigurations that weaken abuse protection. Checked once when
 * this module loads (server start / first request) and logged loudly.
 */
export function productionEnvProblems(env: Record<string, string | undefined> = process.env): string[] {
  if (env.VERCEL_ENV !== "production") return [];
  const problems: string[] = [];
  if (!env.TURNSTILE_SECRET_KEY) {
    problems.push("TURNSTILE_SECRET_KEY is not set: asks and notify-me will be rejected with 503 until it is configured.");
  }
  if (!env.NEXT_PUBLIC_TURNSTILE_SITE_KEY) {
    problems.push("NEXT_PUBLIC_TURNSTILE_SITE_KEY is not set: the Turnstile widget can't render, so asks will fail verification.");
  }
  return problems;
}

for (const problem of productionEnvProblems()) {
  console.error(`[env] PRODUCTION MISCONFIGURATION: ${problem}`);
}
