import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeTags, suggestTags } from "@/lib/debugging";

// One-off tag backfill for questions asked before tags existed (scripts/backfill-tags.ts). Uses the
// house agent's keyword suggestion and set_question_tags(..., 'house'), so it never replaces tags
// the asker picked (SQL refuses that too). Idempotent: questions that already have any tag are
// skipped. Dry-run unless `apply` is true. No server-only imports, so the script can run it.

export interface BackfillResult {
  /** Visible questions looked at. */
  scanned: number;
  /** Already tagged (by the asker or the house agent): left alone. */
  alreadyTagged: number;
  /** Questions with a suggestion, and the tags each would get. */
  suggested: { questionId: string; tags: string[] }[];
  /** Questions actually tagged (0 in a dry run). */
  applied: number;
}

const PAGE = 500;

export async function backfillTags(db: SupabaseClient, opts: { apply?: boolean; questionIds?: string[] } = {}): Promise<BackfillResult> {
  const result: BackfillResult = { scanned: 0, alreadyTagged: 0, suggested: [], applied: 0 };
  for (let from = 0; ; from += PAGE) {
    let q = db.from("visible_questions").select("id, title, body").order("created_at").order("id").range(from, from + PAGE - 1);
    if (opts.questionIds) q = q.in("id", opts.questionIds);
    const { data: questions, error } = await q;
    if (error) throw new Error(`visible_questions: ${error.message}`);
    if (!questions?.length) break;
    const ids = questions.map((x) => x.id as string);
    const [tagsRes, debugRes] = await Promise.all([
      db.from("question_tags").select("question_id").in("question_id", ids),
      db.from("question_debug_details").select("question_id, symptom, tried").in("question_id", ids),
    ]);
    if (tagsRes.error) throw new Error(`question_tags: ${tagsRes.error.message}`);
    const tagged = new Set((tagsRes.data ?? []).map((r) => r.question_id as string));
    const debug = new Map((debugRes.data ?? []).map((r) => [r.question_id as string, r as { symptom?: string | null; tried?: string | null }]));
    for (const row of questions) {
      result.scanned++;
      const id = row.id as string;
      if (tagged.has(id)) {
        result.alreadyTagged++;
        continue;
      }
      const d = debug.get(id);
      const tags = suggestTags([row.title, row.body, d?.symptom, d?.tried].filter(Boolean).join("\n"));
      if (tags.length === 0) continue;
      result.suggested.push({ questionId: id, tags });
      if (opts.apply) {
        const { error: setError } = await db.rpc("set_question_tags", { p_question_id: id, p_tags: normalizeTags(tags), p_source: "house" });
        if (setError) throw new Error(`set_question_tags: ${setError.message}`);
        result.applied++;
      }
    }
    if (questions.length < PAGE) break;
  }
  return result;
}
