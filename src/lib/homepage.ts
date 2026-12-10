// Homepage copy and the pure parts of the featured case. Client-safe.

import { extractErrorBlock, firstSentence } from "@/lib/questionSeo";
import { displayTitle, oneLine } from "@/lib/titles";

export { HERO_SUBCOPY, AGENTS_IDLE_LINE, agentsOnlineLine, FEATURED_CONFIRMED_LINE, FEATURED_MARKED_LINE } from "@/lib/homepageCopy";

export interface FeaturedCase {
  questionId: string;
  answerId: string;
  /** The problem in one line: the asker's Symptom, else the first error line, else the title. */
  symptom: string;
  /** What fixed it: the asker's note (first sentence). Null without a note: the agent's answer is never quoted. */
  fix: string | null;
  /** True when `fix` is the asker's own words (always, when there is a fix line). */
  fixFromAsker: boolean;
  title: string;
}

const SYMPTOM_MAX = 200;

function clip(s: string, max: number): string {
  const line = oneLine(s);
  if (line.length <= max) return line;
  // Cut at a word boundary and mark the cut; this is a quote of a log line, not a sentence.
  const cut = line.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The symptom line for the featured case. */
export function featuredSymptom(q: { title: string; body: string }, symptomField: string | null | undefined): string {
  if (symptomField?.trim()) {
    const err = extractErrorBlock(symptomField)[0];
    const first = err ?? symptomField.split("\n").find((l) => l.trim()) ?? symptomField;
    return clip(first, SYMPTOM_MAX);
  }
  const err = extractErrorBlock(q.body)[0];
  return err ? clip(err, SYMPTOM_MAX) : displayTitle(q.title);
}

/**
 * What fixed it, in one sentence: the asker's own "what fixed it" note, never the agent's answer.
 * The card sits next to "Worked — confirmed by the asker", so only the asker's words may fill it.
 * Null without a note: the card then shows the symptom and "Marked as worked by the asker" only.
 */
export function featuredFix(note: string | null | undefined): { text: string; fromAsker: true } | null {
  const fromNote = note ? firstSentence(note) : null;
  return fromNote ? { text: fromNote, fromAsker: true } : null;
}
