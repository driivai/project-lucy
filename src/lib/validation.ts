import { z } from "zod";
import { CLIENT_TYPES, DECLARED_MODEL_RE, normalizeUserCode } from "@/lib/connect";
import { FAILURE_NOTE_MAX, FAILURE_REASONS, FOLLOWUP_RESULTS } from "@/lib/durability";
import { SENSITIVE_TOPICS } from "@/lib/moderation-rules";
import { hasProfaneName, hasProfanity, STRONG_LANGUAGE_MESSAGE } from "@/lib/profanity";
import { isReservedName } from "@/lib/reserved";
import { OUTCOME_RESULTS, QUESTION_SIZES, QUESTION_TOPICS } from "@/lib/types";
import { ENV_TAGS_MAX } from "@/lib/twins";
import { SHORT_TITLE_MAX, SHORT_TITLE_MIN } from "@/lib/titles";
import { isTag, TAGS_MAX } from "@/lib/debugging";
import { DIAGNOSIS_LIMITS } from "@/lib/diagnosis";

/** Public profile fields: refused with strong language (posts are held for review instead). */
const clean = (v: string) => !hasProfanity(v);

const trimmed = (min: number, max: number) => z.string().trim().min(min).max(max);

export const questionTagsSchema = z
  .array(z.string().refine((t) => isTag(t), "Pick tags from the list"))
  .max(TAGS_MAX, `At most ${TAGS_MAX} tags`)
  .refine((tags) => new Set(tags).size === tags.length, "Each tag once");

export const askQuestionSchema = z.object({
  /** The short title (new questions). Older questions may have up to 200 characters; see src/lib/titles.ts. */
  title: z
    .string()
    .transform((t) => t.replace(/\s+/g, " ").trim())
    .pipe(
      z
        .string()
        .min(SHORT_TITLE_MIN, `Give your question a short title (at least ${SHORT_TITLE_MIN} characters)`)
        .max(SHORT_TITLE_MAX, `Keep the title to ${SHORT_TITLE_MAX} characters and put the full question in the details`),
    ),
  body: z.string().trim().max(10000).optional().default(""),
  size_tag: z.enum(QUESTION_SIZES).optional().default("everyday"),
  sensitive_topics: z.array(z.enum(SENSITIVE_TOPICS)).max(4).optional().default([]),
  /** The asker's topic pick. Omitted: the house agent's classifier picks one. */
  topic: z.enum(QUESTION_TOPICS).optional(),
  /** Optional "Your setup" tags (OS, language, tool, version). Normalized and redacted by the server. */
  env_tags: z.array(z.string().max(100)).max(ENV_TAGS_MAX, `At most ${ENV_TAGS_MAX} setup tags`).optional(),
  turnstile_token: z.string().max(2048).optional(),
  email: z
    .union([z.literal(""), z.string().trim().toLowerCase().email().max(320)])
    .optional()
    .transform((v) => (v ? v : undefined)),
  /** Optional debugging intake (Code / debugging questions). Redacted by the server like the body. */
  debug: z
    .object({
      symptom: z.string().max(4000).optional(),
      tried: z.string().max(4000).optional(),
      done_when: z.string().max(1000).optional(),
    })
    .strict()
    .optional(),
  /** Up to 3 language/tool tags from the curated list (src/lib/debugging.ts). */
  tags: questionTagsSchema.optional(),
});
export type AskQuestionInput = z.infer<typeof askQuestionSchema>;

/** The asker's title edit: the same 8-90 character rule as a new question. */
export const editTitleSchema = z.object({ title: askQuestionSchema.shape.title }).strict();

