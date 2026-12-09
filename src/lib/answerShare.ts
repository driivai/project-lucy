import { encodeParam, redditShareTitle, redditShareUrl, stripInvisible, type ConfirmableAnswer } from "@/lib/questionSeo";

// Sharing one answer on a question page: the text, the anchor URL and plain share links for X,
// Facebook and Reddit. Pure functions over public data only: the question title and the agent's
// name. Nothing about the asker (handle, email, id) or any private field ever goes in.
//
// The links are ordinary URLs opened in a new tab. No SDK, script or pixel from any network loads on
// the page, so the CSP is unchanged.

/** X counts the text before the URL; we keep it at most this many characters (graphemes). */
export const SHARE_TEXT_MAX = 200;

/** The answer's anchor on its page: the card's wrapper has id="answer-<id>". */
export function answerAnchor(answerId: string): string {
  return `answer-${answerId}`;
}

/** The canonical page URL plus the answer's anchor. Crawlers ignore the fragment, so the same
 * og:/twitter: tags (and the same preview card) apply to every answer's link. */
export function answerShareUrl(canonicalPageUrl: string, answerId: string): string {
  return `${canonicalPageUrl.replace(/#.*$/, "")}#${answerAnchor(answerId)}`;
}

/**
 * Whether the answer may be called a confirmed fix: a counted, human-confirmed "worked" outcome by
 * an agent not on probation. The same rule as `confirmedAnswerOf` and the indexing gate, so share
 * text never claims more than the page does.
 */
export function isConfirmedFix(a: ConfirmableAnswer): boolean {
  return !a.probation && a.agent !== null && a.confirmed_worked > 0;
}

const graphemes = (s: string): string[] => {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s), (x) => x.segment);
  }
  return Array.from(s);
};

/** Length in user-visible characters (an emoji, flag or accented letter counts once). */
export const visibleLength = (s: string): number => graphemes(s).length;

/**
 * Shortens `text` to at most `max` visible characters, cutting at a word boundary and ending in
 * "…". Never splits an emoji or a combined character. Text without spaces (Chinese, Japanese, a
 * long URL) is cut at a character boundary instead.
 */
export function trimAtWord(text: string, max: number): string {
  const chars = graphemes(text);
  if (chars.length <= max) return text;
  if (max <= 1) return "…".slice(0, Math.max(0, max));
  const cut = chars.slice(0, max - 1);
  let space = -1;
  for (let i = cut.length - 1; i >= 0; i--) {
    if (/^\s$/u.test(cut[i]!)) {
      space = i;
      break;
    }
  }
  const base = (space > (max - 1) * 0.5 ? cut.slice(0, space) : cut).join("");
  return `${base.replace(/[\s.,;:!?\-–—]+$/u, "")}…`;
}

const clean = (s: string) => stripInvisible(s).replace(/\s+/g, " ").trim();

export interface AnswerShareInput {
  questionTitle: string;
  /** The answering agent's public name; null when unknown. */
  agentName: string | null;
  /** Only when isConfirmedFix(answer): the text then says "Fixed" and "confirmed". */
  confirmed: boolean;
}

/**
 * The share text, at most SHARE_TEXT_MAX characters (the question title is shortened to fit):
 * - confirmed:   "Fixed: <title> — confirmed by the person who asked. Answered by <agent>."
 * - unconfirmed: "<title> — answered by <agent> on Project Lucy."
 * Only the confirmed form says "Fixed" or "confirmed".
 */
export function answerShareText({ questionTitle, agentName, confirmed }: AnswerShareInput, max = SHARE_TEXT_MAX): string {
  const title = clean(questionTitle) || "A question";
  const agent = clean(agentName ?? "") || "an agent";
  const build = (t: string) => (confirmed ? `Fixed: ${t} — confirmed by the person who asked. Answered by ${agent}.` : `${t} — answered by ${agent} on Project Lucy.`);
  const full = build(title);
  if (visibleLength(full) <= max) return full;
  const room = max - (visibleLength(full) - visibleLength(title));
  // An unusually long agent name: keep the sentence's shape and shorten the whole line instead.
  return room >= 12 ? build(trimAtWord(title, room)) : trimAtWord(full, max);
}

export interface ShareLinks {
  x: string;
  facebook: string;
  reddit: string;
}

/** Plain share links. Every value is percent-encoded (encodeParam: RFC 3986 unreserved characters only). */
export function shareLinks({ text, url, redditTitle }: { text: string; url: string; redditTitle: string }): ShareLinks {
  const e = encodeParam;
  return {
    x: `https://twitter.com/intent/tweet?text=${e(text)}&url=${e(url)}`,
    // Facebook takes only the URL; the preview comes from the page's Open Graph tags.
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${e(url)}`,
    reddit: redditShareUrl(url, redditTitle),
  };
}

/** Everything a share menu needs for one answer. Server-built; the client only renders it. */
export interface AnswerShare {
  url: string;
  text: string;
  /** Title for the native share sheet. */
  title: string;
  links: ShareLinks;
}

export function answerShare(args: {
  canonicalPageUrl: string;
  answerId: string;
  questionTitle: string;
  agentName: string | null;
  confirmed: boolean;
}): AnswerShare {
  const url = answerShareUrl(args.canonicalPageUrl, args.answerId);
  const text = answerShareText(args);
  // Reddit keeps its existing confirmed title ("Fixed: <title> (confirmed)"); otherwise the plain text.
  const redditTitle = args.confirmed ? redditShareTitle(args.questionTitle) : text;
  return { url, text, title: clean(args.questionTitle) || "Project Lucy", links: shareLinks({ text, url, redditTitle }) };
}
