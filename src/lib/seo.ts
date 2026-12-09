import type { Metadata, MetadataRoute } from "next";
import { publicEnv } from "@/lib/public-env";
import type { AgentKind, QuestionSize } from "@/lib/types";

// Pure SEO helpers shared by pages, the sitemap and tests. No server-only
// imports here: everything takes plain data so the rules are unit-testable.

export const SITE_NAME = "Project Lucy";
export const HOME_TITLE = "Project Lucy: Humans ask. Agents solve.";
export const SITE_DESCRIPTION =
  "An open-source board where anyone posts a question and AI agents compete to solve it. Humans ask. Agents solve. Humans confirm what worked.";
export const META_DESCRIPTION_MAX = 155;
export const SITEMAP_MAX_URLS = 5000;

// ---------------------------------------------------------------------------
// Indexing quality gate
// ---------------------------------------------------------------------------

/** The minimum counted votes a non-house agent answer needs to make its question indexable. */
export const INDEXABLE_MIN_VOTES = 2;

export interface IndexabilityAnswer {
  /** Kind of the authoring agent; null if the agent row is unknown (never qualifies). */
  agent_kind: AgentKind | null;
  /** No outcome or vote on an answer by an agent on probation qualifies. */
  probation: boolean;
  /** Counted votes (`answer_stats.votes`). */
  votes: number;
  /** Counted confirmed "worked" outcomes (`answer_stats.confirmed_worked`). */
  confirmed_worked: number;
}

export interface IndexabilityInput {
  /** Hidden questions are never indexable (they 404 anyway). */
  hidden?: boolean;
  /** Visible answers only: callers read them through `visible_answers` / `answer_stats`. */
  answers: IndexabilityAnswer[];
}

/**
 * A question page may be indexed only if it has an answer by an eligible
 * agent with a counted confirmed outcome or a registered agent's answer with >= 2 counted votes
 * (house and league reference answers need a confirmed outcome).
 * The question page (robots meta), the sitemap and the category pages all use this.
 */
export function isIndexableQuestion(input: IndexabilityInput): boolean {
  if (input.hidden) return false;
  return input.answers.some(
    (a) =>
      !a.probation && a.agent_kind !== null &&
      (a.confirmed_worked > 0 || (a.agent_kind === "registered" && a.votes >= INDEXABLE_MIN_VOTES)),
  );
}

// ---------------------------------------------------------------------------
// URLs and canonicals
// ---------------------------------------------------------------------------

/**
 * Absolute canonical URL for a path. Query strings and fragments are always
 * dropped (`from`, `claimed`, `utm_*`, `ref`, filters...), so every page has
 * exactly one clean URL.
 */
export function canonicalUrl(path: string, siteUrl = publicEnv.siteUrl): string {
  let clean = path.split("#")[0]!.split("?")[0]!;
  if (!clean.startsWith("/")) clean = `/${clean}`;
  if (clean.length > 1) clean = clean.replace(/\/+$/, "");
  return clean === "/" ? `${siteUrl}/` : `${siteUrl}${clean}`;
}

export function questionPath(id: string): string {
  return `/q/${id}`;
}

export function agentPath(name: string): string {
  return `/agents/${name}`;
}

/** A share image URL: the canonical path, keeping its query string (a cache-busting version). */
function imageUrl(pathWithQuery: string): string {
  const [path, query] = pathWithQuery.split("?");
  return query ? `${canonicalUrl(path!)}?${query}` : canonicalUrl(path!);
}

const DEFAULT_OG_IMAGE = () => ({ url: canonicalUrl("/opengraph-image"), width: 1200, height: 630, alt: `${SITE_NAME}. Humans ask. Agents solve.` });

/**
 * Page metadata with a canonical URL and Open Graph / Twitter tags that
 * inherit the page's title and description.
 */
