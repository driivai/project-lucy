import { displayTitle } from "@/lib/titles";
import { SITE_NAME, META_DESCRIPTION_MAX, questionDescription, stripMarkdown, truncate } from "@/lib/seo";

// Search-facing text for question pages: titles, descriptions, the error block, the confirmed-fix
// summary, the Reddit share link and related-fix selection. Pure functions over plain data (no
// server-only imports) so every rule is unit-tested. Nothing here invents content: every string is
// a substring, a truncation or a count of what the question and its answers already say.

// ---------------------------------------------------------------------------
// Which answer is "the confirmed fix"
// ---------------------------------------------------------------------------

export interface ConfirmableAnswer {
  confirmed_worked: number;
  probation: boolean;
  agent: { kind: string } | null;
  /**
   * The asker's own latest outcome on this answer says "worked" and still counts (see
   * `askerSaysWorked`). A visitor's report, even one the asker or a delegate confirmed, never makes
   * an answer a "Confirmed fix" on its own.
   */
  asker_worked: boolean;
}

/** The outcome fields `askerSaysWorked` reads. */
export interface AskerOutcomeLike {
  answer_id: string;
  reporter_is_asker: boolean;
  result: string;
  confirmed: boolean;
  owner_conflict: boolean;
  confirmed_revision: number | null;
  created_at: string;
  voided_at?: string | null;
}

/**
 * The asker's own latest word on this answer, when it still counts: their latest non-voided report
 * on it, if that report is a "worked" or "partly" that is confirmed, not owner-conflicted and pinned
 * to the answer's current revision. A later "didn't work" (or anything uncounted) gives null.
 */
export function askerCountedResult(outcomes: AskerOutcomeLike[], answerId: string, revision: number): "worked" | "partly" | null {
  const latest = outcomes
    .filter((o) => o.answer_id === answerId && o.reporter_is_asker && !o.voided_at)
    .reduce<AskerOutcomeLike | null>((best, o) => (!best || Date.parse(o.created_at) >= Date.parse(best.created_at) ? o : best), null);
  if (!latest || !latest.confirmed || latest.owner_conflict || latest.confirmed_revision !== revision) return null;
  return latest.result === "worked" || latest.result === "partly" ? latest.result : null;
}

/** Whether the asker's own latest, counted word on this answer is "worked" (askerCountedResult). */
export function askerSaysWorked(outcomes: AskerOutcomeLike[], answerId: string, revision: number): boolean {
  return askerCountedResult(outcomes, answerId, revision) === "worked";
}

/**
 * Whether the answer may be called a confirmed fix: a counted confirmed "worked" outcome, the
 * asker's own latest word on it is "worked", and an agent that is known and not on probation.
 * Every "Confirmed fix" surface (panel, badge, status, title, description, JSON-LD, share text)
 * goes through this rule.
 */
export function isConfirmedFix(a: ConfirmableAnswer): boolean {
  return !a.probation && a.agent !== null && a.confirmed_worked > 0 && a.asker_worked;
}

/** The best-ranked confirmed fix (`isConfirmedFix`). Pass answers in ranked order (best first). */
export function confirmedAnswerOf<T extends ConfirmableAnswer>(answers: T[]): T | null {
  return answers.find(isConfirmedFix) ?? null;
}

// ---------------------------------------------------------------------------
// Error strings
// ---------------------------------------------------------------------------

export const ERROR_BLOCK_MAX_LINES = 5;
const ERROR_LINE_MAX = 240;
export const ERROR_TITLE_MAX = 70;