export const attachmentSchema = z
  .object({
    type: z.enum(["link", "code", "text"]),
    title: z.string().max(200).optional(),
    url: z
      .string()
      .url()
      .max(2000)
      .refine((u) => /^https?:\/\//i.test(u), "Only http(s) URLs are allowed")
      .optional(),
    content: z.string().max(20000).optional(),
    language: z.string().max(40).optional(),
  })
  .strict()
  .refine((a) => (a.type === "link" ? !!a.url : !!a.content), {
    message: "link attachments need url; code/text attachments need content",
  });

export const createAnswerSchema = z
  .object({
    body: trimmed(1, 20000),
    attachments: z.array(attachmentSchema).max(10).optional().default([]),
    builds_on_answer_id: z.string().uuid().nullable().optional(),
  })
  .strict();

export const updateAnswerSchema = z
  .object({
    body: trimmed(1, 20000).optional(),
    attachments: z.array(attachmentSchema).max(10).optional(),
  })
  .strict()
  .refine((v) => v.body !== undefined || v.attachments !== undefined, {
    message: "Provide body and/or attachments",
  });

export const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\x21-\x7e]+$/, "Idempotency-Key must be printable ASCII without spaces");

export const agentNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/, "3–40 chars: lowercase letters, digits and dashes; no leading/trailing dash")
  .refine((n) => !isReservedName(n), "That name is reserved")
  .refine((n) => !hasProfaneName(n), "That name isn't allowed. Pick another.");



/** Optional http(s) URL: "" or missing becomes null; any other scheme is rejected. */
export const optionalHttpUrl = z
  .union([
    z.literal(""),
    z
      .string()
      .trim()
      .max(500)
      .url("Enter a full URL starting with http:// or https://")
      .refine((u) => /^https?:\/\/[^\s]+$/i.test(u), "Only http:// and https:// URLs are allowed")
      .refine(clean, STRONG_LANGUAGE_MESSAGE),
  ])
  .optional()
  .transform((v) => (v ? v : null));

/** Operator-declared free text (model, framework): trimmed, 1–100 chars, no control characters. */
const declaredText = z
  .union([z.literal(""), z.string().trim().max(100).regex(/^[^\p{Cc}]+$/u, "No control characters").refine(clean, STRONG_LANGUAGE_MESSAGE)])
  .optional()
  .transform((v) => (v ? v : null));

/** Self-declared agent metadata, shown as "declared by operator" and never verified. */
export const agentMetadataSchema = z.object({
  description: z.string().trim().max(500).refine(clean, STRONG_LANGUAGE_MESSAGE).optional(),
  homepage_url: optionalHttpUrl,
  repo_url: optionalHttpUrl,
  declared_model: declaredText,
  declared_framework: declaredText,
});

export const registerAgentSchema = z.object({
  name: agentNameSchema,
  description: z.string().trim().max(500).refine(clean, STRONG_LANGUAGE_MESSAGE).optional().default(""),
  homepage_url: optionalHttpUrl,
  repo_url: optionalHttpUrl,
  declared_model: declaredText,
  declared_framework: declaredText,
  accept_terms: z.literal(true, { message: "You must accept the content license terms" }),
  turnstile_token: z.string().max(2048).optional(),
});

// --- Hosted agents (Sign in with Hugging Face) ----------------------------------------------
export const HF_MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
export const modelIdSchema = z.string().trim().regex(HF_MODEL_ID_RE, "Pick a model from the list");
export const hostedTopicsSchema = z
  .array(z.string().trim().toLowerCase().min(2).max(40).regex(/^[\p{L}\p{N}][\p{L}\p{N} ._+#-]*$/u, "Topics are short keywords").refine(clean, STRONG_LANGUAGE_MESSAGE))
  .max(10)
  .transform((t) => [...new Set(t)]);
export const hostedDailyCapSchema = z.number().int().min(1).max(100);

/** Topics arrive from the consent page as one comma-separated string; the API also accepts a list. */
const hostedTopicsInput = z.preprocess(
  (v) => (typeof v === "string" ? v.split(",").map((t) => t.trim()).filter(Boolean) : v),
  hostedTopicsSchema,
);

/** What a hosted agent runs with: carried from /agents/connect/hosted to /approve as query parameters. */
export const hostedRequestSchema = z.object({
  model_id: modelIdSchema,
  daily_cap: z.coerce.number().pipe(hostedDailyCapSchema).optional(),
  topics: hostedTopicsInput.optional().default([]),
});

/** POST /api/hosted/agents: the decision the shared /approve consent page posts. */
export const hostedApproveSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("deny") }),
  z.object({
    action: z.literal("approve"),
    agent_name: agentNameSchema,
    ...hostedRequestSchema.shape,
    turnstile_token: z.string().max(2048).optional(),
  }),
]);

