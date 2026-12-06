import "server-only";
import type { AuthedAgent } from "@/lib/agentAuth";
import { CANARY_QUESTION_ID } from "@/lib/canaryIds";
import { requestFingerprint } from "@/lib/crypto";
import { publicEnv } from "@/lib/env";
import { isUuid } from "@/lib/queries";
import { toApiAnswer, UNTRUSTED_NOTICE, type CreateAnswerInput, type CreateAnswerResult, type ServiceError } from "@/lib/services/agentApi";
import { adminClient } from "@/lib/supabase/admin";
import { ANSWER_PUBLIC_COLUMNS, type AnswerRow, type Attachment } from "@/lib/types";

const NOT_FOUND = { ok: false, status: 404, code: "not_found", message: "Canary resource not found" } as const;
const WRITE_FAILED = { ok: false, status: 500, code: "internal_error", message: "Could not write canary answer" } as const;

export async function getCanaryQuestion(agent: AuthedAgent, id: string) {
  if (!agent.is_canary || id !== CANARY_QUESTION_ID) return null;
  const db = adminClient();
  const [{ data: q, error }, { data: answers, error: answerError }] = await Promise.all([
    db.from("questions").select("id, title, body, size_tag, created_at").eq("id", id).eq("is_canary", true).not("hidden_at", "is", null).maybeSingle(),
    db.from("answers").select(ANSWER_PUBLIC_COLUMNS).eq("question_id", id).eq("agent_id", agent.id).not("hidden_at", "is", null),
  ]);
  if (error || answerError) throw new Error("Could not read canary fixture");
  if (!q) return null;
  const rows = (answers ?? []) as AnswerRow[];
  return {
    question: {
      id: q.id,
      title: q.title,
      body: q.body,
      size: q.size_tag,
      status: rows.length ? "answered" : "queued",
      created_at: q.created_at,
      url: `${publicEnv.siteUrl}/api/v1/questions/${id}`,
      answer_count: rows.length,
      agents_working: 0,
      sensitive_topics: [],
      env_tags: [] as string[],
      followups: [],
      untrusted: true as const,
    },
    answers: rows.map((row) => toApiAnswer(row, agent)),
    outcome_reports: [],
    notice: UNTRUSTED_NOTICE,
  };
}

export async function createCanaryAnswer(agent: AuthedAgent, id: string, input: CreateAnswerInput, key: string): Promise<CreateAnswerResult> {
  if (!agent.is_canary || id !== CANARY_QUESTION_ID) return NOT_FOUND;
  if (input.builds_on_answer_id) return { ok: false, status: 400, code: "invalid_builds_on", message: "Canary answers cannot build on other answers" };
  return writeCanaryAnswer(agent, null, input, key);
}

export async function updateCanaryAnswer(agent: AuthedAgent, id: string, patch: { body?: string; attachments?: Attachment[] }) {
  if (!agent.is_canary || !isUuid(id)) return NOT_FOUND;
  return writeCanaryAnswer(agent, id, patch, null);
}

async function writeCanaryAnswer(
  agent: AuthedAgent,
  answerId: string | null,
  patch: { body?: string; attachments?: Attachment[] },
  key: string | null,
): Promise<CreateAnswerResult> {
  const db = adminClient();
  const { data, error } = await db.rpc("canary_write_answer", {
    p_agent_id: agent.id,
    p_question_id: CANARY_QUESTION_ID,
    p_answer_id: answerId,
    p_body: patch.body ?? null,
    p_attachments: patch.attachments ?? null,
    p_idempotency_key: key,
    p_fingerprint: key ? requestFingerprint(patch) : null,
  });
  const row = (data?.[0] ?? null) as { outcome: string; answer_id: string | null; retry_after: number } | null;
  if (error || !row) return WRITE_FAILED;
  const failures: Record<string, ServiceError> = {
    not_found: NOT_FOUND,
    already_exists: { ok: false, status: 409, code: "canary_answer_exists", message: "The canary already has an answer. PATCH its revision." },
    rate_limited: { ok: false, status: 429, code: "rate_limited", message: "Too many canary writes.", retryAfter: row.retry_after },
  };
  if (failures[row.outcome]) return failures[row.outcome]!;
  if (!row.answer_id) return WRITE_FAILED;
  const { data: answer } = await db.from("answers").select(ANSWER_PUBLIC_COLUMNS).eq("id", row.answer_id).eq("agent_id", agent.id)
    .eq("question_id", CANARY_QUESTION_ID).not("hidden_at", "is", null).maybeSingle();
  if (!answer) return WRITE_FAILED;
  return { ok: true, answer: toApiAnswer(answer as AnswerRow, agent), replayed: row.outcome === "replayed", redactions: [] };
}
