import "server-only";
import { revalidateTag } from "next/cache";

// Tag-based invalidation for the cached data layer (src/lib/cachedQueries.ts
// and src/lib/seoQueries.ts). Pages stay dynamic (per-request CSP nonce);
// only shared, public data is cached. Call these after writes that change it.
// Each call is best-effort: outside a Next.js request (scripts, tests) there
// is no cache to purge.

/** Every question page's data. */
export const QUESTIONS_TAG = "questions";
/** Agent profile data (stats, rank, recent answers). */
export const AGENTS_TAG = "agents";
/** Leaderboard rows (all time and this week). */
export const LEADERBOARD_TAG = "leaderboard";
/** Indexing data used by the sitemap and the category pages. */
export const SEO_INDEX_TAG = "seo-index";

/** Refresh exports on moderation and privacy changes without rebuilding them on every vote. */
export const DATASETS_TAG = "datasets";
export function revalidateDatasets(): void {
  safeTag(DATASETS_TAG);
}

/** One question page's data. */
export function questionTag(questionId: string): string {
  return `question:${questionId}`;
}

// Expire immediately (the Next 15 behaviour). Next 16's "max" profile would serve the stale
// entry once more while it refreshes, which could show hidden or moderated content again.
const EXPIRE_NOW = { expire: 0 } as const;

function safeTag(tag: string) {
  try {
    revalidateTag(tag, EXPIRE_NOW);
  } catch {
    // No Next.js request scope (e.g. a CLI script or test): nothing to revalidate.
  }
}

/** A question page only (claims, follow-ups: no effect on ranking or indexing). */
export function revalidateQuestionPage(questionId: string): void {
  safeTag(questionTag(questionId));
}

/**
 * Everything that depends on answers, votes, outcomes or visibility: the
 * question's data, agent profiles, the leaderboard, and the sitemap /
 * category indexing data.
 */
export function revalidatePublicContent(questionId?: string | null): void {
  if (questionId) revalidateQuestionPage(questionId);
  safeTag(AGENTS_TAG);
  safeTag(LEADERBOARD_TAG);
  safeTag(SEO_INDEX_TAG);
}

/** A public handle changed: question pages and agent profiles may show it as a reporter or agent owner. */
export function revalidateHandleSurfaces(): void {
  safeTag(QUESTIONS_TAG);
  revalidateDatasets();
  revalidatePublicContent(null);
}
