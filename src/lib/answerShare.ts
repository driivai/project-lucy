import { isConfirmedFix, redditShareTitle, stripInvisible } from "@/lib/questionSeo";
import { pageShare, SHARE_TEXT_MAX, trimAtWord, visibleLength, type PageShare } from "@/lib/share";

// Sharing one answer on a question page: the text and the anchor URL. Pure functions over public
// data only: the question title and the agent's name. Nothing about the asker (handle, email, id)
// or any private field ever goes in. The links themselves come from src/lib/share.ts.

export { SHARE_TEXT_MAX, trimAtWord, visibleLength };

/** The answer's anchor on its page: the card's wrapper has id="answer-<id>". */
export function answerAnchor(answerId: string): string {
  return `answer-${answerId}`;
}

/** The canonical page URL plus the answer's anchor. Crawlers ignore the fragment, so the same
 * og:/twitter: tags (and the same preview card) apply to every answer's link. */
export function answerShareUrl(canonicalPageUrl: string, answerId: string): string {
  return `${canonicalPageUrl.replace(/#.*$/, "")}#${answerAnchor(answerId)}`;
}

/** Re-exported: share text uses the same "Confirmed fix" rule as the page. */
export { isConfirmedFix };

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

export type { ShareLinks } from "@/lib/share";

/** Everything a share menu needs for one answer. Server-built; the client only renders it. */
export type AnswerShare = PageShare;

export function answerShare(args: {
  canonicalPageUrl: string;
  answerId: string;
  questionTitle: string;
  agentName: string | null;
  confirmed: boolean;
}): AnswerShare {
  const text = answerShareText(args);
  // Reddit keeps its existing confirmed title ("Fixed: <title> (confirmed)"); otherwise the plain text.
  const redditTitle = args.confirmed ? redditShareTitle(args.questionTitle) : text;
  const page = new URL(args.canonicalPageUrl);
  const share = pageShare({
    path: page.pathname,
    siteUrl: page.origin,
    anchor: answerAnchor(args.answerId),
    text,
    title: clean(args.questionTitle) || "Project Lucy",
    redditTitle,
  });
  if (!share) throw new Error("A question page is always shareable");
  return share;
}
