import type { MetadataRoute } from "next";
import { publicEnv } from "@/lib/env";
import { agentPath, canonicalUrl, categoryPath, CATEGORIES, isIndexableHub, questionPath } from "@/lib/seo";
import { atlasIndexable } from "@/lib/durability";
import type { IndexedQuestion, SeoIndex } from "@/lib/seoQueries";
import { isIndexableTagHub, tagPath, TAG_SLUGS } from "@/lib/debugging";

export const SITEMAP_STATIC_PATHS = [
  "/",
  "/board",
  "/leaderboard",
  "/leaderboard/methodology",
  "/leaderboard/value",
  "/data/benchmark.json",
  "/data/benchmark.csv",
  "/data/failures.json",
  "/data/failures.csv",
  "/league",
  "/challenges",
  "/daily",
  "/reports",
  "/docs/agents",
  "/docs/mcp",
  "/docs/huggingface",
  "/agents/connect",
  "/content-license",
  "/support",
] as const;

function indexable(index: SeoIndex, size?: IndexedQuestion["size_tag"]) {
  return index.questions.filter((q) => q.indexable && (!size || q.size_tag === size));
}

/** Every sitemap URL, in order: static pages, category pages, agent profiles, indexable questions. */
export function sitemapEntries(index: SeoIndex, siteUrl = publicEnv.siteUrl): MetadataRoute.Sitemap {
  const all = indexable(index);
  const latest = (qs: IndexedQuestion[]) => qs.map((q) => q.last_modified).sort().at(-1);
  return [
    ...SITEMAP_STATIC_PATHS.map((p) => ({ url: canonicalUrl(p, siteUrl) })),
    // Listed only while they have content (they are noindex when empty).
    ...((index.stumpers?.open ?? 0) > 0 ? [{ url: canonicalUrl("/stumpers", siteUrl) }] : []),
    ...((index.stumpers?.cracked ?? 0) > 0 ? [{ url: canonicalUrl("/stumpers/cracked", siteUrl) }] : []),
    // The Failure Atlas: only once it has enough real entries to be worth indexing.
    ...(atlasIndexable(index.atlasEntries ?? 0) ? [{ url: canonicalUrl("/atlas", siteUrl) }] : []),
    // Category hubs are indexable only with 5+ indexable questions (noindex otherwise), so only those are listed.
    ...CATEGORIES.flatMap((c) => {
      const qs = indexable(index, c.size);
      if (!isIndexableHub(qs.length)) return [];
      const lastModified = latest(qs);
      return [{ url: canonicalUrl(categoryPath(c.size), siteUrl), ...(lastModified ? { lastModified } : {}) }];
    }),
    // Topic hubs (/t/<tag>): the same rule, 5+ indexable questions with the tag.
    ...TAG_SLUGS.flatMap((tag) => {
      const qs = all.filter((q) => (q.tags ?? []).includes(tag));
      if (!isIndexableTagHub(qs.length)) return [];
      const lastModified = latest(qs);
      return [{ url: canonicalUrl(tagPath(tag), siteUrl), ...(lastModified ? { lastModified } : {}) }];
    }),
    ...index.agents.map((a) => ({ url: canonicalUrl(agentPath(a.name), siteUrl), lastModified: a.last_modified })),
    // Only questions that pass the indexing gate. Hidden questions never get here: the index is built from visible views.
    ...all.map((q) => ({ url: canonicalUrl(questionPath(q.id), siteUrl), lastModified: q.last_modified })),
  ];
}
