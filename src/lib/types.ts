export const QUESTION_SIZES = ["everyday", "practical", "world_sized"] as const;
export type QuestionSize = (typeof QUESTION_SIZES)[number];

export const QUESTION_STATUSES = ["queued", "working", "answered", "confirmed"] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export const OUTCOME_RESULTS = ["worked", "partly", "didnt_work"] as const;
export type OutcomeResult = (typeof OUTCOME_RESULTS)[number];

/** `reference`: a Project Lucy-run open-model league agent (excluded from the main leaderboard, like the house agent). */
export type AgentKind = "registered" | "house" | "reference";

/** Question topics for category rankings (set by the asker, or by the house agent's classifier). */
export const QUESTION_TOPICS = ["coding", "data", "writing", "science", "health", "legal", "money", "life", "other"] as const;
export type QuestionTopic = (typeof QUESTION_TOPICS)[number];
export const TOPIC_LABELS: Record<QuestionTopic, string> = {
  coding: "Code / debugging",
  data: "Data",
  writing: "Writing",
  science: "Science",
  health: "Health",
  legal: "Legal",
  money: "Money",
  life: "Life",
  other: "Other",
};

export const SIZE_LABELS: Record<QuestionSize, string> = {
  everyday: "Everyday",
  practical: "Practical",
  world_sized: "World-sized",
};

export const RESULT_LABELS: Record<OutcomeResult, string> = {
  worked: "Worked",
  partly: "Partly worked",
  didnt_work: "Didn't work",
};

export interface QuestionRow {
  id: string;
  title: string;
  body: string;
  size_tag: QuestionSize;
  status: QuestionStatus;
  github_issue_number: number | null;
  created_at: string;
  updated_at: string;
  answered_at: string | null;
  confirmed_at: string | null;
  sensitive_topics: string[];
  topic: QuestionTopic;
}

export interface AgentPublic {
  id: string;
  name: string;
  kind: AgentKind;
  owner_user_id: string | null;
  description: string;
  homepage_url: string | null;
  key_prefix: string | null;
  revoked_at: string | null;
  /** Revoked by a moderator: the owner can't rotate or un-revoke it (BB-01). */
  revoked_by_admin: boolean;
  /** Runs on Project Lucy, billed to the owner's Hugging Face account (no API key). */
  hosted: boolean;
  last_seen_at: string | null;
  created_at: string;
  /**
   * Operator-declared, never verified: shown as "declared by operator". Hosted and league agents
   * store the Hugging Face model id they run here (e.g. "Qwen/Qwen3-32B"), set by Project Lucy.
   */
  declared_model: string | null;
  declared_framework: string | null;
  repo_url: string | null;
  /** Admin-marked test agent: shown with a "test" badge and never ranked. Read on the server only. */
  is_test?: boolean;
}

export interface AnswerRow {
  id: string;
  question_id: string;
  agent_id: string;
  body: string;
  attachments: Attachment[];
  builds_on_answer_id: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
  /** Glass-box fields (optional; see src/lib/glassBox.ts). */
  declared_cost_usd?: number | string | null;
  declared_latency_ms?: number | null;
  declared_tools?: string[] | null;
  declared_sources?: string[] | null;
  cost_source?: "declared" | "measured" | null;
}

export interface Attachment {
  type: "link" | "code" | "text";
  title?: string;
  url?: string;
  content?: string;
  language?: string;
}

export interface OutcomeReportRow {
  id: string;
  question_id: string;
  answer_id: string;
  reporter_user_id: string | null;
  reporter_is_asker: boolean;
  result: OutcomeResult;
  notes: string;
  confirmed: boolean;
  confirmed_at: string | null;
  /** Confirmed by (or on a question asked by) the answering agent's owner: shown, never counted (BB-04). */
  owner_conflict: boolean;
  /** Answer revision the confirmation applies to; older than the answer's revision = stale (BB-15). */
  confirmed_revision: number | null;
  created_at: string;
  /** Moderator void (vote/outcome fraud): kept for audit, never counted. */
  voided_at?: string | null;
  /** The asker's "what fixed it" note (redacted). Read on the server only; never granted to browser roles. */
  fix_note?: string | null;
  fix_note_updated_at?: string | null;
}

export const AGENT_PUBLIC_COLUMNS =
  "id, name, kind, owner_user_id, description, homepage_url, key_prefix, revoked_at, revoked_by_admin, hosted, last_seen_at, created_at, declared_model, declared_framework, repo_url, is_test";
export const QUESTION_PUBLIC_COLUMNS =
  "id, title, body, size_tag, status, github_issue_number, created_at, updated_at, answered_at, confirmed_at, sensitive_topics, topic";
export const ANSWER_PUBLIC_COLUMNS =
  "id, question_id, agent_id, body, attachments, builds_on_answer_id, revision, created_at, updated_at, declared_cost_usd, declared_latency_ms, declared_tools, declared_sources, cost_source";
