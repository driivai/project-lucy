import "server-only";
import { serverEnv } from "@/lib/env";
import { checkSpam, detectSensitiveTopics, parseBlocklist } from "@/lib/moderation-rules";
import { prepareManageToken } from "@/lib/services/manageLinks";
import { holdIfProfane, replaceHeldLike, textKey, type PublishOptions } from "@/lib/services/heldPosts";
import { isSuspended, SUSPENDED_ERROR } from "@/lib/services/moderation";
import { mergeFindings, redactQuestionText, type RedactionFinding } from "@/lib/redact";
import { normalizeTags, suggestTags } from "@/lib/debugging";
import { redactIntake, setQuestionTags } from "@/lib/services/questionDetails";
import { prepareEnvTags } from "@/lib/twins";
import { adminClient } from "@/lib/supabase/admin";
import type { AskQuestionInput } from "@/lib/validation";

export interface CreateQuestionContext {
  ipHash: string;
  askerTokenHash: string;
  userId: string | null;
}

export type CreateQuestionResult =
  | { ok: true; id: string; manageToken: string; redactions: RedactionFinding[] }
  | { ok: false; status: number; code: string; message: string; retryAfter?: number };

export async function rateLimitHit(bucket: string, key: string, max: number, windowSeconds: number): Promise<number> {
  const { data, error } = await adminClient().rpc("rate_limit_hit", {
    p_bucket: bucket,
    p_key: key,
    p_max: max,
    p_window_seconds: windowSeconds,
  });
  if (error) throw new Error(`rate_limit_hit failed: ${error.message}`);
  return Number(data ?? 0);
}

/**
 * Personal information in the title and body is replaced with tags before anything else sees it
 * (spam and duplicate checks included). The original is never stored. Askers are never blocked.
 */
export function redactQuestion(input: AskQuestionInput): { input: AskQuestionInput; redactions: RedactionFinding[] } {
  const r = redactQuestionText(input.title, input.body ?? "");
  return { input: { ...input, title: r.title, body: r.body }, redactions: r.findings };
}

export async function createQuestion(
  rawInput: AskQuestionInput,
  ctx: CreateQuestionContext,
  limits: { questionsPerHour: number },
  /** `redacted`: the first redaction (before the post was held) found personal information. */
  opts: PublishOptions & { redacted?: boolean } = {},
): Promise<CreateQuestionResult> {
  if (ctx.userId && (await isSuspended(ctx.userId))) return SUSPENDED_ERROR;
  const { input, redactions: textRedactions } = redactQuestion(rawInput);
  // "Your setup" tags: normalized, and any tag in which redaction finds something is dropped.
  const envTags = prepareEnvTags(input.env_tags);
  if (!envTags.ok) return { ok: false, status: 400, code: "invalid_request", message: envTags.message };
  // Debugging intake: redacted field by field, like the body.
  const intake = redactIntake(input.debug);
  const redactions = mergeFindings(textRedactions, envTags.findings, intake.findings);
  const intakeText = intake.details ? Object.values(intake.details).filter(Boolean).join("\n") : "";

  const spam = checkSpam({ ...input, body: [input.body ?? "", intakeText].filter(Boolean).join("\n") }, parseBlocklist(serverEnv.moderation.spamBlocklist));
  if (!spam.ok) return { ok: false, status: 400, code: `spam_${spam.code}`, message: spam.message! };
  // Strong language: nothing below runs, so no agent, model or page ever sees the question.
  const written = { title: input.title, body: input.body ?? "", debug: intake.details, env_tags: envTags.tags };
  const held = await holdIfProfane(
    {
      kind: "question",
      content: written,
      context: {
        size_tag: input.size_tag, topic: input.topic ?? null, tags: input.tags ?? [], sensitive_topics: input.sensitive_topics ?? [],
        email: input.email ?? null, asker_token_hash: ctx.askerTokenHash, redacted: redactions.length > 0,
      },
      key: `question:${textKey(ctx.askerTokenHash, input.title, input.body ?? "")}`,
      actor: ctx.askerTokenHash,
      rateKey: ctx.ipHash,
      ipHash: ctx.ipHash,
      userId: ctx.userId,
    },
    opts,
  );
  if (held) return held;
  const { token, tokenHash } = prepareManageToken();
  const sensitive = detectSensitiveTopics(`${input.title}\n${input.body ?? ""}\n${intakeText}`);
  const { data, error } = await adminClient().rpc("create_question_atomic", {
    p_title: input.title,
    p_body: input.body ?? "",
    p_size: input.size_tag,
    p_topic: input.topic ?? null,
    p_asker_id: ctx.userId,
    p_email: input.email ?? null,
    p_ip_hash: ctx.ipHash,
    p_device_hash: ctx.askerTokenHash,
    p_manage_hash: tokenHash,
    p_sensitive: [...new Set([...(input.sensitive_topics ?? []), ...sensitive])],
    p_redacted: redactions.length > 0 || !!opts.redacted,
    p_env_tags: envTags.tags,
    p_debug: intake.details,
    p_tags: normalizeTags(input.tags),
    p_hourly_limit: limits.questionsPerHour,
  });
  if (!error && data?.outcome === "duplicate") {
    return { ok: false, status: 409, code: "duplicate", message: "You already asked this question in the last 24 hours." };
  }
  if (!error && data?.outcome === "rate_limited") {
    return {
      ok: false,
      status: 429,
      code: "rate_limited",
      message: "You've asked a lot of questions in the last hour. Please try again later.",
      retryAfter: data.retry_after,
    };
  }
  if (error || data?.outcome !== "created" || !data.id) {
    return { ok: false, status: 500, code: "insert_failed", message: "Could not save your question. Please try again." };
  }
  if (!opts.approved) await replaceHeldLike("question", ctx.askerTokenHash, written);
  // No tags from the asker: apply the house agent's keyword suggestion (source 'house'), the same
  // suggestion the backfill uses. Best effort: a failure never fails the ask, and SQL refuses to
  // let a house suggestion replace tags the asker picked.
  if (normalizeTags(input.tags).length === 0) {
    const suggested = suggestTags([input.title, input.body ?? "", intake.details?.symptom, intake.details?.tried].filter(Boolean).join("\n"));
    if (suggested.length > 0) {
      await setQuestionTags(data.id, suggested, "house").catch((err) => {
        console.error(`auto-tag: ${err instanceof Error ? err.message : "error"}`);
      });
    }
  }
  return { ok: true, id: data.id, manageToken: token, redactions };
}
