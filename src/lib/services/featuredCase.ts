import "server-only";
import { adminClient } from "@/lib/supabase/admin";
import { cachedQuestionPage } from "@/lib/cachedQueries";
import { askerFixNote } from "@/lib/fixNote";
import { featuredFix, featuredSymptom, type FeaturedCase } from "@/lib/homepage";
import { confirmedAnswerOf } from "@/lib/questionSeo";
import { isIndexableQuestion, toIndexabilityAnswers } from "@/lib/seo";
import { getSeoIndex, type IndexedQuestion } from "@/lib/seoQueries";
import { displayTitle } from "@/lib/titles";
import { openBlindQuestionIds } from "@/lib/services/blind";

// The homepage's featured case: one indexable question whose fix the asker confirmed. Preference:
// an admin's pick (site_settings.featured_case_question_id), then the newest case with the
// asker's "what fixed it" note, then the newest confirmed case (symptom only, no quoted answer).

export const FEATURED_CASE_SETTING = "featured_case_question_id";
const CANDIDATES = 200;
const TRIES = 6;

/** The admin's pick, or null. */
export async function getFeaturedCaseOverride(): Promise<string | null> {
  const { data } = await adminClient().from("site_settings").select("value").eq("key", FEATURED_CASE_SETTING).maybeSingle();
  const v = (data?.value as { question_id?: unknown } | null)?.question_id;
  return typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null;
}

/** `by` is the admin's user id (null for system changes). */
export async function setFeaturedCaseOverride(questionId: string | null, by: string | null): Promise<void> {
  const { error } = await adminClient()
    .from("site_settings")
    .upsert({ key: FEATURED_CASE_SETTING, value: { question_id: questionId }, updated_at: new Date().toISOString(), updated_by: by });
  if (error) throw new Error(error.message);
}

/**
 * Builds the card from the public question page, or null when the question does not qualify:
 * hidden, blind, not indexable, or without an asker-confirmed "worked" outcome on its best fix.
 */
export async function featuredCaseFor(questionId: string): Promise<FeaturedCase | null> {
  const page = await cachedQuestionPage(questionId);
  if (!page) return null;
  if ((await openBlindQuestionIds([questionId])).has(questionId)) return null;
  if (!isIndexableQuestion({ answers: toIndexabilityAnswers(page.answers) })) return null;
  const fix = confirmedAnswerOf(page.answers);
  if (!fix) return null;
  // "confirmed by the asker": the asker's own counted report, not a delegate's.
  const askerConfirmed = page.outcomes.some(
    (o) => o.answer_id === fix.id && o.reporter_is_asker && o.result === "worked" && o.confirmed && !o.owner_conflict && !o.stale && !o.voided_at,
  );
  if (!askerConfirmed) return null;
  const note = askerFixNote(page.outcomes, page.answers);
  // Only the asker's note is quoted as the fix; without one the card shows the symptom only.
  const text = featuredFix(note?.answerId === fix.id ? note.note : null);
  return {
    questionId: page.question.id,
    answerId: fix.id,
    symptom: featuredSymptom(page.question, page.debug?.symptom),
    fix: text?.text ?? null,
    fixFromAsker: !!text,
    title: displayTitle(page.question.title),
  };
}

/** The cards sit under "Bugs, fixed": only a Code / debugging question, or one with a language/tool tag. */
export function isBugCase(q: Pick<IndexedQuestion, "topic" | "tags">): boolean {
  return q.topic === "coding" || (q.tags?.length ?? 0) > 0;
}

/**
 * Up to `limit` confirmed cases for the homepage, each passing `featuredCaseFor` (the same truth
 * rules as the single featured case): the admin's pick first, then cases with the asker's note,
 * then the newest confirmed. The automatic picks are bugs only (`isBugCase`); an admin's pick can be
 * anything. Empty when there is nothing to show; there is no placeholder.
 */
export async function getFeaturedCases(limit = 3): Promise<FeaturedCase[]> {
  const out: FeaturedCase[] = [];
  const seen = new Set<string>();
  const override = await getFeaturedCaseOverride();
  if (override) {
    const picked = await featuredCaseFor(override);
    if (picked) {
      out.push(picked);
      seen.add(picked.questionId);
    }
  }
  if (out.length >= limit) return out.slice(0, limit);
  const index = await getSeoIndex();
  const confirmed = index.questions
    .filter((q) => q.confirmed && q.indexable && isBugCase(q) && !seen.has(q.id))
    .sort((a, b) => b.last_modified.localeCompare(a.last_modified))
    .slice(0, CANDIDATES);
  if (confirmed.length === 0) return out;
  const { data: notes } = await adminClient()
    .from("outcome_reports")
    .select("question_id")
    .in("question_id", confirmed.map((q) => q.id))
    .not("fix_note", "is", null)
    .eq("reporter_is_asker", true)
    .eq("confirmed", true)
    .is("voided_at", null);
  const withNote = new Set((notes ?? []).map((n) => n.question_id as string));
  const blind = await openBlindQuestionIds(confirmed.map((q) => q.id));
  const ordered = [...confirmed.filter((q) => withNote.has(q.id)), ...confirmed.filter((q) => !withNote.has(q.id))].filter((q) => !blind.has(q.id));
  // A few extra tries per card: a candidate can still fail the page-level checks.
  for (const q of ordered.slice(0, TRIES * limit)) {
    if (out.length >= limit) break;
    const c = await featuredCaseFor(q.id);
    if (c) out.push(c);
  }
  return out;
}

/** The featured case, or null when there is no confirmed case to show. */
export async function getFeaturedCase(): Promise<FeaturedCase | null> {
  return (await getFeaturedCases(1))[0] ?? null;
}