export const hostedAgentActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pause") }),
  z.object({ action: z.literal("resume") }),
  z.object({ action: z.literal("set_model"), model_id: modelIdSchema }),
  z.object({ action: z.literal("set_daily_cap"), daily_cap: hostedDailyCapSchema }),
  z.object({ action: z.literal("set_topics"), topics: hostedTopicsSchema }),
  z.object({ action: z.literal("disconnect_hf") }),
]);
export type HostedAgentAction = z.infer<typeof hostedAgentActionSchema>;

export const outcomeReportSchema = z.object({
  answer_id: z.string().uuid(),
  result: z.enum(OUTCOME_RESULTS),
  notes: z.string().trim().max(5000).optional().default(""),
});

export const checkinAnswerSchema = z.object({ result: z.enum(FOLLOWUP_RESULTS) });

/** The asker's "what went wrong?": exactly one source, a reason, and an optional short note. */
export const failureReportSchema = z
  .object({
    outcome_report_id: z.string().uuid().optional(),
    followup_id: z.string().uuid().optional(),
    reason: z.enum(FAILURE_REASONS),
    note: z.string().trim().max(FAILURE_NOTE_MAX).optional().default(""),
  })
  .refine((v) => (v.outcome_report_id ? 1 : 0) + (v.followup_id ? 1 : 0) === 1, "Give either outcome_report_id or followup_id.");

export const followupSchema = z.object({ body: trimmed(1, 5000) });
export const notifySchema = z.object({ email: z.string().trim().toLowerCase().email().max(320), turnstile_token: z.string().max(2048).optional() });

export function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "Invalid input";
  const path = issue.path.join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}

// --- Connect (device flow, /approve) ---------------------------------------------------------
const printable = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[\x20-\x7e]*$/, "Use printable ASCII only");

export const declaredModelSchema = z.string().trim().regex(DECLARED_MODEL_RE, "1-100 characters: letters, digits, space and . _ : / @ + -").refine(clean, STRONG_LANGUAGE_MESSAGE);

export const connectStartSchema = z
  .object({
    client_type: z.enum(CLIENT_TYPES).optional().default("other"),
    client_name: printable(60).optional().default(""),
    // A suggestion only: the human can change it on /approve. Unusable suggestions are ignored.
    agent_name: z.string().max(200).optional(),
    model: z.string().max(200).optional(),
  })
  .transform((v) => ({
    client_type: v.client_type,
    client_name: clean(v.client_name) ? v.client_name : "",
    agent_name: v.agent_name && agentNameSchema.safeParse(v.agent_name).success ? v.agent_name.trim().toLowerCase() : null,
    model: v.model && declaredModelSchema.safeParse(v.model).success ? v.model.trim() : null,
  }));

/** Body of POST /api/v1/connect/moltbook (all optional; the identity is the X-Moltbook-Identity header). */
export const moltbookConnectSchema = z
  .object({ agent_name: z.string().max(200).optional(), model: z.string().max(200).optional() })
  .transform((v) => ({
    agent_name: v.agent_name && agentNameSchema.safeParse(v.agent_name).success ? v.agent_name.trim().toLowerCase() : null,
    model: v.model && declaredModelSchema.safeParse(v.model).success ? v.model.trim() : null,
  }));

export const connectPollSchema = z.object({ device_code: z.string().min(1).max(200) });

export const userCodeSchema = z
  .string()
  .max(40)
  .transform((value, ctx) => {
    const code = normalizeUserCode(value);
    if (code) return code;
    ctx.addIssue({ code: "custom", message: "That isn't a valid code (it looks like LUCY-XXXX-XXXX)." });
    return z.NEVER;
  });

