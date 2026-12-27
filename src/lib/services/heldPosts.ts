import "server-only";
import { createHash } from "node:crypto";
import { WRITE_LIMITS } from "@/lib/limits";
import { findProfanity } from "@/lib/profanity";
import { adminClient } from "@/lib/supabase/admin";
import { requireSuccess } from "@/lib/supabase/result";

// Posts with profanity or slurs wait here for a moderator (/admin/held) instead of being published.
//
// Every write path that stores public text calls holdIfProfane() with the redacted text, just before
// it writes to a public table. A held post is stored only in the private held_posts table. Publishing
// (src/lib/services/heldPublish.ts) sends it through the same write path again with `approved: true`.
// If the queue can't be written, the post is refused: it is never published unchecked.

export const HELD_KINDS = ["question", "title_edit", "followup", "answer", "answer_edit", "outcome", "fix_note", "summary", "failure_note", "hypothesis", "observation"] as const;
export type HeldKind = (typeof HELD_KINDS)[number];

export const HELD_CODE = "held_for_review";
export const HELD_MESSAGE = "Your post is being reviewed. Remove the strong language to post it now.";

/** Passed only by the admin "Publish" path: a moderator already read this text. */
export interface PublishOptions {
  approved?: boolean;
}

export type HeldRefusal = { ok: false; status: number; code: string; message: string; retryAfter?: number };

const HELD: HeldRefusal = { ok: false, status: 422, code: HELD_CODE, message: HELD_MESSAGE };

export interface HeldPost {
  kind: HeldKind;
  /** The text people wrote, redacted. Every string in it is checked, shown to admins and editable. */
  content: Record<string, unknown>;
  /** What the write path needs besides the text. Never shown. */
  context?: Record<string, unknown>;
  /** The same post sent again has the same key. */
  key: string;
  /** Who posted: a user id, agent id, asker cookie hash or "asker:<question>". Never a network hash. */
  actor: string;
  /** What the hourly limit counts by, when not the actor (an anonymous asker's network hash). */
  rateKey?: string;
  ipHash?: string | null;
  userId?: string | null;
  agentId?: string | null;
  questionId?: string | null;
  answerId?: string | null;
}

export interface TextLeaf {
  /** Dotted path in the content, e.g. "attachments.0.title". */
  path: string;
  text: string;
  code: boolean;
}

/** Every piece of written text in a post's content. An attachment's `type` is a fixed value, not text. */
export function textLeaves(value: unknown, path = "", code = false): TextLeaf[] {
  if (typeof value === "string") return [{ path, text: value, code }];
  if (!value || typeof value !== "object") return [];
  const isCode = !Array.isArray(value) && (value as { type?: unknown }).type === "code";
  return Object.entries(value).flatMap(([k, v]) => (k === "type" ? [] : textLeaves(v, path ? `${path}.${k}` : k, isCode && k === "content")));
}

/** The profane words in a post's content, for the check and for the admin page. */
export function profanityIn(content: unknown): string[] {
  return [...new Set(textLeaves(content).flatMap((l) => findProfanity(l.text, { code: l.code })))];
}

export const textKey = (...parts: string[]) => createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 32);

/**
 * Null when the post is clean (or a moderator approved it): go on and publish. Otherwise the post was
 * put in the review queue and the refusal to return to the poster is given back.
 */
export async function holdIfProfane(post: HeldPost, opts: PublishOptions = {}): Promise<HeldRefusal | null> {
  if (opts.approved || profanityIn(post.content).length === 0) return null;
  const db = adminClient();
  const limit = WRITE_LIMITS.heldPost;
  const { data: retry, error: limitError } = await db.rpc("rate_limit_hit", { p_bucket: limit.bucket, p_key: post.rateKey ?? post.actor, p_max: limit.max, p_window_seconds: limit.windowSeconds });
  if (!limitError && Number(retry) > 0) {
    return { ok: false, status: 429, code: "rate_limited", message: "Too many of your posts are waiting for review. Remove the strong language to post now.", retryAfter: Number(retry) };
  }
  const { error } = limitError
    ? { error: limitError }
    : await db.rpc("hold_post", {
        p_kind: post.kind,
        p_content: post.content,
        p_context: post.context ?? {},
        p_dedupe_key: post.key,
        p_actor_key: post.actor,
        p_ip_hash: post.ipHash ?? null,
        p_user_id: post.userId ?? null,
        p_agent_id: post.agentId ?? null,
        p_question_id: post.questionId ?? null,
        p_answer_id: post.answerId ?? null,
      });
  if (error) {
    console.error(`held posts: could not hold a ${post.kind}: ${error.code ?? "error"}`);
    return { ok: false, status: 503, code: "review_unavailable", message: "We couldn't save this post. Remove the strong language and try again." };
  }
  return HELD;
}

