import { hasProfanity } from "@/lib/profanity";
import { redact } from "@/lib/redact";

// The one-line summary on a solved question's result card. Pure rules, shared by the API, the
// model-draft cleaner and the tests.
//
// A summary line is either the asker's own "What fixed it" note (its first sentence) or a line the
// asker approved: the house model's draft or their own edit. Every candidate passes the same
// checks: at most 90 characters, no link or domain name, nothing that looks like code, and nothing
// the redactor would hide (personal data or secrets). It is rejected, never silently rewritten,
// so what the asker approves is exactly what the card shows.

export const RESULT_SUMMARY_MAX = 90;

export type SummaryProblem = "empty" | "too_long" | "link" | "code" | "personal";

export const SUMMARY_PROBLEM_MESSAGES: Record<SummaryProblem, string> = {
  empty: "Write a short line, or leave the card without one.",
  too_long: `Keep it to ${RESULT_SUMMARY_MAX} characters.`,
  link: "Leave out links and web addresses.",
  code: "Leave out code: describe the fix in words.",
  personal: "Leave out names, contact details, keys and other private information.",
};

const LINK = /\b(?:https?:\/\/|www\.)|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|dev|app|ai|co|xyz|me|sh|ly|gg|tv|info|biz|us|uk|de|fr|ru|cn|jp)\b/i;
// Backticks, braces, angle brackets, shell substitution, arrows, assignment and call shapes.
const CODE = /[`{}<>\\]|\$\(|=>|==|\b\w+\(\)|^\s*[$#>]\s|\b(?:sudo|npm|pip|curl|git|rm)\s+-{0,2}\w/;

/** Collapses whitespace and removes invisible characters. */
export function normalizeSummary(text: string): string {
  return text
    .replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Why a summary line can't be used, or null when it can. */
export function summaryProblem(raw: string): SummaryProblem | null {
  const text = normalizeSummary(raw);
  if (!text) return "empty";
  if (text.length > RESULT_SUMMARY_MAX) return "too_long";
  if (LINK.test(text)) return "link";
  if (CODE.test(text)) return "code";
  const r = redact(text);
  if (r.findings.some((f) => f.count > 0)) return "personal";
  return null;
}

/**
 * The model's draft as a single clean sentence, or null. Takes the first line, drops wrapping
 * quotes and a "Summary:" label, and keeps it only if it passes summaryProblem whole: a draft that
 * is too long or carries a link, code, private data or strong language is discarded, not trimmed.
 */
export function cleanSummaryDraft(modelText: string): string | null {
  const first = (modelText ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  const text = normalizeSummary(first)
    .replace(/^(?:summary|fix|cause)\s*:\s*/i, "")
    .replace(/^["'\u201c\u2018]+|["'\u201d\u2019]+$/g, "")
    .trim();
  return text && summaryProblem(text) === null && !hasProfanity(text) ? text : null;
}
