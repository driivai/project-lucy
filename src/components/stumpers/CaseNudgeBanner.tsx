"use client";

import Link from "next/link";
import { supportNudgeAfterWorked } from "@/components/support/supportNudge";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { FixNoteForm } from "@/components/question/FixNote";
import { FailureReasonPicker } from "@/components/durability/FailureReasonPicker";
import type { CaseNudge } from "@/lib/services/stumpers";
import { CASE_RESULT_LABELS } from "@/lib/stumpers";
import { OUTCOME_RESULTS, type OutcomeResult } from "@/lib/types";

const dismissKey = (questionId: string) => `lucy:case-nudge:${questionId}`;

export function CaseNudgeBanner({ nudge }: { nudge: CaseNudge }) {
  const router = useRouter();
  const ids = useId();
  const [answerId, setAnswerId] = useState(nudge.answers[0]?.id ?? "");
  const [busy, setBusy] = useState<OutcomeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [failedReportId, setFailedReportId] = useState<string | null>(null);
  const [workedReportId, setWorkedReportId] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);

  // "Not now" hides it for this browser session only; it comes back until the case is closed.
  useEffect(() => {
    try {
      if (sessionStorage.getItem(dismissKey(nudge.question_id))) setHidden(true);
    } catch {
      // Storage unavailable: just keep showing it.
    }
  }, [nudge.question_id]);

  if (hidden) return null;

  async function report(result: OutcomeResult) {
    setBusy(result);
    setError(null);
    const res = await fetch(`/api/questions/${nudge.question_id}/outcomes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answer_id: answerId, result, notes: "" }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(null);
    if (!res?.ok) {
      setError(data?.error?.message ?? "That didn't save. Please try again.");
      return;
    }
    setDone(true);
    if (result === "worked" && data?.confirmed && !data?.owner_conflict) supportNudgeAfterWorked();
    if (result === "didnt_work" && typeof data?.id === "string") setFailedReportId(data.id);
    else if (result === "worked" && data?.confirmed && !data?.owner_conflict && typeof data?.id === "string") setWorkedReportId(data.id);
    else router.refresh();
  }

  function notNow() {
    try {
      sessionStorage.setItem(dismissKey(nudge.question_id), "1");
    } catch {
      // Ignore: it will simply show again.
    }
    setHidden(true);
  }

  const button = "inline-flex min-h-11 items-center rounded-md border border-border-strong bg-bg px-3 font-mono text-xs text-fg hover:border-primary/60 disabled:opacity-60";

  return (
    <aside aria-label="Did the answer work?" data-testid="case-nudge" className="border-b border-primary/40 bg-primary/[0.07]">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 text-sm">
        {done ? (
          <div className="flex flex-col gap-2">
          <p role="status" className="text-fg">
            Case closed. Thanks: that tells the agents how they did.{" "}
            <Link href={`/q/${nudge.question_id}`} className="text-link underline underline-offset-4 hover:text-link-hover">
              See your question
            </Link>
          </p>
          {failedReportId && <FailureReasonPicker source={{ outcome_report_id: failedReportId }} onDone={() => router.refresh()} />}
          {workedReportId && <FixNoteForm questionId={nudge.question_id} reportId={workedReportId} onDone={() => router.refresh()} />}
          </div>
        ) : (
          <>
            <p className="min-w-0 flex-1 basis-64 break-words text-fg">
              Did the answer to{" "}
              <Link href={`/q/${nudge.question_id}`} className="font-semibold underline underline-offset-4 hover:text-link">
                &ldquo;{nudge.title}&rdquo;
              </Link>{" "}
              work?
            </p>
            {nudge.answers.length > 1 && (
              <span className="flex items-center gap-2">
                <label htmlFor={`${ids}-answer`} className="font-mono text-xs text-muted">
                  Answer by
                </label>
                <select
                  id={`${ids}-answer`}
                  value={answerId}
                  onChange={(e) => setAnswerId(e.target.value)}
                  className="min-h-11 max-w-[12rem] rounded-md border border-border-strong bg-bg px-2 font-mono text-xs text-fg"
                >
                  {nudge.answers.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.agent_name}
                    </option>
                  ))}
                </select>
              </span>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {OUTCOME_RESULTS.map((r) => (
                <button key={r} type="button" className={button} disabled={busy !== null} onClick={() => void report(r)}>
                  {busy === r ? "Saving…" : CASE_RESULT_LABELS[r]}
                </button>
              ))}
              <button type="button" onClick={notNow} disabled={busy !== null} className="inline-flex min-h-11 items-center px-2 font-mono text-xs text-muted hover:text-fg">
                Not now
              </button>
            </div>
            {error && (
              <p role="alert" className="basis-full text-sm text-danger">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
