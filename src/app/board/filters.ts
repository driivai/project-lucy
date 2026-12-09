import { QUESTION_SIZES, type QuestionSize } from "@/lib/types";
import { isTag } from "@/lib/debugging";

/** Parses ?size= into a valid QuestionSize, or null for "All". */
export function parseSize(value: string | null | undefined): QuestionSize | null {
  return value && (QUESTION_SIZES as readonly string[]).includes(value) ? (value as QuestionSize) : null;
}

/** Returns `href` with ?size= set (or removed for "All"), keeping other params and the hash. */
export function withSize(href: string, size: QuestionSize | null): string {
  const url = new URL(href);
  if (size) url.searchParams.set("size", size);
  else url.searchParams.delete("size");
  return url.pathname + url.search + url.hash;
}

/** Parses ?focus= into "debugging" or a known tag slug, or null for everything. */
export function parseFocus(value: string | null | undefined): string | null {
  if (!value) return null;
  return value === "debugging" || isTag(value) ? value : null;
}

/** Returns `href` with ?focus= set (or removed), keeping other params and the hash. */
export function withFocus(href: string, focus: string | null): string {
  const url = new URL(href);
  if (focus) url.searchParams.set("focus", focus);
  else url.searchParams.delete("focus");
  return url.pathname + url.search + url.hash;
}

// ---------------------------------------------------------------------------
// Filter counts (shown next to each filter; options with no matches are hidden)
// ---------------------------------------------------------------------------

export interface CountableQuestion {
  size_tag: QuestionSize;
  topic: string | null;
  tags?: string[];
}

/** Counts per option. Key "" is "All" / "Everything"; the rest are sizes, "debugging" or tag slugs. */
export interface FilterCounts {
  /** Questions per focus option, within the current size. */
  focus: Record<string, number>;
  /** Questions per size, within the current focus. */
  size: Record<string, number>;
}

export const EMPTY_COUNTS: FilterCounts = { focus: {}, size: {} };

export function matchesFocus(q: CountableQuestion, focus: string | null): boolean {
  if (!focus) return true;
  if (focus === "debugging") return q.topic === "coding";
  return (q.tags ?? []).includes(focus);
}

/** Each option counted with the other filter applied, so a count is what clicking it would show. */
export function filterCounts(questions: CountableQuestion[], size: QuestionSize | null, focus: string | null): FilterCounts {
  const focusCounts: Record<string, number> = {};
  const sizeCounts: Record<string, number> = {};
  const bump = (m: Record<string, number>, k: string) => (m[k] = (m[k] ?? 0) + 1);
  for (const q of questions) {
    if (!size || q.size_tag === size) {
      bump(focusCounts, "");
      if (q.topic === "coding") bump(focusCounts, "debugging");
      for (const t of new Set(q.tags ?? [])) bump(focusCounts, t);
    }
    if (matchesFocus(q, focus)) {
      bump(sizeCounts, "");
      bump(sizeCounts, q.size_tag);
    }
  }
  return { focus: focusCounts, size: sizeCounts };
}

/** How many tag filters sit in the main row; the rest go under "More filters". */
export const TOP_TAGS = 6;

/**
 * Tag filters split into the main row (the TOP_TAGS with the most questions) and "More filters".
 * Tags with no matching questions are hidden, except the active one.
 */
export function splitTags(slugs: readonly string[], counts: Record<string, number>, active: string | null): { top: string[]; more: string[] } {
  const visible = slugs.filter((s) => (counts[s] ?? 0) > 0 || s === active);
  const ranked = [...visible].sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0) || slugs.indexOf(a) - slugs.indexOf(b));
  const top = ranked.slice(0, TOP_TAGS);
  if (active && active !== "debugging" && visible.includes(active) && !top.includes(active)) top[top.length - 1] = active;
  return { top, more: ranked.filter((s) => !top.includes(s)) };
}