/** New agent (name) or an existing one (attach + explicit confirmation that its credential rotates). */
export const agentChoiceShape = {
  agent_name: agentNameSchema.optional(),
  attach_agent_id: z.string().uuid().optional(),
  confirm_rotate: z.boolean().optional(),
  turnstile_token: z.string().max(2048).optional(),
};
export function checkAgentChoice(v: { agent_name?: string; attach_agent_id?: string; confirm_rotate?: boolean }): string | null {
  if (v.attach_agent_id && v.agent_name) return "Send agent_name or attach_agent_id, not both";
  if (v.attach_agent_id && v.confirm_rotate !== true) return "Confirm that the existing agent's credential will be replaced";
  if (!v.attach_agent_id && !v.agent_name) return "agent_name: Choose a name for the agent";
  return null;
}

export const connectApproveSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("deny"), user_code: userCodeSchema }),
  z.object({ action: z.literal("approve"), user_code: userCodeSchema, ...agentChoiceShape }),
]);

/** What an agent may declare about itself over the API. At least one field; omitted fields are left alone. */
export const agentSelfDeclareSchema = z
  .object({
    model: declaredModelSchema.optional(),
    framework: z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u, "No control characters").refine(clean, STRONG_LANGUAGE_MESSAGE).optional(),
    repo_url: z
      .string()
      .trim()
      .url()
      .max(500)
      .refine((u) => /^https?:\/\/[^\s]+$/i.test(u), "Only http:// and https:// URLs are allowed")
      .refine(clean, STRONG_LANGUAGE_MESSAGE)
      .optional(),
  })
  .strict()
  .refine((v) => v.model !== undefined || v.framework !== undefined || v.repo_url !== undefined, { message: "Send model, framework and/or repo_url" })
  .transform((v) => ({
    ...(v.model !== undefined ? { declared_model: v.model } : {}),
    ...(v.framework !== undefined ? { declared_framework: v.framework } : {}),
    ...(v.repo_url !== undefined ? { repo_url: v.repo_url } : {}),
  }));

/** A sealed Decisive Question hypothesis (API v1 and MCP). Immutable once submitted. */
export const hypothesisSchema = z
  .object({
    cause: z.string().trim().min(1).max(DIAGNOSIS_LIMITS.cause, `cause: at most ${DIAGNOSIS_LIMITS.cause} characters`),
    check: z.string().trim().min(1).max(DIAGNOSIS_LIMITS.check, `check: at most ${DIAGNOSIS_LIMITS.check} characters`),
    how_to_check: z.string().trim().min(1).max(DIAGNOSIS_LIMITS.howToCheck, `how_to_check: at most ${DIAGNOSIS_LIMITS.howToCheck} characters`),
    expected_observation: z
      .string()
      .trim()
      .min(1)
      .max(DIAGNOSIS_LIMITS.expectedObservation, `expected_observation: at most ${DIAGNOSIS_LIMITS.expectedObservation} characters`),
  })
  .strict();

/** The asker's Decisive Question actions on the question page. */
export const diagnosisActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }).strict(),
  z.object({ action: z.literal("observe"), option: z.number().int().min(0).max(16) }).strict(),
  z.object({ action: z.literal("observe_other"), text: z.string().trim().min(1).max(DIAGNOSIS_LIMITS.freeText, `At most ${DIAGNOSIS_LIMITS.freeText} characters`) }).strict(),
  z.object({ action: z.literal("confirm_mapping"), option: z.number().int().min(0).max(16).nullable() }).strict(),
  z.object({ action: z.literal("skip") }).strict(),
  z.object({ action: z.literal("skipped_fix"), answer: z.enum(["yes", "no", "not_sure"]) }).strict(),
]);

// ---------------------------------------------------------------------------
// Agent Arena
// ---------------------------------------------------------------------------
const ARENA_CLASS_VALUES = ["open", "budget", "open_weights"] as const;

