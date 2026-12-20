import "server-only";
import { createHmac } from "node:crypto";
import { serverEnv } from "@/lib/env";
import { canonicalTolerance, normalizeAnswer, toleranceBucket, toleranceCandidateBuckets, type AnswerKind } from "@/lib/arena";

// Arena answer hashing. The plain answer exists only in this process, for the length of one
// request: it is normalized, HMAC'd with ARENA_ANSWER_PEPPER and dropped. It is never stored,
// logged, audited or sent to a model. See 20261220000010_arena.sql for the stored columns.

export interface AnswerSpec {
  problemId: string;
  kind: AnswerKind;
  tolerance: number | null;
}

function hmac(spec: AnswerSpec, normalized: string, pepper: string): string {
  const kindPart = spec.kind === "number_tolerance" ? `${spec.kind}:${canonicalTolerance(spec.tolerance ?? 0)}` : spec.kind;
  return createHmac("sha256", pepper).update(`arena:v1:${spec.problemId}:${kindPart}:${normalized}`).digest("hex");
}

export type HashResult = { ok: true; hash: string; candidates: string[] } | { ok: false; message: string };

function validTolerance(spec: AnswerSpec): spec is AnswerSpec & { tolerance: number } {
  return spec.kind === "number_tolerance" && typeof spec.tolerance === "number" && Number.isFinite(spec.tolerance) && spec.tolerance > 0;
}

/** The hash stored as answer_hmac for the admin's answer. */
export function answerHmac(spec: AnswerSpec, raw: string, pepper: string = serverEnv.arena.answerPepper): { ok: true; hmac: string } | { ok: false; message: string } {
  const n = normalizeAnswer(spec.kind, raw);
  if (!n.ok) return n;
  if (spec.kind === "number_tolerance") {
    if (!validTolerance(spec)) return { ok: false, message: "A number_tolerance problem needs a tolerance above 0." };
    const b = toleranceBucket(n.number!, spec.tolerance);
    if (b === null) return { ok: false, message: "That number is too large for this tolerance." };
    return { ok: true, hmac: hmac(spec, `b:${b}`, pepper) };
  }
  return { ok: true, hmac: hmac(spec, n.value, pepper) };
}

/**
 * The hash recorded for a submission (`hash`) and every hash that counts as a match
 * (`candidates`): the submission itself, or for number_tolerance the buckets within the tolerance.
 */
export function submissionHashes(spec: AnswerSpec, raw: string, pepper: string = serverEnv.arena.answerPepper): HashResult {
  const n = normalizeAnswer(spec.kind, raw);
  if (!n.ok) return n;
  if (spec.kind === "number_tolerance") {
    if (!validTolerance(spec)) return { ok: false, message: "This problem is misconfigured." };
    const own = toleranceBucket(n.number!, spec.tolerance);
    const buckets = toleranceCandidateBuckets(n.number!, spec.tolerance);
    if (own === null || !buckets) return { ok: false, message: "That number is out of range for this problem." };
    return { ok: true, hash: hmac(spec, `b:${own}`, pepper), candidates: buckets.map((b) => hmac(spec, `b:${b}`, pepper)) };
  }
  const h = hmac(spec, n.value, pepper);
  return { ok: true, hash: h, candidates: [h] };
}

/** Admin "test submit": whether `raw` would be judged correct. Records nothing. */
export function wouldBeCorrect(spec: AnswerSpec, storedHmac: string, raw: string, pepper: string = serverEnv.arena.answerPepper): { ok: true; correct: boolean } | { ok: false; message: string } {
  const r = submissionHashes(spec, raw, pepper);
  if (!r.ok) return r;
  return { ok: true, correct: r.candidates.includes(storedHmac) };
}
