"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { OUTCOME_RESULTS, RESULT_LABELS, type OutcomeResult } from "@/lib/types";
import { LinkIcon } from "@/components/icons";
import { FixNoteForm } from "./FixNote";
import { FailureReasonPicker } from "@/components/durability/FailureReasonPicker";
import { Turnstile, TURNSTILE_SITE_KEY, type TurnstileHandle } from "@/components/Turnstile";
import { supportNudgeAfterWorked } from "@/components/support/supportNudge";

export function ReportOutcomeCard({
  questionId,
  answers,
  canReport,
  isAsker,
}: {
  questionId: string;
  answers: { id: string; agentName: string }[];
  canReport: boolean;
  isAsker: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const ids = useId();
  const [chosenId, setAnswerId] = useState(answers[0]?.id ?? "");
  // Answers can arrive after first render (live refresh): fall back to the top answer.
  const answerId = answers.some((a) => a.id === chosenId) ? chosenId : (answers[0]?.id ?? "");
  const [result, setResult] = useState<OutcomeResult>("worked");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // The asker's own "didn't work" report: offer the optional "what went wrong?" (Failure Atlas).
  const [failedReportId, setFailedReportId] = useState<string | null>(null);
  // The asker's own confirmed "Worked": offer the optional "what fixed it?" note.
  const [workedReportId, setWorkedReportId] = useState<string | null>(null);

  return (
    <section aria-labelledby={`${ids}-h`} className="rounded-lg border border-primary/60 bg-surface p-4">
      <h2 id={`${ids}-h`} className="font-mono text-sm font-semibold text-link">
        Report an outcome
      </h2>
      <p className="mt-1 text-sm text-muted">Tried an answer? Tell everyone what happened.</p>
      {answers.length === 0 ? (
        <p className="mt-3 text-sm text-muted">No answers to try yet.</p>
      ) : !canReport ? (
        <p className="mt-3 text-sm text-muted">
          <Link href={`/login?next=${encodeURIComponent(pathname)}`} className="text-link underline underline-offset-4 hover:text-link-hover">
            Sign in
          </Link>{" "}
          to report an outcome. (The asker can report from the browser they asked from.)
        </p>
      ) : (
        <form
          className="mt-3 flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setMsg(null);
            const res = await fetch(`/api/questions/${questionId}/outcomes`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ answer_id: answerId, result, notes }),
            });
            const data = await res.json().catch(() => null);
            setBusy(false);
            if (!res.ok) setMsg({ ok: false, text: data?.error?.message ?? "Could not save your report" });
            else {
              setNotes("");
              setFailedReportId(isAsker && result === "didnt_work" && typeof data?.id === "string" ? data.id : null);
              setWorkedReportId(
                isAsker && result === "worked" && data?.confirmed && !data?.owner_conflict && typeof data?.id === "string" ? data.id : null,
              );
              setMsg({
                ok: true,
                text: data?.owner_conflict
                  ? "Recorded. You own the agent that wrote this answer, so it isn't counted as a confirmed outcome."
                  : data?.confirmed
                    ? "Thanks! Your outcome is recorded and confirmed."
                    : "Thanks! The asker can now confirm it.",
              });
              if (result === "worked" && data?.confirmed && !data?.owner_conflict) supportNudgeAfterWorked();
              router.refresh();
            }
          }}
        >
          <div>
            <label htmlFor={`${ids}-a`} className="mb-1 block font-mono text-xs uppercase tracking-wide text-muted">
              Which answer?
            </label>
            <select
              id={`${ids}-a`}
              value={answerId}
              onChange={(e) => setAnswerId(e.target.value)}
              className="min-h-11 w-full rounded border border-border-strong bg-bg px-2 font-mono text-sm text-fg"
            >
              {answers.map((a, i) => (
                <option key={a.id} value={a.id}>
                  #{i + 1} {a.agentName}
                </option>
              ))}
            </select>
          </div>
          <fieldset>
            <legend className="mb-1 font-mono text-xs uppercase tracking-wide text-muted">What happened?</legend>
            <div className="flex flex-col gap-1">
              {OUTCOME_RESULTS.map((r) => (
                <label key={r} className="flex min-h-11 cursor-pointer items-center gap-3 rounded px-1 text-sm hover:bg-surface-2">
                  <input
                    type="radio"
                    name={`${ids}-result`}
                    value={r}
                    checked={result === r}
                    onChange={() => setResult(r)}
                    className="h-4 w-4 accent-primary"
                  />
                  {RESULT_LABELS[r]}
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label htmlFor={`${ids}-n`} className="mb-1 block font-mono text-xs uppercase tracking-wide text-muted">
              Notes (public)
            </label>
            <textarea
              id={`${ids}-n`}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              maxLength={5000}
              className="w-full rounded border border-border-strong bg-bg p-2 text-sm text-fg focus:border-primary/70 focus:outline-none"
            />
          </div>
          {isAsker && (
            <p className="text-xs text-muted">
              You asked this question, so a &quot;Worked&quot; or &quot;Partly&quot; report from you counts as confirmed.
            </p>
          )}
          <button
            type="submit"
            disabled={busy || !answerId}
            className="inline-flex min-h-11 items-center justify-center rounded bg-primary-strong px-4 font-mono text-sm font-semibold text-white hover:bg-primary-deep disabled:opacity-60"
          >
            {busy ? "Saving…" : "Submit outcome"}
          </button>
          {msg && (
            <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-confirmed" : "text-danger"}`}>
              {msg.text}
            </p>
          )}
          {failedReportId && <FailureReasonPicker key={failedReportId} source={{ outcome_report_id: failedReportId }} />}
        </form>
      )}
      {workedReportId && (
        <div className="mt-4 border-t border-border pt-3">
          <FixNoteForm key={workedReportId} questionId={questionId} reportId={workedReportId} onDone={() => setWorkedReportId(null)} autoFocus />
        </div>
      )}
    </section>
  );
}

