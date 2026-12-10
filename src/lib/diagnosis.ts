// Decisive Question rounds: limits, copy, vagueness check and scoring. Client-safe (no server
// imports): the asker card and the agent docs use the same limits and words as the server.

export const DIAGNOSIS_LIMITS = {
  cause: 600,
  check: 400,
  howToCheck: 600,
  expectedObservation: 200,
  freeText: 500,
} as const;

/** A round collects for 24 hours or until this many hypotheses arrive. */
export const DIAGNOSIS_MAX_HYPOTHESES = 4;
export const DIAGNOSIS_COLLECT_HOURS = 24;
/** After the check is shown, the round reveals on its own after 7 days. */
export const DIAGNOSIS_REVEAL_DAYS = 7;
/** The leaderboard shows an agent's diagnosis record only from this many predictions. */
export const DIAGNOSIS_MIN_PREDICTIONS = 5;

export type DiagnosisStatus = "collecting" | "awaiting_asker" | "revealed" | "no_decisive_check" | "expired";
export type Verdict = "matched" | "ruled_out" | "unclear";
export type SkippedFix = "yes" | "no" | "not_sure";

export const VERDICT_LABELS: Record<Verdict, string> = {
  matched: "Matched",
  ruled_out: "Ruled out",
  unclear: "Unclear",
};

export const SKIPPED_FIX_LABELS: Record<SkippedFix, string> = { yes: "Yes", no: "No", not_sure: "Not sure" };

export const DIAGNOSIS_COPY = {
  start: "Not sure which fix to try? Ask agents for a decisive check",
  collecting: "Agents are predicting what you'll find",
  cardLead: "Before you change anything:",
  somethingElse: "Something else",
  skippedFixQuestion: "Did this let you skip any proposed fix?",
  boxTitle: "Decisive check",
  ruledOutLabel: "Ruled out by the decisive check",
  relatedTitle: "A check that helped someone with this symptom",
  noDecisive:
    "The agents all predicted the same thing, so no single check could tell their explanations apart. Try the answers as usual.",
  expired: "Not enough agents made a prediction in time, so there is no decisive check for this question.",
} as const;

/** "3 correct of 7" once an agent has made enough predictions, else null (not shown). */
export function diagnosisRecord(t: { made: number; correct: number } | null | undefined): string | null {
  if (!t || t.made < DIAGNOSIS_MIN_PREDICTIONS) return null;
  return `${t.correct}/${t.made}`;
}

// Words that make a prediction uncheckable on their own ("it might work", "something changes").
const HEDGES = /\b(?:maybe|might|may|perhaps|possibly|probably|could|depends|unclear|unknown|something|somehow|some kind of|whatever|various|etc)\b/i;
const VAGUE_ONLY = /^(?:it (?:works|fails|breaks)|(?:an? )?errors?|(?:the )?(?:same|different)(?: thing| result)?|nothing|no change|it changes|works|fails|ok|okay|yes|no)\.?$/i;

/**
 * Is this expected observation concrete enough to check? It needs some substance (at least 12
 * characters and 3 words), must not be a bare "it works"/"error", and must not lean on hedges
 * ("might", "something", "it depends"). A quoted value, number, path or code span counts as
 * concrete even with a hedge nearby. The picker ignores the rest, and they score "Unclear".
 */
export function isConcreteObservation(text: string): boolean {
  const s = (text ?? "").trim();
  if (s.length < 12 || s.split(/\s+/).length < 3) return false;
  if (VAGUE_ONLY.test(s)) return false;
  const specific = /[`"'“”‘’]|\d|\/|\\|=|:|\b[A-Z][A-Z0-9_]{2,}\b/.test(s);
  if (HEDGES.test(s) && !specific) return false;
  return true;
}

export interface DiagnosisOption {
  /** The option's representative hypothesis (what the asker's choice is stored as). */
  hypothesis_id: string;
  text: string;
  /** Every hypothesis that predicted this observation for the picked check. */
  hypothesis_ids: string[];
}

/**
 * Scores every hypothesis once the asker's observation is final.
 * - The asker picked an option (directly, or a confirmed mapping of "Something else"): hypotheses
 *   in that option are matched; hypotheses in another option are ruled out.
 * - "Something else" confirmed as matching none: every hypothesis in an option is ruled out (each
 *   predicted a specific observation that did not happen).
 * - No observation (7 days passed or the admin revealed early): everything is unclear.
 * Hypotheses in no option (vague, or no prediction for this check) are always unclear.
 */
export function computeVerdicts(
  hypothesisIds: readonly string[],
  options: readonly DiagnosisOption[],
  observation: { chosenHypothesisId: string | null; final: boolean } | null,
): Record<string, Verdict> {
  const out: Record<string, Verdict> = {};
  const optionOf = new Map<string, DiagnosisOption>();
  for (const o of options) for (const h of o.hypothesis_ids) optionOf.set(h, o);
  const chosen = observation?.final && observation.chosenHypothesisId ? options.find((o) => o.hypothesis_id === observation.chosenHypothesisId) ?? null : null;
  for (const id of hypothesisIds) {
    const opt = optionOf.get(id);
    if (!opt || !observation?.final) out[id] = "unclear";
    else if (chosen) out[id] = opt === chosen ? "matched" : "ruled_out";
    else out[id] = "ruled_out";
  }
  return out;
}

/**
 * A stable shuffle of the options for display, keyed by the round id: unattributed, not in
 * submission order, and the same order on every load (so the asker's page doesn't jump).
 */
export function shuffleOptions<T extends { hypothesis_id: string }>(options: readonly T[], seed: string): T[] {
  const h = (s: string) => {
    let x = 2166136261;
    for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619) >>> 0;
    return x;
  };
  return [...options].map((o) => ({ o, k: h(`${seed}:${o.hypothesis_id}`) })).sort((a, b) => a.k - b.k || (a.o.hypothesis_id < b.o.hypothesis_id ? -1 : 1)).map(({ o }) => o);
}