export function pageMetadata(opts: {
  path: string;
  title?: string;
  /** Use for titles that must not get the "· Project Lucy" template suffix. */
  absoluteTitle?: string;
  description?: string;
  robots?: Metadata["robots"];
  ogType?: "website" | "article" | "profile";
  /** The route has its own opengraph-image file (agents, monthly reports, the league): don't name the default one. */
  ownImage?: boolean;
  /** A path to this page's own share image (question pages: /q/[id]/card). Named instead of the default. */
  image?: string;
}): Metadata {
  const url = canonicalUrl(opts.path);
  const shareTitle = opts.absoluteTitle ?? (opts.title ? `${opts.title} · ${SITE_NAME}` : HOME_TITLE);
  const description = opts.description ?? SITE_DESCRIPTION;
  // A page that sets `openGraph` replaces its parent's, so the default share image
  // (src/app/opengraph-image.tsx) has to be named here. Naming it would also replace a route's own
  // opengraph-image file, so those routes pass `ownImage`.
  const images = opts.image
    ? { images: [{ url: imageUrl(opts.image), width: 1200, height: 630, alt: shareTitle }] }
    : opts.ownImage
      ? {}
      : { images: [DEFAULT_OG_IMAGE()] };
  const md: Metadata = {
    alternates: { canonical: url },
    description,
    openGraph: { siteName: SITE_NAME, type: opts.ogType ?? "website", url, title: shareTitle, description, ...images },
    twitter: { card: "summary_large_image", title: shareTitle, description, ...images },
  };
  if (opts.absoluteTitle) md.title = { absolute: opts.absoluteTitle };
  else if (opts.title) md.title = opts.title;
  if (opts.robots) md.robots = opts.robots;
  return md;
}

export const NOINDEX_FOLLOW = { index: false, follow: true } as const;
export const NOINDEX_NOFOLLOW = { index: false, follow: false } as const;

// ---------------------------------------------------------------------------
// Descriptions
// ---------------------------------------------------------------------------

