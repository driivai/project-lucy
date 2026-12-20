// Short titles. New questions have a separate short title (8-90 characters) and the full question in
// the body. Older questions were asked with one line of up to 200 characters, often the whole
// question; for those a display title is derived here. A title is never cut in the middle of a
// sentence: it is the whole title, or its whole first sentence.

export const SHORT_TITLE_MIN = 8;
export const SHORT_TITLE_MAX = 90;
export const SHORT_TITLE_HINT = `A short title, ${SHORT_TITLE_MIN}–${SHORT_TITLE_MAX} characters. Put the full question in the details.`;

// Control, zero-width and bidi-override characters.
const INVISIBLE = /[\x00-\x08\x0b-\x1f\x7f​-‏‪-‮⁦-⁩﻿]/g;
const ABBREVIATIONS = /^(?:e\.g|i\.e|etc|vs|approx|cf|mr|mrs|ms|dr|no|fig|eq|v\d+(?:\.\d+)*)$/i;

/** One line, invisible characters removed, whitespace collapsed. */
export function oneLine(s: string): string {
  return (s ?? "").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
}

/**
 * The first complete sentence of `text`, or null when the text is a single sentence (or none).
 * A sentence ends at . ! ? (one or more) after a word character and before whitespace and an
 * uppercase letter, a quote or a bracket; "e.g.", version numbers ("node 20.1") and file names
 * ("main.py") never end one.
 */
export function firstOfSeveralSentences(text: string): string | null {
  const t = oneLine(text);
  for (const m of t.matchAll(/(?<=[\p{L}\p{N})\]"'’`])[.!?]+(?=\s+[\p{Lu}"'(\[`])/gu)) {
    const word = t.slice(0, m.index).split(/\s/).pop() ?? "";
    if (ABBREVIATIONS.test(word.replace(/[.]$/, ""))) continue;
    const sentence = t.slice(0, m.index + m[0].length).trim();
    if (sentence.length >= SHORT_TITLE_MIN && sentence.length < t.length) return sentence;
  }
  return null;
}

/**
 * The title to show. A title that fits (<= 90 characters) is shown as is. A longer one is an older
 * one-line question: its first sentence when it has several, else the whole title (a single long
 * sentence is never cut). The full original text stays on the page (see `titleNeedsFullText`).
 */
export function displayTitle(title: string): string {
  const t = oneLine(title);
  if (t.length <= SHORT_TITLE_MAX) return t;
  return firstOfSeveralSentences(t) ?? t;
}

/** True when the display title is shorter than the stored title, so the page must also show the full text. */
export function titleNeedsFullText(title: string): boolean {
  return displayTitle(title) !== oneLine(title);
}

/** Whether a new or edited title is acceptable: 8-90 characters on one line. */
export function validShortTitle(title: string): boolean {
  const t = oneLine(title);
  return t.length >= SHORT_TITLE_MIN && t.length <= SHORT_TITLE_MAX;
}

/** The old one-line limit: older questions were stored with at most this many title characters. */
export const LEGACY_TITLE_MAX = 200;

/**
 * True for an older one-line question that was cut at the old 200-character limit when it was
 * asked: a full-length title, no details, ending mid-sentence. The rest of its text was never
 * stored, so the page marks the cut ("…") instead of ending on a half word.
 */
export function legacyTitleWasCut(title: string, body: string | null | undefined): boolean {
  const t = oneLine(title);
  return t.length >= LEGACY_TITLE_MAX && !(body ?? "").trim() && !/[.!?…)"'”’\]]$/.test(t);
}

