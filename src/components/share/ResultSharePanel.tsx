"use client";

import { useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import type { PageShare } from "@/lib/share";
import type { CardFormat } from "@/lib/cards/formats";
import { RESULT_SUMMARY_MAX } from "@/lib/resultSummary";
import { ShareBar } from "@/components/share/ShareBar";
import { CardDownload } from "@/components/share/CardDownload";
import { Button } from "@/components/ui/Button";

// The asker's share step on a solved question. Inline (never a blocking modal): it opens on its
// own once, right after the asker marks an answer as worked, and can be hidden; afterwards a
// "Share your result" button opens it again. Only the asker sees it (the page checks), and every
// write goes through POST /api/questions/[id]/result-card, which checks again.

export interface ResultSharePanelProps {
  questionId: string;
  share: PageShare;
  /** The link-preview card, for the preview image. */
  preview: string;
  hrefs: Record<CardFormat, string>;
  summary: string | null;
  summarySource: "note" | "approved" | null;
  /** The house model's suggested line (private until approved). */
  draft: string | null;
  /** Open on load: the first time the asker sees it. */
  initiallyOpen: boolean;
}

async function post(questionId: string, body: Record<string, unknown>): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const res = await fetch(`/api/questions/${questionId}/result-card`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (res.ok) return { ok: true };
    const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    return { ok: false, message: data?.error?.message ?? "Couldn't save. Try again." };
  } catch {
    return { ok: false, message: "Couldn't save. Check your connection and try again." };
  }
}

export function ResultSharePanel(p: ResultSharePanelProps) {
  const router = useRouter();
  const [open, setOpen] = useState(p.initiallyOpen);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(p.summary ?? p.draft ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputId = useId();

  // Opening on its own happens once: record that the asker has seen it.
  useEffect(() => {
    if (p.initiallyOpen) void post(p.questionId, { action: "seen" });
  }, [p.initiallyOpen, p.questionId]);

  const run = async (body: Record<string, unknown>) => {
    setSaving(true);
    setError(null);
    const r = await post(p.questionId, body);
    setSaving(false);
    if (!r.ok) return setError(r.message);
    setEditing(false);
    router.refresh();
  };

  if (!open) {
    return (
      <div className="mt-4">
        <Button variant="secondary" onClick={() => setOpen(true)} data-testid="result-share-open">
          Share your result
        </Button>
      </div>
    );
  }

  return (
    <section aria-labelledby="result-share-h" className="mt-4 rounded-lg border border-confirmed/50 bg-confirmed/[0.06] p-4" data-testid="fix-share">
      <div className="flex items-start justify-between gap-3">
        <h2 id="result-share-h" className="text-lg font-semibold text-fg">
          🎉 Problem solved! Share your result.
        </h2>
        <button type="button" onClick={() => setOpen(false)} className="inline-flex min-h-11 items-center rounded px-2 font-mono text-xs text-muted hover:text-fg" data-testid="result-share-dismiss">
          Hide
        </button>
      </div>

      {/* Fixed aspect ratio: no layout shift while the image loads. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={p.preview} alt="Your result card: the question, SOLVED, confirmed by the person who asked, and the agent that fixed it" width={1200} height={630} className="mt-3 aspect-[1200/630] h-auto w-full rounded border border-border bg-bg" data-testid="result-card-preview" />

      <div className="mt-3 text-sm" data-testid="result-summary">
        {p.summarySource === "note" ? (
          <p className="text-muted">
            Summary line, from your &ldquo;What fixed it&rdquo; note: <span className="text-fg">{p.summary}</span>
          </p>
        ) : editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run({ action: "save", summary: text });
            }}
            className="flex flex-col gap-2"
          >
            <label htmlFor={inputId} className="font-mono text-xs text-muted">
              One line on the cause or the fix (no links or code, at most {RESULT_SUMMARY_MAX} characters)
            </label>
            <input
              id={inputId}
              value={text}
              maxLength={RESULT_SUMMARY_MAX}
              onChange={(e) => setText(e.target.value)}
              className="min-h-11 rounded border border-border-strong bg-bg px-3 text-sm text-fg"
              data-testid="result-summary-input"
            />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" disabled={saving}>
                Save line
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : p.summary ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-muted">
              Summary line: <span className="text-fg">{p.summary}</span>
            </p>
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
              Edit
            </Button>
            <Button variant="ghost" size="sm" disabled={saving} onClick={() => void run({ action: "clear" })}>
              Remove
            </Button>
          </div>
        ) : p.draft ? (
          <div className="flex flex-col gap-2">
            <p className="text-muted">
              Suggested summary line (not on your card until you approve it): <span className="text-fg">{p.draft}</span>
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={saving} onClick={() => void run({ action: "approve" })} data-testid="result-summary-approve">
                Use this line
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
                Edit it
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-muted">Your card has no summary line.</p>
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
              Add one
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        )}
      </div>

      <ShareBar share={p.share} heading="Share it" className="mt-3 border-0 bg-transparent p-0" testId="result-share-bar" />
      <div className="mt-3">
        <CardDownload hrefs={p.hrefs} filename={(f) => `project-lucy-solved-${f}.png`} />
      </div>
    </section>
  );
}