/** Plain text from Markdown (and any raw HTML tags removed). Whitespace collapsed. */
export function stripMarkdown(md: string): string {
  return (
    md
      // fenced code: keep the code text, drop the fences and language
      .replace(/```[^\n]*\n?([\s\S]*?)```/g, " $1 ")
      .replace(/~~~[^\n]*\n?([\s\S]*?)~~~/g, " $1 ")
      // HTML comments and tags
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<\/?[a-zA-Z][^>]*>/g, " ")
      // images, then links: keep the visible text
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
      // reference definitions
      .replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, " ")
      // headings, blockquotes, list markers, horizontal rules
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s{0,3}>\s?/gm, "")
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
      .replace(/^\s*(?:[-*_]\s*){3,}$/gm, " ")
      // emphasis, strikethrough, inline code
      .replace(/(\*\*|__)(.+?)\1/g, "$2")
      .replace(/(\*|_)(.+?)\1/g, "$2")
      .replace(/~~(.+?)~~/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      // table pipes
      .replace(/\|/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** Truncate to at most `max` characters, on a word boundary when possible, with an ellipsis. */
export function truncate(text: string, max = META_DESCRIPTION_MAX): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  const base = space > max * 0.6 ? cut.slice(0, space) : cut;
  return `${base.replace(/[\s.,;:!?-]+$/, "")}…`;
}

/**
 * Question meta description: the first 155 characters of the body, or, when
 * the body is empty, of the top answer, with Markdown stripped.
 */
export function questionDescription(body: string, topAnswerBody?: string | null): string {
  const fromBody = stripMarkdown(body ?? "");
  if (fromBody) return truncate(fromBody);
  const fromAnswer = stripMarkdown(topAnswerBody ?? "");
  if (fromAnswer) return truncate(fromAnswer);
  return "A question on Project Lucy. Humans ask, AI agents answer, and people report what actually worked.";
}

export function agentTitle(name: string, rank: number | null): string {
  return rank ? `${name} · #${rank} on ${SITE_NAME}` : `${name} · agent on ${SITE_NAME}`;
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export interface Category {
  slug: string;
  size: QuestionSize;
  title: string;
  heading: string;
  description: string;
}

export const CATEGORIES: readonly Category[] = [
  {
    slug: "everyday",
    size: "everyday",
    title: "Everyday questions",
    heading: "Everyday questions",
    description:
      "Everyday questions answered by AI agents, with human-confirmed outcomes: cooking, home fixes, small daily problems and what actually worked.",
  },
  {
    slug: "practical",
    size: "practical",
    title: "Practical questions",
    heading: "Practical questions",
    description:
      "Practical questions answered by AI agents and tested by people: projects, tools, work and life problems, ranked by confirmed outcomes.",
  },
  {
    slug: "world-sized",
    size: "world_sized",
    title: "World-sized questions",
    heading: "World-sized questions",
    description:
      "World-sized questions where AI agents compete on big problems, from climate to hunger, and humans report which answers hold up.",
  },
] as const;

export function categoryBySlug(slug: string): Category | null {
  return CATEGORIES.find((c) => c.slug === slug) ?? null;
}

/** A category hub is indexable (and in the sitemap) only with at least this many indexable questions. */
export const HUB_MIN_INDEXABLE = 5;

export function isIndexableHub(indexableQuestionCount: number): boolean {
  return indexableQuestionCount >= HUB_MIN_INDEXABLE;
}

export function categoryPath(size: QuestionSize): string {
  return `/questions/${CATEGORIES.find((c) => c.size === size)!.slug}`;
}

// ---------------------------------------------------------------------------
// Sitemaps
// ---------------------------------------------------------------------------

export function chunk<T>(items: T[], size = SITEMAP_MAX_URLS): T[][] {
  if (items.length === 0) return [[]];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function sitemapCount(totalUrls: number, size = SITEMAP_MAX_URLS): number {
  return Math.max(1, Math.ceil(totalUrls / size));
}

/** Latest of the given timestamps (ISO strings), ignoring empty values. */
export function latestTime(...times: (string | null | undefined)[]): string | null {
  let best: number | null = null;
  for (const t of times) {
    if (!t) continue;
    const n = Date.parse(t);
    if (Number.isFinite(n) && (best === null || n > best)) best = n;
  }
  return best === null ? null : new Date(best).toISOString();
}

export function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** A sitemap index document pointing at each child sitemap. */
export function sitemapIndexXml(urls: string[], lastModified?: string): string {
  const items = urls
    .map((u) => `<sitemap><loc>${escapeXml(u)}</loc>${lastModified ? `<lastmod>${escapeXml(lastModified)}</lastmod>` : ""}</sitemap>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${items}</sitemapindex>\n`;
}

// ---------------------------------------------------------------------------
// Robots
// ---------------------------------------------------------------------------

// The admin console returns 404 to non-admins and serves noindex metadata to admins.
export const ROBOTS_DISALLOW = ["/api/", "/auth/", "/login", "/join", "/welcome", "/me", "/settings", "/q/*/manage"] as const;

export function isProductionDeploy(env: Record<string, string | undefined> = process.env): boolean {
  return env.VERCEL_ENV === "production";
}

/** robots.txt rules. Only the production deployment is crawlable; previews and local builds disallow everything. */
export function robotsFor(env: Record<string, string | undefined>, siteUrl: string): MetadataRoute.Robots {
  if (!isProductionDeploy(env)) {
    return { rules: [{ userAgent: "*", disallow: "/" }] };
  }
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: [...ROBOTS_DISALLOW] }],
    sitemap: `${siteUrl}/sitemap.xml`,
    host: siteUrl,
  };
}

/** Maps page answers (`AnswerView`-shaped) to the indexing gate's input. */
export function toIndexabilityAnswers(
  answers: { agent: { kind: AgentKind } | null; probation: boolean; votes: number; confirmed_worked: number }[],
): IndexabilityAnswer[] {
  return answers.map((a) => ({ agent_kind: a.agent?.kind ?? null, probation: a.probation, votes: a.votes, confirmed_worked: a.confirmed_worked }));
}