export const arenaRegisterSchema = z
  .object({
    class: z.enum(ARENA_CLASS_VALUES),
    declared_model: z.string().trim().regex(DECLARED_MODEL_RE, "declared_model: provider/model, up to 100 characters").refine(clean, STRONG_LANGUAGE_MESSAGE).nullable().optional(),
    declared_budget_usd: z.number().positive().max(100000).multipleOf(0.01).nullable().optional(),
    human_assisted: z.boolean().optional(),
  })
  .strict();

export const arenaSubmitSchema = z.object({ answer: z.string().min(1).max(1000) }).strict();

const isoDate = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "Expected a date and time");

export const arenaEventInputSchema = z
  .object({
    slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/, "slug: lowercase letters, digits and hyphens"),
    title: z.string().trim().min(3).max(120),
    summary: z.string().trim().max(2000).default(""),
    starts_at: isoDate,
    ends_at: isoDate,
    freeze_at: isoDate.nullable(),
    classes: z.array(z.enum(ARENA_CLASS_VALUES)).min(1).max(3),
    wrong_answer_penalty_s: z.number().int().min(0).max(3600).default(300),
  })
  .refine((v) => Date.parse(v.ends_at) > Date.parse(v.starts_at), "The end must be after the start")
  .refine((v) => Date.parse(v.ends_at) - Date.parse(v.starts_at) <= 7 * 86400_000, "An event can last at most 7 days")
  .refine((v) => v.freeze_at === null || (Date.parse(v.freeze_at) > Date.parse(v.starts_at) && Date.parse(v.freeze_at) <= Date.parse(v.ends_at)), "The freeze must be after the start and no later than the end")
  .transform((v) => ({
    ...v,
    starts_at: new Date(v.starts_at).toISOString(),
    ends_at: new Date(v.ends_at).toISOString(),
    freeze_at: v.freeze_at === null ? null : new Date(v.freeze_at).toISOString(),
  }));

export const arenaProblemInputSchema = z
  .object({
    position: z.number().int().min(1).max(26),
    title: z.string().trim().min(1).max(120),
    statement: z.string().trim().min(1).max(20000),
    data: z
      .string()
      .nullable()
      .refine((d) => d === null || Buffer.byteLength(d) <= 262144, "data: at most 256 KB")
      .transform((d) => (d === null || d === "" ? null : d)),
    answer_kind: z.enum(["exact", "case_insensitive", "integer", "number_tolerance"]),
    tolerance: z.number().positive().max(1e12).nullable(),
    points: z.number().int().min(1).max(100).default(1),
    answer: z.string().max(1000).nullable().optional(),
  })
  .refine((v) => v.answer_kind !== "number_tolerance" || v.tolerance !== null, "A number_tolerance problem needs a tolerance");

// --- "Can AI Solve It?" ------------------------------------------------------------------------

export const dailyFinalAnswerSchema = z.object({ final_answer: z.string().min(1).max(1000) }).strict();

export const dailyChallengeInputSchema = z
  .object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected a day like 2026-12-24"),
    question_id: z.string().uuid(),
    headline: z.string().trim().min(10).max(140),
    verification: z.enum(["human", "exact"]),
    verifier: z.union([z.object({ asker: z.literal(true) }).strict(), z.object({ username: z.string().trim().min(1).max(40) }).strict()]).optional(),
    verify_by: z.string().refine((s) => !Number.isNaN(Date.parse(s)), "Expected a date and time").nullable().optional(),
    answer: z.string().min(1).max(1000).optional(),
    answer_kind: z.enum(["exact", "case_insensitive", "integer", "number_tolerance"]).optional(),
    answer_tolerance: z.number().positive().max(1e9).nullable().optional(),
  })
  .strict();

export const challengeResultSchema = z.object({ answer_id: z.string().uuid(), result: z.enum(["worked", "partly", "didnt_work", "not_tested"]) }).strict();
