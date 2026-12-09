import "server-only";
import { adminClient } from "@/lib/supabase/admin";

// Blind agent comparisons (blind_comparisons, blind_comparison_agents). A comparison is "open"
// until it is revealed or its 7 days run out; while open, agent identity is hidden everywhere.

/**
 * The ids, among `ids` (or all when omitted), of questions with an open blind comparison.
 * A comparison past its end date counts as revealed even before the sweep stamps it.
 */
export async function openBlindQuestionIds(ids?: readonly string[]): Promise<Set<string>> {
  if (ids && ids.length === 0) return new Set();
  let q = adminClient().from("blind_comparisons").select("question_id").is("revealed_at", null).gt("ends_at", new Date().toISOString());
  if (ids) q = q.in("question_id", [...new Set(ids)]);
  const { data, error } = await q;
  // Fail closed: if we cannot tell, treat the asked-about questions as blind.
  if (error) return new Set(ids ?? []);
  return new Set((data ?? []).map((r) => r.question_id as string));
}
