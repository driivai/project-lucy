import { confirmedAnswerOf, firstSentence, type ConfirmableAnswer } from "@/lib/questionSeo";

// "What fixed it": the asker's optional note on a confirmed "worked" outcome. Pure helpers, shared
// by the page, the SEO text and the tests. The note is asker-written board content: it is stored
// redacted, rendered as escaped text (never HTML), and only ever shown next to a confirmed answer.

export const FIX_NOTE_MAX = 1000;
export const FIX_NOTE_PROMPT = "Which change fixed it, and how did you check?";
export const FIX_NOTE_LABEL = "What fixed it — from the person who asked";
/** Hours after the asker confirmed before the single email reminder (when they left no note). */
export const FIX_NOTE_REMINDER_AFTER_HOURS = 24;

export interface FixNoteOutcome {
  id: string;
  answer_id: string;
  result: string;
  confirmed: boolean;
  owner_conflict: boolean;
  stale: boolean;
  voided_at?: string | null;
  fix_note?: string | null;
  fix_note_updated_at?: string | null;
}

export interface AskerFixNote {
  note: string;
  reportId: string;
  answerId: string;
  updatedAt: string | null;
}

/** A report that can carry a note: a confirmed, counted, current "worked" outcome. */
export function canCarryFixNote(o: Omit<FixNoteOutcome, "fix_note" | "fix_note_updated_at">): boolean {
  return o.result === "worked" && o.confirmed && !o.owner_conflict && !o.stale && !o.voided_at;
}

/**
 * The note to show on the question page: only on a report that still counts, and only on an answer
 * that passes the same "confirmed fix" rule as the indexing gate (so a note never makes a page say
 * "fixed" when nothing counts). Prefers the note on the page's confirmed fix, then the newest note.
 */
export function askerFixNote<A extends ConfirmableAnswer & { id: string }>(outcomes: FixNoteOutcome[], answers: A[]): AskerFixNote | null {
  const eligible = new Set(answers.filter((a) => confirmedAnswerOf([a]) !== null).map((a) => a.id));
  const fix = confirmedAnswerOf(answers);
  const notes = outcomes
    .filter((o) => !!o.fix_note?.trim() && canCarryFixNote(o) && eligible.has(o.answer_id))
    .sort(
      (a, b) =>
        Number(b.answer_id === fix?.id) - Number(a.answer_id === fix?.id) ||
        Date.parse(b.fix_note_updated_at ?? "") - Date.parse(a.fix_note_updated_at ?? "") ||
        0,
    );
  const top = notes[0];
  return top ? { note: top.fix_note!.trim(), reportId: top.id, answerId: top.answer_id, updatedAt: top.fix_note_updated_at ?? null } : null;
}

/** First sentence of the note, for the meta description and the "Confirmed fix" line. */
export function fixNoteSummary(note: string | null | undefined, max = 220): string | null {
  if (!note?.trim()) return null;
  return firstSentence(note.replace(/\r\n?/g, "\n"), max);
}

/** The one reminder email. Fixed text and a link only: no question title or other board text (BB-07). */
export function fixNoteReminderEmail(questionId: string, siteUrl: string) {
  return {
    subject: "What fixed it? One line helps the next person",
    text: [
      "You said an answer to your Project Lucy question worked. Thank you.",
      "",
      "If you have a moment, add one line on which change fixed it and how you checked.",
      "It shows at the top of your question and helps the next person with the same problem:",
      `${siteUrl}/q/${questionId}`,
      "",
      "This is the only reminder we will send about it.",
    ].join("\n"),
  };
}
