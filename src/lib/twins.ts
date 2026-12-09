import { mergeFindings, redact, type RedactionFinding } from "@/lib/redact";

// Problem Twins: pure helpers shared by the server, the answer page, the ask box and tests.
// Matching and every privacy rule live in SQL (answer_twin_tallies / question_twins in
// supabase/migrations/20261204000010_problem_twins.sql); this file only formats and validates.

/** Per answer, from answer_twin_tallies(): people whose confirmed outcome counts for the current revision. */
export interface TwinTallies {
  confirmed: number;
  worked: number;
  partly: number;
  didnt: number;
  /** Answered 30-day check-ins on those outcomes, and how many said "still working". */
  hold_30_total: number;
  hold_30_fixed: number;
}

export const EMPTY_TALLIES: TwinTallies = { confirmed: 0, worked: 0, partly: 0, didnt: 0, hold_30_total: 0, hold_30_fixed: 0 };

/** "Worked for N of M people" needs M >= 2; the hold rate needs Y >= 2. Below that, show nothing new. */
export const PROOF_MIN_CONFIRMED = 2;
export const HOLD_MIN_ANSWERED = 2;
export const HOLD_CHECKPOINT_DAYS = 30;

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/**
 * The list-page label for a question with counted confirmed outcomes: "Worked for N people", where N
 * is distinct people (answer_twin_tallies) on its best answer. Lists never say "Confirmed fix" or
 * "confirmed by the asker": that is reserved for the question page when the asker's own latest
 * outcome says it worked. With no count to show, just "Worked".
 */
export function workedForLabel(n: number): string {
  return n > 0 ? `Worked for ${people(n)}` : "Worked";
}

/** Per question, the highest "worked" tally among its answers (never sums: one person can try two). */
export function maxWorkedByQuestion(answers: { id: string; question_id: string }[], tallies: Map<string, Pick<TwinTallies, "worked">>): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of answers) {
    const n = tallies.get(a.id)?.worked ?? 0;
    if (n > (out.get(a.question_id) ?? 0)) out.set(a.question_id, n);
  }
  return out;
}

/** The public, anonymous proof lines for one answer (empty when below the thresholds). */
export function proofLines(t: TwinTallies | null | undefined): { worked: string | null; partly: string | null; hold: string | null } {
  if (!t) return { worked: null, partly: null, hold: null };
  const show = t.confirmed >= PROOF_MIN_CONFIRMED;
  return {
    worked: show ? `Worked for ${t.worked} of ${people(t.confirmed)}` : null,
    partly: show && t.partly > 0 ? `Partly worked for ${t.partly}` : null,
    hold:
      t.hold_30_total >= HOLD_MIN_ANSWERED
        ? `${t.hold_30_fixed} of ${t.hold_30_total} still fixed after ${HOLD_CHECKPOINT_DAYS} days`
        : null,
  };
}

export const MATCH_REASONS = ["same_question", "same_fix"] as const;
export type MatchReason = (typeof MATCH_REASONS)[number];
export const MATCH_REASON_LABELS: Record<MatchReason, string> = {
  same_question: "Same question",
  same_fix: "Same fix",
};

export type TwinOutcome = "worked" | "partly" | "didnt_work";
export const TWIN_OUTCOME_LABELS: Record<TwinOutcome, string> = {
  worked: "Worked",
  partly: "Partly",
  didnt_work: "Didn't work",
};

export type Checkin30Status = "still_working" | "partly" | "stopped_working" | "pending";
export const CHECKIN_30_LABELS: Record<Checkin30Status, string> = {
  still_working: "Still fixed at 30 days",
  partly: "Partly fixed at 30 days",
  stopped_working: "Stopped working by 30 days",
  pending: "30-day check-in pending",
};

/** Up to 20 twins per question. */
export const TWINS_LIST_LIMIT = 20;

// ---------------------------------------------------------------------------------------------
// "Your setup" environment tags (asker-stated, optional, display only in this PR)
// ---------------------------------------------------------------------------------------------
export const ENV_TAGS_MAX = 5;
export const ENV_TAG_MAX_LENGTH = 40;
/** The same shape as the question_env_tags check constraint. */
export const ENV_TAG_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._+#/-]*$/u;

/** Lowercase, NFKC, trimmed, inner whitespace collapsed to one space. */
export function normalizeEnvTag(raw: string): string {
  return raw.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

export function isValidEnvTag(tag: string): boolean {
  return tag.length >= 1 && tag.length <= ENV_TAG_MAX_LENGTH && ENV_TAG_RE.test(tag);
}

/**
 * Normalizes, redacts and de-duplicates the asker's tags. A tag in which redaction finds personal
 * information or a secret is dropped (never stored, never echoed) and reported in `findings`.
 * Other invalid tags are an error for the caller to reject; more than 5 is an error too.
 */
export function prepareEnvTags(raw: readonly string[] | null | undefined):
  | { ok: true; tags: string[]; findings: RedactionFinding[] }
  | { ok: false; message: string } {
  const out: string[] = [];
  const findings: RedactionFinding[] = [];
  for (const r of raw ?? []) {
    const tag = normalizeEnvTag(r);
    if (!tag) continue;
    // Redaction first, so a tag with personal information is dropped rather than echoed in an error.
    const red = redact(tag);
    if (red.findings.length > 0) {
      findings.push(...red.findings);
      continue;
    }
    if (!isValidEnvTag(tag)) {
      return { ok: false, message: `Setup tags are 1-${ENV_TAG_MAX_LENGTH} letters, numbers, spaces or . _ + # / -` };
    }
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > ENV_TAGS_MAX) return { ok: false, message: `At most ${ENV_TAGS_MAX} setup tags` };
  return { ok: true, tags: out, findings: mergeFindings(findings) };
}
