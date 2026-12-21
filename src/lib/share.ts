import { isPrivatePath } from "@/lib/privatePaths";
import { canonicalUrl } from "@/lib/seo";
import { UTM_CAMPAIGN, UTM_MEDIUM, type ShareSource } from "@/lib/shareUtm";

// The one place share links are built. Pure and client-safe: pages build a PageShare on the
// server and <ShareBar> (or the per-answer ShareMenu) only renders it.
//
// Rules:
// - A shared URL is always built from the page's canonical URL: never from the current request, so
//   no query string (an asker's manage token, an OAuth code, a filter) and no unexpected fragment
//   can ride along. The only fragment kept is a plain anchor such as #answer-<id>.
// - Private paths (src/lib/privatePaths.ts: manage, admin, account, sign-in, token and callback
//   pages) are never shared: pageShare returns null and shareLinks refuses them.
// - Each network's link carries our campaign tags (utm_source=<network>&utm_medium=social&
//   utm_campaign=share) so analytics can attribute the visit. The page's canonical tag stays
//   without them. "Copy link" and the native share sheet use the plain canonical URL.
// - Links are ordinary URLs opened in a new tab: no SDK, script, pixel or iframe from any network.

export { SHARE_SOURCES, type ShareSource } from "@/lib/shareUtm";

/**
 * encodeURIComponent plus the five characters it leaves alone (! ' ( ) *), so a share-link value
 * carries no character with any meaning in a URL or an HTML attribute (RFC 3986 unreserved only).
 */
export function encodeParam(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

const ANCHOR = /^#[A-Za-z0-9_-]{1,120}$/;

/**
 * The URL as it may be shared: http(s) only, no query string, a fragment only when it is a plain
 * anchor, and never a private path. Null when it can't be shared.
 */
export function cleanShareUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password) return null;
  if (isPrivatePath(u.pathname)) return null;
  const hash = ANCHOR.test(u.hash) ? u.hash : "";
  return `${u.origin}${u.pathname}${hash}`;
}

/** The clean URL plus our campaign tags for one network (before any anchor). */
export function withUtm(url: string, source: ShareSource): string {
  const clean = cleanShareUrl(url);
  if (!clean) throw new Error("Refusing to share a private or invalid URL");
  const hashAt = clean.indexOf("#");
  const base = hashAt === -1 ? clean : clean.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : clean.slice(hashAt);
  return `${base}?utm_source=${source}&utm_medium=${UTM_MEDIUM}&utm_campaign=${UTM_CAMPAIGN}${hash}`;
}

export interface ShareLinks {
  x: string;
  facebook: string;
  linkedin: string;
  reddit: string;
}

/**
 * Plain share links for one URL. `text` is the post text (X); `title` is the Reddit post title.
 * Facebook and LinkedIn take only the URL: their preview comes from the page's Open Graph tags.
 * Every value is percent-encoded with encodeParam. Throws for a private or invalid URL.
 */
export function shareLinks({ url, text, title }: { url: string; text: string; title: string }): ShareLinks {
  const e = encodeParam;
  const tagged = (s: ShareSource) => e(withUtm(url, s));
  return {
    x: `https://x.com/intent/post?text=${e(text)}&url=${tagged("x")}`,
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${tagged("facebook")}`,
    linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${tagged("linkedin")}`,
    reddit: `https://www.reddit.com/submit?url=${tagged("reddit")}&title=${e(title)}`,
  };
}

/** Instagram has no web link-share: we hand over an image instead (see <ShareBar>). */
export interface InstagramShare {
  /** Same-origin path of the portrait (1080×1350) PNG. */
  card: string;
  /** File name for the download or the share sheet. */
  filename: string;
  /** The canonical URL with utm_source=instagram (the share sheet's url). */
  url: string;
}

/** Everything a share bar needs for one page or answer. Built on the server; the client renders it. */
export interface PageShare {
  /** The canonical URL (plus an anchor, if any): Copy link and the native share sheet. */
  url: string;
  /** The post text (X and the native share sheet). */
  text: string;
  /** Title for the native share sheet and the Reddit post. */
  title: string;
  links: ShareLinks;
  instagram: InstagramShare | null;
}

const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "card";

/**
 * A page's share data, from its path (any query or fragment on it is dropped; pass an anchor
 * separately). Null for a private path: such pages never get a share bar.
 */
export function pageShare(opts: {
  path: string;
  /** Plain anchor without "#", e.g. "answer-<id>". */
  anchor?: string | null;
  text: string;
  title: string;
  /** Reddit post title, when it differs from `title`. */
  redditTitle?: string;
  /** Same-origin path of the page's portrait card, for Instagram. */
  card?: string | null;
  siteUrl?: string;
}): PageShare | null {
  const canonical = canonicalUrl(opts.path, opts.siteUrl);
  const withAnchor = opts.anchor ? `${canonical}#${opts.anchor}` : canonical;
  const url = cleanShareUrl(withAnchor);
  if (!url) return null;
  const card = opts.card && opts.card.startsWith("/") && !opts.card.startsWith("//") ? opts.card : null;
  return {
    url,
    text: opts.text,
    title: opts.title,
    links: shareLinks({ url, text: opts.text, title: opts.redditTitle ?? opts.title }),
    instagram: card ? { card, filename: `project-lucy-${slug(new URL(url).pathname)}.png`, url: withUtm(url, "instagram") } : null,
  };
}

// ---------------------------------------------------------------------------
// Share text helpers
// ---------------------------------------------------------------------------

/** X counts the text before the URL; we keep it at most this many characters (graphemes). */
export const SHARE_TEXT_MAX = 200;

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