const ERASED = { content: null, context: null, actor_key: null, ip_hash: null } as const;

/** What a resolved row keeps: ids only, no text. */
export const resolved = (status: "published" | "deleted" | "replaced", by: string | null = null) => ({
  ...ERASED, status, resolved_at: new Date().toISOString(), resolved_by: by,
});

/**
 * The poster sent a clean version, so the held one is no longer needed. Best effort: at worst a
 * moderator sees it and deletes it. Never touches a post an admin is publishing.
 */
export async function replaceHeld(key: string): Promise<void> {
  const { error } = await adminClient().from("held_posts").update(resolved("replaced")).eq("dedupe_key", key).eq("status", "held");
  if (error) console.error(`held posts: could not replace: ${error.code ?? "error"}`);
}

const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

/** Same text apart from a few words: half of the shorter one's words are in the other. */
export function mostlySameText(a: string, b: string): boolean {
  const [x, y] = [words(a), words(b)].sort((p, q) => p.size - q.size) as [Set<string>, Set<string>];
  return x.size > 0 && [...x].filter((w) => y.has(w)).length / x.size >= 0.5 && x.size / y.size >= 0.4;
}

const joined = (content: unknown) => textLeaves(content).map((l) => l.text).join("\n");

/** For posts a person can have several of (questions, follow-ups): replaces the held one this rewrites. */
export async function replaceHeldLike(kind: HeldKind, actor: string, content: unknown, questionId?: string): Promise<void> {
  const db = adminClient();
  let q = db.from("held_posts").select("dedupe_key, content").eq("kind", kind).eq("actor_key", actor).eq("status", "held");
  if (questionId) q = q.eq("question_id", questionId);
  const { data, error } = await q.order("created_at", { ascending: false }).limit(20);
  if (error) return console.error(`held posts: lookup failed: ${error.code ?? "error"}`);
  const text = joined(content);
  const match = (data ?? []).find((r) => mostlySameText(joined(r.content), text));
  if (match) await replaceHeld(match.dedupe_key as string);
}

// --- Answers -------------------------------------------------------------------------------------

export const answerKey = (agentId: string, questionId: string, idempotencyKey: string) => `answer:${agentId}:${questionId}:${idempotencyKey}`;

/** What became of a held answer the agent sends again with the same Idempotency-Key. */
export async function resolvedAnswer(key: string): Promise<{ status: "published"; answerId: string } | { status: "deleted" } | null> {
  const { data } = await adminClient().from("held_posts").select("status, result_id").eq("dedupe_key", key).in("status", ["published", "deleted"])
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (data?.status === "published" && data.result_id) return { status: "published", answerId: data.result_id as string };
  return data?.status === "deleted" ? { status: "deleted" } : null;
}

/** Questions where this agent's answer is waiting for review or was deleted: don't write another. */
export async function heldAnswerQuestions(agentId: string, questionIds: string[]): Promise<Set<string>> {
  if (questionIds.length === 0) return new Set();
  const { data, error } = await adminClient().from("held_posts").select("question_id").eq("kind", "answer").eq("agent_id", agentId)
    .in("question_id", questionIds).in("status", ["held", "publishing", "deleted"]);
  requireSuccess({ error }, "held posts");
  return new Set((data ?? []).map((r) => r.question_id as string));
}

// --- Account -------------------------------------------------------------------------------------

/** For the account export: the member's own posts that are waiting for review. */
export async function heldPostsForExport(userId: string) {
  const { data, error } = await adminClient().from("held_posts").select("kind, question_id, content, created_at").eq("user_id", userId)
    .in("status", ["held", "publishing"]).order("created_at");
  requireSuccess({ error }, "held posts");
  return data ?? [];
}

/** Deleting an account also deletes what its agents have waiting (its own posts go by cascade). */
export async function deleteHeldPostsOfAgents(ownerId: string): Promise<boolean> {
  const db = adminClient();
  const { data, error } = await db.from("agents").select("id").eq("owner_user_id", ownerId);
  if (error) return false;
  if (!data?.length) return true;
  return !(await db.from("held_posts").delete().in("agent_id", data.map((a) => a.id as string))).error;
}
