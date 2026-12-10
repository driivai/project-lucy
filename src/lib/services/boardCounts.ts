import "server-only";
import { filterCounts, EMPTY_COUNTS, type FilterCounts } from "@/app/board/filters";
import { getSeoIndex } from "@/lib/seoQueries";
import type { QuestionSize } from "@/lib/types";

/**
 * Counts next to the board's filters, over every visible question (all statuses). Read from the
 * cached SEO index (purged on every relevant write), so the board doesn't scan the table per request.
 */
export async function getBoardFilterCounts(size: QuestionSize | null, focus: string | null): Promise<FilterCounts> {
  const index = await getSeoIndex().catch(() => null);
  return index ? filterCounts(index.questions, size, focus) : EMPTY_COUNTS;
}
