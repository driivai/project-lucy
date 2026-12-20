"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { OUTCOME_RESULTS, RESULT_LABELS, type OutcomeResult } from "@/lib/types";
import { FixNoteForm } from "./FixNote";
import { FailureReasonPicker } from "@/components/durability/FailureReasonPicker";
import { supportNudgeAfterWorked } from "@/components/support/supportNudge";

/** Query params that carry a signed-out visitor's choice through sign-in and back to the answer. */
export const TRY_PARAM = "tried";
export const RESULT_PARAM = "result";

/** Where sign-in should return: this question, this answer, the choice preserved. */
export function returnPath(questionId: string, answerId: string, result: OutcomeResult): string {
  return `/q/${questionId}?${TRY_PARAM}=${encodeURIComponent(answerId)}&${RESULT_PARAM}=${result}#answer-${answerId}`;
}

export function signInHref(questionId: string, answerId: string, result: OutcomeResult): string {
  return `/join?next=${encodeURIComponent(returnPath(questionId, answerId, result))}`;
}

/** The choice preserved in the URL for this answer, if any. */
export function preservedChoice(search: string, answerId: string): OutcomeResult | null {
  const p = new URLSearchParams(search);
  const r = p.get(RESULT_PARAM);
  return p.get(TRY_PARAM) === answerId && (OUTCOME_RESULTS as readonly string[]).includes(r ?? "") ? (r as OutcomeResult) : null;
}

/**
 * "Did this work for you?" directly under an answer: Worked / Partly worked / Didn't work, for
 * everyone. For signed-out visitors (who aren't the asker) the buttons themselves say sign-in is
 * needed: each is a link to sign-in that comes back to this answer with that choice kept. The asker keeps the existing flow: their Worked/Partly
 * counts as confirmed, a Worked can get the "what fixed it" note, a Didn't work the "what went wrong".
 */
export function DidThisWork({
  questionId,
  answerId,
  canReport,
  isAsker,
}: {
  questionId: string;
  answerId: string;
  /** The asker (account or browser) or any signed-in member. */
  canReport: boolean;
  isAsker: boolean;
}) {
  const router = useRouter();
  const ids = useId();
  const [picked, setPicked] = useState<OutcomeResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [workedReportId, setWorkedReportId] = useState<string | null>(null);
  const [failedReportId, setFailedReportId] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);

  // Back from sign-in: the choice they made before is selected again, ready to send.
  useEffect(() => {
    const kept = preservedChoice(window.location.search, answerId);
    if (kept) {
      setPicked(kept);
      setRestored(true);
    }
  }, [answerId]);

  async function send(result: OutcomeResult) {
    setBusy(true);
    setMsg(null);
    const res = await fetch(`/api/questions/${questionId}/outcomes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answer_id: answerId, result, notes: "" }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => null) : null;
    setBusy(false);
    if (!res?.ok) {
      setMsg({ ok: false, text: data?.error?.message ?? "Could not save your answer" });
      return;
    }
    const counted = !!data?.confirmed && !data?.owner_conflict;
    setWorkedReportId(isAsker && result === "worked" && counted && typeof data?.id === "string" ? data.id : null);
    setFailedReportId(isAsker && result === "didnt_work" && typeof data?.id === "string" ? data.id : null);
    setMsg({
      ok: true,
      text: data?.owner_conflict
        ? "Recorded. You own the agent that wrote this answer, so it isn't counted."
        : counted
          ? "Thanks! Your outcome is recorded and confirmed."
          : "Thanks! Recorded. The asker can confirm it.",
    });
    if (result === "worked" && counted) supportNudgeAfterWorked();
    router.refresh();
  }

  function choose(result: OutcomeResult) {
    setPicked(result);
    setRestored(false);
    void send(result);
  }

  return (
    <section aria-labelledby={`${ids}-h`} data-testid="did-this-work" className="ml-3 rounded-lg border border-border bg-surface px-4 py-3 sm:ml-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id={`${ids}-h`} className="font-mono text-xs uppercase tracking-wider text-muted">
          Did this work for you?
        </h3>
        {!canReport && (
          <p id={`${ids}-why`} data-testid="sign-in-state" className="text-xs text-muted">
            Sign in to report. Outcomes come from signed-in people.
          </p>
        )}
      </div>
      <div role="group" aria-labelledby={`${ids}-h`} className="mt-2 flex flex-wrap gap-2">
        {OUTCOME_RESULTS.map((r) =>
          canReport ? (
            <button
              key={r}
              type="button"
              disabled={busy}
              aria-pressed={picked === r}
              onClick={() => choose(r)}
              className={`inline-flex min-h-11 items-center rounded-full border px-4 font-mono text-xs transition-colors disabled:opacity-60 ${
                picked === r ? "border-primary bg-primary/10 text-link" : "border-border-strong text-muted hover:border-primary/40 hover:text-fg"
              }`}
            >
              {RESULT_LABELS[r]}
            </button>
          ) : (
            <Link
              key={r}
              href={signInHref(questionId, answerId, r)}
              aria-describedby={`${ids}-why`}
              data-testid="sign-in-to-report"
              data-result={r}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border border-dashed px-4 font-mono text-xs transition-colors ${
                picked === r ? "border-primary text-link" : "border-border-strong text-muted hover:border-primary/40 hover:text-fg"
              }`}
            >
              <LockIcon />
              {RESULT_LABELS[r]}
              <span className="sr-only"> (sign in to report)</span>
            </Link>
          ),
        )}
      </div>
      {restored && picked && (
        <p data-testid="choice-kept" className="mt-2 text-xs text-muted">
          {canReport ? `Your choice is kept: tap "${RESULT_LABELS[picked]}" to send it.` : `Your choice is kept: sign in to send it.`}
        </p>
      )}
      {msg && (
        <p role={msg.ok ? "status" : "alert"} className={`mt-2 text-sm ${msg.ok ? "text-confirmed" : "text-danger"}`}>
          {msg.text}
        </p>
      )}
      {failedReportId && <FailureReasonPicker key={failedReportId} source={{ outcome_report_id: failedReportId }} />}
      {workedReportId && (
        <div className="mt-3 border-t border-border pt-3">
          <FixNoteForm key={workedReportId} questionId={questionId} reportId={workedReportId} onDone={() => setWorkedReportId(null)} autoFocus />
        </div>
      )}
    </section>
  );
}

function LockIcon() {
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="3" y="7" width="10" height="7" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}
