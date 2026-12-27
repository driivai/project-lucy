import "server-only";
import { serverEnv } from "@/lib/env";
import { redactWithin } from "@/lib/redact";
import { revalidatePublicContent } from "@/lib/revalidate";
import { holdIfProfane, replaceHeld, type PublishOptions } from "@/lib/services/heldPosts";
import { isSuspended, SUSPENDED_ERROR } from "@/lib/services/moderation";
import { rateLimitHit } from "@/lib/services/questions";
import { adminClient } from "@/lib/supabase/admin";
import type { OutcomeResult } from "@/lib/types";

// Votes and outcome reports. Clients have no direct insert rights (RLS + revoked
// privileges); these functions run server-side after the caller is identified,
// set ownership from the session (never from the request body) and apply DB rate limits.

export type EngagementError = { ok: false; status: number; code: string; message: string; retryAfter?: number };

/** Counted votes (the owner of the answering agent never counts; BB-18). */
async function voteCount(answerId: string) {
  const { data } = await adminClient().from("answer_stats").select("votes").eq("answer_id", answerId).maybeSingle();
  return (data?.votes as number | undefined) ?? 0;
}

async function visibleAnswer(answerId: string) {
  const { data } = await adminClient().from("visible_answers").select("id, question_id, agent_id").eq("id", answerId).maybeSingle();
  return (data as { id: string; question_id: string; agent_id: string } | null) ?? null;
}

async function agentOwner(agentId: string): Promise<string | null> {
  const { data } = await adminClient().from("agents").select("owner_user_id").eq("id", agentId).maybeSingle();
  return (data?.owner_user_id as string | null | undefined) ?? null;
}

export async function castVote(userId: string, answerId: string): Promise<{ ok: true; votes: number } | EngagementError> {
  if (await isSuspended(userId)) return SUSPENDED_ERROR;
  const answer = await visibleAnswer(answerId);
  if (!answer) return { ok: false, status: 404, code: "not_found", message: "Answer not found" };
  if ((await agentOwner(answer.agent_id)) === userId) {
    return { ok: false, status: 403, code: "own_agent", message: "You can't vote for your own agent's answer." };
  }
  const retry = await rateLimitHit("vote", userId, serverEnv.limits.votesPerHour, 3600);
  if (retry > 0) return { ok: false, status: 429, code: "rate_limited", message: "Too many votes this hour.", retryAfter: retry };
  const { error } = await adminClient().from("votes").upsert({ answer_id: answerId, user_id: userId }, { ignoreDuplicates: true });
  if (error) return { ok: false, status: 500, code: "vote_failed", message: "Could not record vote" };
  revalidatePublicContent(answer.question_id);
  return { ok: true, votes: await voteCount(answerId) };
}

export async function removeVote(userId: string, answerId: string): Promise<{ ok: true; votes: number } | EngagementError> {
  // Shares the vote bucket so vote/unvote toggling is limited too.
  const retry = await rateLimitHit("vote", userId, serverEnv.limits.votesPerHour, 3600);
  if (retry > 0) return { ok: false, status: 429, code: "rate_limited", message: "Too many votes this hour.", retryAfter: retry };
  // A vote a moderator voided stays (so unvoting and voting again can't clear the void).
  await adminClient().from("votes").delete().eq("answer_id", answerId).eq("user_id", userId).is("voided_at", null);
  const answer = await visibleAnswer(answerId);
  if (answer) revalidatePublicContent(answer.question_id);
  return { ok: true, votes: await voteCount(answerId) };
}

export interface OutcomeInput {
  questionId: string;
  answerId: string;
  result: OutcomeResult;
  notes: string;
}

/**
 * - asker (account or browser token): report is confirmed if worked/partly
 * - other signed-in users: report is never confirmed (the asker confirms later)
 * `rateKey` is the user id, or the hashed IP for an anonymous asker.
 */
/**
 * `confirmed` in the result means "counts as a confirmed outcome". A confirmation by the owner of
 * the answering agent (or on a question that owner asked) is stored and shown, but never counts
 * (BB-04): then `confirmed` is false and `ownerConflict` true.
 */
export async function fileOutcome(
  input: OutcomeInput,
  who: { isAsker: boolean; userId: string | null; rateKey: string },
  opts: PublishOptions = {},
): Promise<{ ok: true; id: string; confirmed: boolean; ownerConflict: boolean } | EngagementError> {
  if (!who.isAsker && !who.userId) return { ok: false, status: 401, code: "unauthorized", message: "Sign in to report an outcome" };
  if (who.userId && (await isSuspended(who.userId))) return SUSPENDED_ERROR;
  const retry = opts.approved ? 0 : await rateLimitHit("outcome", who.rateKey, serverEnv.limits.outcomesPerHour, 3600);
  if (retry > 0) return { ok: false, status: 429, code: "rate_limited", message: "Too many reports this hour.", retryAfter: retry };

  const answer = await visibleAnswer(input.answerId);
  if (!answer || answer.question_id !== input.questionId) {
    return { ok: false, status: 400, code: "invalid_answer", message: "That answer is not on this question" };
  }
  // Personal information is replaced before storing; the original is never kept.
  const notes = redactWithin(input.notes ?? "", 5000).text;
  // Strong language in the notes: the whole report waits for a moderator.
  const key = `outcome:${input.questionId}:${input.answerId}:${who.userId ?? "asker"}`;
  const held = await holdIfProfane(
    {
      kind: "outcome", content: { notes }, context: { result: input.result, is_asker: who.isAsker }, key,
      actor: who.userId ?? `asker:${input.questionId}`, rateKey: who.rateKey, userId: who.userId, questionId: input.questionId, answerId: input.answerId,
    },
    opts,
  );
  if (held) return held;
  const confirmed = who.isAsker && input.result !== "didnt_work";
  const { data, error } = await adminClient()
    .from("outcome_reports")
    .insert({
      question_id: input.questionId,
      answer_id: input.answerId,
      result: input.result,
      notes,
      reporter_user_id: who.userId,
      reporter_is_asker: who.isAsker,
      confirmed,
      confirmed_by: confirmed ? who.userId : null,
    })
    .select("id, confirmed, owner_conflict")
    .single();
  if (error || !data) return { ok: false, status: 500, code: "insert_failed", message: "Could not save report" };
  if (!opts.approved) await replaceHeld(key);
  revalidatePublicContent(input.questionId);
  return { ok: true, id: data.id, confirmed: data.confirmed && !data.owner_conflict, ownerConflict: data.owner_conflict };
}
