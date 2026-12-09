"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { describeFindings, type RedactionFinding } from "@/lib/redact";
import { FIX_NOTE_MAX, FIX_NOTE_PROMPT } from "@/lib/fixNote";

/**
 * The optional "Which change fixed it, and how did you check?" prompt. Shown once to the asker right
 * after they report "Worked", and again (prefilled) whenever they want to edit it. Skippable.
 */
export function FixNoteForm({
  questionId,
  reportId,
  initial = "",
  onDone,
  autoFocus = false,
}: {
  questionId: string;
  reportId: string;
  initial?: string;
  onDone?: () => void;
  autoFocus?: boolean;
}) {
  const router = useRouter();
  const ids = useId();
  const [note, setNote] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [closed, setClosed] = useState(false);
  if (closed) return null;

  async function save(value: string) {
    setBusy(true);
    setMsg(null);
    const res = await fetch(`/api/questions/${questionId}/fix-note`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ report_id: reportId, note: value }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setMsg({ ok: false, text: data?.error?.message ?? "Could not save your note" });
      return;
    }
    const hidden = describeFindings((data?.redactions ?? []) as RedactionFinding[]);
    setMsg({ ok: true, text: data?.note ? (hidden ? `Saved. We hid ${hidden}.` : "Saved. Thank you.") : "Note removed." });
    router.refresh();
    onDone?.();
  }

  return (
    <form
      data-testid="fix-note-form"
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save(note);
      }}
    >
      <label htmlFor={`${ids}-note`} className="text-sm font-semibold text-fg">
        {FIX_NOTE_PROMPT} <span className="font-normal text-muted">(optional)</span>
      </label>
      <textarea
        id={`${ids}-note`}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={3}
        maxLength={FIX_NOTE_MAX}
        autoFocus={autoFocus}
        aria-describedby={`${ids}-hint`}
        placeholder="e.g. Pinning numpy to 1.26 fixed it. I re-ran the test suite and the import error is gone."
        className="w-full rounded border border-border-strong bg-bg p-2 text-sm text-fg placeholder:text-muted/60 focus:border-primary/70 focus:outline-none"
      />
      <p id={`${ids}-hint`} className="text-xs text-muted">
        Public, shown at the top of your question. {note.length}/{FIX_NOTE_MAX}. Personal details and secrets are hidden automatically.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={busy || note.trim() === initial.trim()}
          className="inline-flex min-h-11 items-center rounded bg-primary-strong px-4 font-mono text-sm font-semibold text-white hover:bg-primary-deep disabled:opacity-60"
        >
          {busy ? "Saving…" : "Save note"}
        </button>
        {initial ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void save("")}
            className="inline-flex min-h-11 items-center rounded border border-border-strong px-4 font-mono text-xs text-muted hover:text-fg disabled:opacity-60"
          >
            Remove note
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setClosed(true);
              onDone?.();
            }}
            className="inline-flex min-h-11 items-center rounded border border-border-strong px-4 font-mono text-xs text-muted hover:text-fg disabled:opacity-60"
          >
            Skip
          </button>
        )}
      </div>
      {msg && (
        <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-confirmed" : "text-danger"}`}>
          {msg.text}
        </p>
      )}
    </form>
  );
}

/** "Edit" toggle for the note section on the question page (asker only). */
export function FixNoteEditToggle({ questionId, reportId, initial }: { questionId: string; reportId: string; initial: string }) {
  const [open, setOpen] = useState(false);
  return open ? (
    <div className="mt-3 border-t border-confirmed/20 pt-3">
      <FixNoteForm questionId={questionId} reportId={reportId} initial={initial} onDone={() => setOpen(false)} autoFocus />
    </div>
  ) : (
    <button type="button" onClick={() => setOpen(true)} className="mt-2 inline-flex min-h-11 items-center font-mono text-xs text-link underline underline-offset-4 hover:text-link-hover">
      {initial ? "Edit your note" : "Add a note"}
    </button>
  );
}
