import "server-only";
import { publicEnv, serverEnv } from "@/lib/env";
import { FIX_NOTE_MAX, FIX_NOTE_REMINDER_AFTER_HOURS, fixNoteReminderEmail } from "@/lib/fixNote";
import { redactWithin, type RedactionFinding } from "@/lib/redact";
import { revalidatePublicContent } from "@/lib/revalidate";
import { mutedQuestionIds } from "@/lib/services/account";
import { holdIfProfane, replaceHeld, type PublishOptions } from "@/lib/services/heldPosts";
import { sendEmail } from "@/lib/services/email";
import { adminClient } from "@/lib/supabase/admin";

export type SaveFixNoteResult =
  | { ok: true; note: string | null; redactions: RedactionFinding[] }
  | { ok: false; status: number; code: string; message: string; retryAfter?: number };

/**
 * Stores (or clears, with an empty note) the asker's "what fixed it" note on a confirmed "worked"
 * outcome of their question. The caller has already checked that the visitor is the asker. Personal
 * information and secrets are replaced with tags before anything is stored; the original is never kept.
 */
export async function saveFixNote(input: { questionId: string; reportId: string; note: string }, opts: PublishOptions = {}): Promise<SaveFixNoteResult> {
  const db = adminClient();
  const { data: report } = await db
    .from("outcome_reports")
    .select("id, question_id, answer_id, result, confirmed, owner_conflict, voided_at")
    .eq("id", input.reportId)
    .maybeSingle();
  if (!report || report.question_id !== input.questionId) return { ok: false, status: 404, code: "not_found", message: "Report not found" };
  if (report.result !== "worked" || !report.confirmed || report.voided_at) {
    return { ok: false, status: 400, code: "invalid_request", message: "Add a note to a confirmed “Worked” outcome" };
  }
  const { data: answer } = await db.from("visible_answers").select("id").eq("id", report.answer_id).maybeSingle();
  if (!answer) return { ok: false, status: 404, code: "not_found", message: "Answer not found" };

  const trimmed = input.note.trim();
  const r = trimmed ? redactWithin(trimmed, FIX_NOTE_MAX) : { text: "", findings: [] as RedactionFinding[] };
  const note = r.text.trim() ? r.text.trim() : null;
  // Strong language: the current note stays, the new one waits for a moderator.
  const key = `fix_note:${report.id}`;
  const held = note
    ? await holdIfProfane(
        { kind: "fix_note", content: { note }, context: { report_id: report.id }, key, actor: `asker:${input.questionId}`, questionId: input.questionId, answerId: report.answer_id },
        opts,
      )
    : null;
  if (held) return held;
  const { error } = await db
    .from("outcome_reports")
    .update({ fix_note: note, fix_note_updated_at: note ? new Date().toISOString() : null })
    .eq("id", report.id);
  if (error) return { ok: false, status: 500, code: "update_failed", message: "Could not save your note" };
  if (!opts.approved) await replaceHeld(key);
  revalidatePublicContent(input.questionId); // the note changes the page, its description and JSON-LD
  return { ok: true, note, redactions: r.findings.filter((f) => f.count > 0) };
}

/**
 * The single "what fixed it?" reminder: askers with a confirmed email subscription who confirmed a
 * fix at least a day ago and left no note. Skipped without email configured (so the one reminder is
 * not spent on a message that is never sent). Claim-then-send: a failed send is not retried.
 */
export async function sendFixNoteReminders(fetchImpl: typeof fetch = fetch, limit = 50): Promise<{ sent: number } | { skipped: string }> {
  if (!serverEnv.notify.resendApiKey) return { skipped: "email_not_configured" };
  const { data, error } = await adminClient().rpc("claim_fix_note_reminders", { p_after_hours: FIX_NOTE_REMINDER_AFTER_HOURS, p_limit: limit });
  if (error) throw new Error(`claim_fix_note_reminders: ${error.message}`);
  const rows = (data ?? []) as { question_id: string; email: string | null }[];
  const muted = await mutedQuestionIds(rows.map((r) => r.question_id), "notify_checkins");
  let sent = 0;
  for (const row of rows) {
    if (!row.email || muted.has(row.question_id)) continue;
    const r = await sendEmail({ to: row.email, ...fixNoteReminderEmail(row.question_id, publicEnv.siteUrl) }, fetchImpl);
    if (r.sent) sent++;
  }
  return { sent };
}
