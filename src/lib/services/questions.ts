import "server-only";
import { serverEnv } from "@/lib/env";
import { checkSpam, detectSensitiveTopics, normalizeTitle, parseBlocklist } from "@/lib/moderation-rules";
import { createManageToken } from "@/lib/services/manageLinks";
import { isSuspended, SUSPENDED_ERROR } from "@/lib/services/moderation";
import { mergeFindings, redactQuestionText, type RedactionFinding } from "@/lib/redact";
import { saveEnvTags } from "@/lib/services/twins";
import { redactIntake, saveDebugDetails, setQuestionTags } from "@/lib/services/questionDetails";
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

/** Same normalized title from the same (hashed) IP within 24 hours. */
async function isRecentDuplicate(title: string, ipHash: string): Promise<boolean> {
  const db = adminClient();
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { data: mine } = await db.from("question_private").select("question_id").eq("ip_hash", ipHash).gte("created_at", since).limit(200);
  const ids = (mine ?? []).map((r) => r.question_id as string);
  if (ids.length === 0) return false;
  const { data: qs } = await db.from("questions").select("title").in("id", ids);
  const wanted = normalizeTitle(title);
  return (qs ?? []).some((q) => normalizeTitle(q.title as string) === wanted);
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
  if (await isRecentDuplicate(input.title, ctx.ipHash)) {
    return { ok: false, status: 409, code: "duplicate", message: "You already asked this question in the last 24 hours." };
  }

  const retryAfter = await rateLimitHit("ask", ctx.ipHash, limits.questionsPerHour, 3600);
  if (retryAfter > 0) {
    return {
      ok: false,
      status: 429,
      code: "rate_limited",
      message: "You've asked a lot of questions in the last hour. Please try again later.",
      retryAfter,
    };
  }

  const db = adminClient();
  const { data, error } = await db
    .from("questions")
    .insert({
      title: input.title,
      body: input.body ?? "",
      size_tag: input.size_tag,
      // The asker's pick wins; otherwise the house agent's classifier fills it in (topic_source 'default').
      ...(input.topic ? { topic: input.topic, topic_source: "asker" } : {}),
      asker_user_id: ctx.userId,
      sensitive_topics: [...new Set([...(input.sensitive_topics ?? []), ...detectSensitiveTopics(`${input.title}\n${input.body ?? ""}\n${intakeText}`)])],
      // Redaction removed personal information: no twins list for this question (a trigger also
      // sets this from the stored text).
      pii_redacted: redactions.length > 0,
    })
    .select("id")
    .single();
  if (error || !data) {
    return { ok: false, status: 500, code: "insert_failed", message: "Could not save your question. Please try again." };
  }

  const id = data.id as string;
  const { error: privErr } = await db.from("question_private").insert({
    question_id: id,
    asker_email: input.email ?? null,
    asker_token_hash: ctx.askerTokenHash,
    ip_hash: ctx.ipHash,
  });
  if (privErr) console.error("question_private insert failed", privErr.message);
  await db.from("question_askers").insert({ question_id: id, token_hash: ctx.askerTokenHash });
  await saveEnvTags(id, envTags.tags);
  await saveDebugDetails(id, intake.details);
  // The asker's tags. Without any, the house agent may suggest some after the question is created.
  if (input.tags?.length) await setQuestionTags(id, input.tags, "asker").catch((err) => console.error("question tags failed", err));
  // Shown once on the question page right after asking. The optional email gets a double opt-in
  // confirmation from the route (BB-07); nothing is stored in question_subscribers here.
  const manageToken = await createManageToken(id, "page");

  return { ok: true, id, manageToken, redactions };
}