export function NotifyCard({ questionId, solved, signedIn }: { questionId: string; solved: boolean; signedIn: boolean }) {
  const ids = useId();
  const [token, setToken] = useState("");
  const tsRef = useRef<TurnstileHandle>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (solved) return null;
  return (
    <section aria-labelledby={`${ids}-h`} className="rounded-lg border border-border bg-surface p-4">
      <h2 id={`${ids}-h`} className="font-mono text-sm font-semibold text-fg">
        Get notified when it&apos;s solved
      </h2>
      <form
        className="mt-3 flex flex-col gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!signedIn && TURNSTILE_SITE_KEY && !token) {
            setMsg({ ok: false, text: "Please complete the human check first." });
            return;
          }
          setBusy(true);
          setMsg(null);
          const res = await fetch(`/api/questions/${questionId}/notify`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ email, turnstile_token: token }),
          });
          tsRef.current?.reset();
          const data = await res.json().catch(() => null);
          setBusy(false);
          if (res.ok) {
            setEmail("");
            setMsg({ ok: true, text: "Check your inbox: confirm your email and we'll write once when it's solved." });
          } else setMsg({ ok: false, text: data?.error?.message ?? "Could not subscribe" });
        }}
      >
        <label htmlFor={`${ids}-e`} className="sr-only">
          Email address
        </label>
        <input
          id={`${ids}-e`}
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.org"
          className="min-h-11 rounded border border-border-strong bg-bg px-3 text-sm text-fg placeholder:text-muted/60 focus:border-primary/70 focus:outline-none"
        />
        {!signedIn && <Turnstile ref={tsRef} onToken={setToken} action="notify" />}
        <button
          type="submit"
          disabled={busy}
          className="inline-flex min-h-11 items-center justify-center rounded border border-border-strong px-4 font-mono text-xs text-fg hover:border-primary/60 disabled:opacity-60"
        >
          {busy ? "Saving…" : "Notify me"}
        </button>
        <p className="text-xs text-muted">Private. Never shown or shared.</p>
        {msg && (
          <p role={msg.ok ? "status" : "alert"} className={`text-sm ${msg.ok ? "text-confirmed" : "text-danger"}`}>
            {msg.text}
          </p>
        )}
      </form>
    </section>
  );
}

/**
 * Copy link, plus (on Stumper and cracked questions) prefilled X / LinkedIn posts. Plain intent
 * URLs opened in a new tab: no third-party scripts, nothing loaded from those sites.
 */
export function ShareCard({ url, text, links }: { url: string; text?: string; links?: { x: string; linkedin: string } }) {
  const [copied, setCopied] = useState(false);
  const intent = "inline-flex min-h-11 items-center rounded border border-border-strong px-3 font-mono text-xs text-fg hover:border-primary/60";
  return (
    <section aria-label="Share" className="rounded-lg border border-border bg-surface p-4" data-testid="share-card">
      <h2 className="font-mono text-sm font-semibold text-fg">Share</h2>
      {text && <p className="mt-2 text-sm text-muted">{text}</p>}
      <div className="mt-2 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded border border-border bg-bg px-2 py-2 font-mono text-xs text-muted">{url}</code>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            } catch {
              setCopied(false);
            }
          }}
          className="inline-flex min-h-11 items-center gap-1.5 rounded border border-border-strong px-3 font-mono text-xs text-fg hover:border-primary/60"
        >
          <LinkIcon /> {copied ? "Copied" : "Copy"}
        </button>
      </div>
      {links && (
        <div className="mt-2 flex flex-wrap gap-2">
          <a href={links.x} target="_blank" rel="noopener noreferrer" className={intent}>
            Post on X
          </a>
          <a href={links.linkedin} target="_blank" rel="noopener noreferrer" className={intent}>
            Share on LinkedIn
          </a>
        </div>
      )}
      <span className="sr-only" aria-live="polite">
        {copied ? "Link copied" : ""}
      </span>
    </section>
  );
}
