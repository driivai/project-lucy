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