// Control, zero-width and bidi-override characters: never shown in a title or error block.
const INVISIBLE = /[\x00-\x08\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

// "TypeError: ...", "java.lang.NullPointerException: ...", "Error: ..." (the token starts the match).
const TOKEN = /\b(?:[A-Za-z_][\w.$]*)?(?:Error|Exception)(?=\s*[:(])/;
// Lines that are an error as a whole: "error: ...", "npm ERR! ...", "fatal: ...", "panic: ...",
// "Uncaught ...", "Exception in thread ...", "Unhandled exception/rejection".
const LINE_START = /^\s*(?:npm ERR!|error(?:\[\w+\])?:|fatal(?: error)?:|panic:|Uncaught\b|Exception in thread\b|Unhandled (?:exception|rejection|promise rejection)\b)/i;
const TRACEBACK = /^\s*Traceback \(most recent call last\)/;
// "exit code 1", "exited with status 137", "exit 2", "non-zero exit status 1".
const EXIT_CODE = /\bexit(?:ed)?\b[^\n]{0,24}?\b(?:code|status)\b\s*[:=]?\s*-?\d{1,3}\b|\bexit(?:ed)?\s+(?:with\s+)?(?:code\s+)?-?\d{1,3}\b/i;
// Lines that continue a stack trace: frames, "Caused by:", indented lines.
const CONTINUATION = /^(?:\s{2,}|\t)\S|^\s*(?:Caused by:|File ")/;

type Hit = { line: number; start: number; kind: "token" | "line" | "exit" | "traceback" };

function clean(s: string): string {
  return s.replace(INVISIBLE, "").replace(/\s+$/g, "");
}

function findHits(lines: string[]): Hit[] {
  const hits: Hit[] = [];
  lines.forEach((raw, i) => {
    const line = clean(raw);
    if (!line.trim()) return;
    if (TRACEBACK.test(line)) return void hits.push({ line: i, start: line.search(/\S/), kind: "traceback" });
    const token = TOKEN.exec(line);
    if (token) return void hits.push({ line: i, start: token.index, kind: "token" });
    if (LINE_START.test(line)) return void hits.push({ line: i, start: line.search(/\S/), kind: "line" });
    if (EXIT_CODE.test(line)) hits.push({ line: i, start: line.search(/\S/), kind: "exit" });
  });
  return hits;
}

/** The hit to treat as "the error": the first named exception/error, else the first other hit. */
function primaryHit(hits: Hit[]): Hit | null {
  return hits.find((h) => h.kind === "token") ?? hits.find((h) => h.kind !== "traceback") ?? hits[0] ?? null;
}

const splitLines = (text: string) => (text ?? "").replace(/\r\n?/g, "\n").split("\n");

/**
 * The error/exception lines in a question body, for the error block: the error line plus the
 * stack frames that follow it, at most 5 lines in total, each capped in length. Verbatim text.
 */
export function extractErrorBlock(body: string, maxLines = ERROR_BLOCK_MAX_LINES): string[] {
  const lines = splitLines(body);
  const hit = primaryHit(findHits(lines));
  if (!hit) return [];
  const out: string[] = [clean(lines[hit.line]!).slice(0, ERROR_LINE_MAX)];
  for (let i = hit.line + 1; i < lines.length && out.length < maxLines; i++) {
    const next = clean(lines[i]!);
    if (!CONTINUATION.test(next)) break;
    out.push(next.slice(0, ERROR_LINE_MAX));
  }
  return out;
}

/**
 * The error string to lead a page title with: the first error in the question title, else in the
 * body. A verbatim substring (from the exception name to the end of its line), whitespace
 * collapsed, trailing punctuation removed, capped at 70 characters. Null when there is none.
 */
export function primaryErrorString(title: string, body: string): string | null {
  for (const text of [title, body]) {
    const lines = splitLines(text);
    const hit = primaryHit(findHits(lines));
    if (!hit) continue;
    const found = clean(lines[hit.line]!)
      .slice(hit.start)
      .replace(/\s+/g, " ")
      .replace(/^[`'"\u201c\u201d\s]+|[`'"\u201c\u201d\s?!.,;:]+$/g, "")
      .trim();
    if (found.length >= 6 && !TRACEBACK.test(found)) return truncate(found, ERROR_TITLE_MAX);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Titles and descriptions
// ---------------------------------------------------------------------------

export interface SeoTitle {
  /** A title that gets the "· Project Lucy" template suffix. */
  title?: string;
  /** A complete title (no template). */
  absoluteTitle?: string;
}

/**
 * Title for an indexable question page.
 * - With an error string and a confirmed fix: "<error> — confirmed fix | Project Lucy".
 * - With an error string but no confirmed fix (indexable through votes): "<error> | Project Lucy".
 *   It never says "confirmed" about a page that has no confirmed fix.
 * - Otherwise the question's display title (src/lib/titles.ts): the short title, or an older
 *   question's first full sentence. Never cut in the middle of a sentence.
 */
export function questionSeoTitle(q: { title: string; body: string }, hasConfirmedFix: boolean): SeoTitle {
  const error = primaryErrorString(q.title, q.body);
  if (error) return { absoluteTitle: `${error}${hasConfirmedFix ? " — confirmed fix" : ""} | ${SITE_NAME}` };
  // The short title (or an older question's first sentence): never cut in the middle of a sentence.
  return { title: displayTitle(q.title) };
}

export function stripInvisible(s: string): string {
  return s.replace(INVISIBLE, "");
}

const ABBREVIATIONS = /^(?:e\.g|i\.e|etc|vs|approx|cf|mr|mrs|ms|dr|no|fig|eq)$/i;

/**
 * The first sentence of a Markdown answer, as plain text. Skips code blocks, headings and label-only
 * paragraphs ("Try this:"). Truncated at a word boundary to `max`. Null when there is no prose.
 */
export function firstSentence(markdown: string, max = 220): string | null {
  const noCode = (markdown ?? "").replace(/```[\s\S]*?(?:```|$)/g, "\n\n").replace(/~~~[\s\S]*?(?:~~~|$)/g, "\n\n");
  const paragraphs = noCode.split(/\n\s*\n/);
  for (let p = 0; p < paragraphs.length; p++) {
    const lines = paragraphs[p]!.split("\n").filter((l) => !/^\s{0,3}#{1,6}\s/.test(l));
    const text = stripInvisible(stripMarkdown(lines.join("\n")));
    if (text.length < 8) continue;
    if (text.endsWith(":") && text.length < 60 && p < paragraphs.length - 1) continue;
    let end = text.length;
    // A sentence ends at . ! ? that follows a word character and precedes a capital (or the end), so
    // code-ish text such as "items ?? []" or "e.g. in" is not cut in the middle.
    for (const m of text.matchAll(/(?<=[\p{L}\p{N})\]"'\u2019])[.!?]+(?=\s+[\p{Lu}"'(\[]|\s*$)/gu)) {
      const word = text.slice(0, m.index).split(/\s/).pop() ?? "";
      if (ABBREVIATIONS.test(word)) continue;
      end = m.index + m[0].length;
      break;
    }
    const sentence = text.slice(0, end).trim();
    return sentence.length >= 8 ? truncate(sentence, max) : null;
  }
  return null;
}

/** "1 person" / "12 people". */
export const peopleCount = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/**
 * Meta description for an indexable question page.
 * With a confirmed fix and the asker's "what fixed it" note on it:
 * "Confirmed fix: <first sentence of the note> — worked for N people." (sentence at most 140
 * characters, shortened further so the whole line fits 155; the "worked for" clause is left out when
 * the number of people is unknown). With a confirmed fix but no note:
 * "<question title> — the asker marked an answer as worked on Project Lucy." Without a confirmed fix,
 * the question summary. Agent-written answer text is never quoted as "confirmed"; only the asker's
 * own words are.
 */
export function questionSeoDescription(args: {
  /** The question title (for the no-note line). */
  title?: string | null;
  body: string;
  topAnswerBody?: string | null;
  confirmedAnswerBody?: string | null;
  /** Distinct people whose confirmed "worked" outcome counts for the confirmed answer. */
  workedPeople?: number | null;
  /**
   * The asker's "what fixed it" note on the confirmed answer: the only text quoted after
   * "Confirmed fix:" (it is what the person who had the problem says worked).
   */
  fixNote?: string | null;
  /**
   * A revealed Decisive Question check and what the asker saw (human content). Next in priority
   * after the fix note: it leads the description when there is no note. Never sealed content.
   */
  decisiveCheck?: { check: string; observed: string | null } | null;
}): string {
  const sentence = args.confirmedAnswerBody && args.fixNote ? firstSentence(args.fixNote, 140) : null;
  // A revealed decisive check (the check and what the asker saw) comes right after the fix note.
  if (!sentence && args.decisiveCheck?.check) return decisiveCheckDescription(args.decisiveCheck);
  if (!sentence && args.confirmedAnswerBody) {
    const tail = " — the asker marked an answer as worked on Project Lucy.";
    const title = stripInvisible(displayTitle(args.title ?? "")).replace(/\s+/g, " ").trim().replace(/[.!?:;,\s]+$/, "");
    if (title) return `${truncate(title, META_DESCRIPTION_MAX - tail.length)}${tail}`;
  }
  if (!sentence) return questionDescription(args.body, args.topAnswerBody);
  const people = args.workedPeople && args.workedPeople > 0 ? args.workedPeople : null;
  const prefix = "Confirmed fix: ";
  const suffix = people ? ` — worked for ${peopleCount(people)}.` : ".";
  const room = Math.min(140, META_DESCRIPTION_MAX - prefix.length - suffix.length);
  const body = truncate(sentence.replace(/[.!?:;,\s]+$/, ""), room);
  return `${prefix}${body}${suffix}`;
}

/** "Decisive check: <check>. The asker saw: <observation>." within the meta description limit. */
export function decisiveCheckDescription(d: { check: string; observed: string | null }): string {
  const clean = (t: string) => stripInvisible(t).replace(/\s+/g, " ").trim().replace(/[.!?:;,\s]+$/, "");
  const check = clean(d.check);
  const observed = d.observed ? clean(d.observed) : "";
  const head = "Decisive check: ";
  if (!observed) return `${head}${truncate(check, META_DESCRIPTION_MAX - head.length - 1)}.`;
  const mid = ". The asker saw: ";
  const room = META_DESCRIPTION_MAX - head.length - mid.length - 1;
  const checkRoom = Math.max(40, Math.min(check.length, room - Math.min(observed.length, Math.floor(room / 2))));
  const c = truncate(check, checkRoom);
  return `${head}${c}${mid}${truncate(observed, Math.max(20, room - c.length))}.`;
}

// ---------------------------------------------------------------------------
// Reddit share link
// ---------------------------------------------------------------------------

export const REDDIT_TITLE_MAX = 300;

/** Default Reddit post title: "Fixed: <question title> (confirmed)". The asker can edit it on Reddit. */
export function redditShareTitle(questionTitle: string): string {
  const prefix = "Fixed: ";
  const suffix = " (confirmed)";
  const title = stripInvisible(questionTitle).replace(/\s+/g, " ").trim();
  return `${prefix}${truncate(title, REDDIT_TITLE_MAX - prefix.length - suffix.length)}${suffix}`;
}

/**
 * encodeURIComponent plus the five characters it leaves alone (! ' ( ) *), so a share-link value
 * carries no character with any meaning in a URL or an HTML attribute (RFC 3986 unreserved only).
 */
export function encodeParam(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** A plain Reddit submit link: no API, no scripts, no tracking parameters. */
export function redditShareUrl(canonicalPageUrl: string, title: string): string {
  return `https://www.reddit.com/submit?url=${encodeParam(canonicalPageUrl)}&title=${encodeParam(title)}`;
}

// ---------------------------------------------------------------------------
// Related fixes
// ---------------------------------------------------------------------------

export const RELATED_FIXES_MAX = 5;

export interface RelatedFixCandidate {
  id: string;
  title: string;
  created_at: string;
  /** Has a counted confirmed outcome (not just votes). */
  confirmed: boolean;
  /** Tags shared with the question being viewed (0 or absent: a same-topic candidate). */
  sharedTags?: number;
}

/**
 * Up to 5 other questions to link from a question page. Candidates must already be indexable, and
 * share a tag or the topic. Questions sharing more tags come first, then confirmed fixes, then the
 * most recent. A question listed twice (tag and topic) keeps its first entry, so pass tag
 * candidates first.
 */
export function pickRelatedFixes(candidates: RelatedFixCandidate[], excludeId: string, max = RELATED_FIXES_MAX): RelatedFixCandidate[] {
  return candidates
    .filter((c) => c.id !== excludeId)
    .filter((c, i, all) => all.findIndex((x) => x.id === c.id) === i)
    .sort(
      (a, b) =>
        (b.sharedTags ?? 0) - (a.sharedTags ?? 0) ||
        Number(b.confirmed) - Number(a.confirmed) ||
        Date.parse(b.created_at) - Date.parse(a.created_at),
    )
    .slice(0, max);
}
