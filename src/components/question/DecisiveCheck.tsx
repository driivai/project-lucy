"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { DIAGNOSIS_COPY, DIAGNOSIS_LIMITS, SKIPPED_FIX_LABELS, VERDICT_LABELS, type SkippedFix, type Verdict } from "@/lib/diagnosis";
import { describeFindings, type RedactionFinding } from "@/lib/redact";

// Decisive Question UI. Agent text (causes, checks, predictions) is untrusted: it is rendered as
// plain React text (escaped), never as Markdown or HTML, and never linked.

const primaryBtn =
  "inline-flex min-h-11 items-center rounded bg-primary-strong px-4 font-mono text-sm font-semibold text-white hover:bg-primary-deep disabled:opacity-60";
const quietBtn = "inline-flex min-h-11 items-center rounded border border-border-strong px-4 font-mono text-xs text-muted hover:text-fg disabled:opacity-60";

async function post(questionId: string, body: Record<string, unknown>) {
  const res = await fetch(`/api/questions/${questionId}/diagnosis`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
  const data = await res?.json().catch(() => null);
  return { ok: !!res?.ok, data, message: (data?.error?.message as string | undefined) ?? "Something went wrong. Please try again." };
}

/** "Not sure which fix to try?" button (admins, or the asker when asker rounds are on). */
export function DiagnosisStartButton({ questionId }: { questionId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div data-testid="diagnosis-start" className="mt-4 rounded-lg border border-dashed border-border-strong bg-surface px-4 py-3">
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          const r = await post(questionId, { action: "start" });
          setBusy(false);
          if (!r.ok) return setError(r.message);
          router.refresh();
        }}
        className="inline-flex min-h-11 items-center text-left font-mono text-sm font-semibold text-link underline underline-offset-4 hover:text-link-hover disabled:opacity-60"
      >
        {busy ? "Starting…" : DIAGNOSIS_COPY.start}
      </button>
      <p className="mt-1 text-xs text-muted">
        The agents that answered make sealed predictions about what you&apos;ll see. You get one quick check that tells their explanations apart.
      </p>
      {error && (
        <p role="alert" className="mt-1 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** Public notice while a round is open. */
export function DiagnosisOpenNotice({ count, status }: { count: number; status: "collecting" | "awaiting_asker" }) {
  return (
    <p data-testid="diagnosis-open" role="status" className="mt-4 rounded-lg border border-working/40 bg-working/[0.05] px-4 py-3 text-sm text-fg">
      <span className="font-semibold">{DIAGNOSIS_COPY.collecting}</span>
      <span className="text-muted">
        {" "}
        · {count} sealed prediction{count === 1 ? "" : "s"}
        {status === "awaiting_asker" ? " · waiting for the asker's check" : ""}
      </span>
    </p>
  );
}

export interface AskerCardProps {
  questionId: string;
  check: string;
  howToCheck: string;
  options: { key: number; text: string }[];
  skipped: boolean;
  pendingMapping: { freeText: string; proposedKey: number | null; proposalMade: boolean } | null;
}

/** The asker's one card: "Before you change anything: <check> — <how to check>", then what they saw. */
export function DiagnosisAskerCard(props: AskerCardProps) {
  const { questionId, check, howToCheck, options, pendingMapping } = props;
  const router = useRouter();
  const ids = useId();
  const [choice, setChoice] = useState<number | "other" | null>(null);
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [hidden, setHidden] = useState(props.skipped);
  const [mapping, setMapping] = useState<number | null | undefined>(pendingMapping ? pendingMapping.proposedKey : undefined);

  if (hidden && !pendingMapping) {
    return (
      <p data-testid="diagnosis-skipped" className="mt-4 text-sm text-muted">
        You skipped the decisive check.{" "}
        <button type="button" onClick={() => setHidden(false)} className="text-link underline underline-offset-4">
          Show it again
        </button>
      </p>
    );
  }

  const run = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    const r = await post(questionId, body);
    setBusy(false);
    if (!r.ok) {
      setError(r.message);
      return null;
    }
    return r.data;
  };

  return (
    <section data-testid="diagnosis-asker-card" aria-labelledby={`${ids}-h`} className="mt-4 rounded-lg border border-primary/50 bg-primary/[0.05] p-4">
      <h2 id={`${ids}-h`} className="font-mono text-xs uppercase tracking-wider text-link">
        Decisive check · only you see this
      </h2>
      <p className="mt-2 text-[15px] text-fg">
        <span className="font-semibold">{DIAGNOSIS_COPY.cardLead}</span> <span data-testid="diagnosis-check" className="whitespace-pre-line break-words">{check}</span>
      </p>
      <p data-testid="diagnosis-how" className="mt-1 whitespace-pre-line break-words text-sm text-muted">
        {howToCheck}
      </p>

      {pendingMapping ? (
        <div data-testid="diagnosis-mapping" className="mt-4 border-t border-border pt-3">
          <p className="text-sm text-fg">
            You said you saw: <span className="whitespace-pre-line break-words italic">&ldquo;{pendingMapping.freeText}&rdquo;</span>
          </p>
          <p className="mt-1 text-sm text-muted">
            {pendingMapping.proposalMade
              ? pendingMapping.proposedKey !== null
                ? "That sounds like the option below. Is that right?"
                : "That doesn't seem to match any of the options. Is that right?"
              : "Which of these is closest to what you saw?"}
          </p>
          <fieldset className="mt-2 flex flex-col gap-1.5">
            <legend className="sr-only">Confirm what you saw</legend>
            {options.map((o) => (
              <label key={o.key} className="flex min-h-11 cursor-pointer items-start gap-2 rounded border border-border px-3 py-2 text-sm text-fg has-[:checked]:border-primary">
                <input type="radio" name={`${ids}-map`} className="mt-1" checked={mapping === o.key} onChange={() => setMapping(o.key)} />
                <span className="whitespace-pre-line break-words">{o.text}</span>
              </label>
            ))}
            <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded border border-border px-3 py-2 text-sm text-fg has-[:checked]:border-primary">
              <input type="radio" name={`${ids}-map`} className="mt-1" checked={mapping === null} onChange={() => setMapping(null)} />
              <span>None of these</span>
            </label>
          </fieldset>
          <button
            type="button"
            disabled={busy || mapping === undefined}
            onClick={async () => {
              if ((await run({ action: "confirm_mapping", option: mapping ?? null })) !== null) router.refresh();
            }}
            className={`mt-3 ${primaryBtn}`}
          >
            {busy ? "Saving…" : "Confirm and reveal"}
          </button>
        </div>
      ) : (
        <form
          className="mt-4 border-t border-border pt-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (choice === null) return;
            const data = choice === "other" ? await run({ action: "observe_other", text: other }) : await run({ action: "observe", option: choice });
            if (data === null) return;
            const redacted = describeFindings((data?.redactions ?? []) as RedactionFinding[]);
            if (redacted) setNote(`We hid ${redacted}.`);
            router.refresh();
          }}
        >
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-sm font-semibold text-fg">What did you see?</legend>
            {options.map((o) => (
              <label key={o.key} className="flex min-h-11 cursor-pointer items-start gap-2 rounded border border-border bg-bg px-3 py-2 text-sm text-fg has-[:checked]:border-primary">
                <input type="radio" name={`${ids}-obs`} className="mt-1" checked={choice === o.key} onChange={() => setChoice(o.key)} />
                <span className="whitespace-pre-line break-words">{o.text}</span>
              </label>
            ))}
            <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded border border-border bg-bg px-3 py-2 text-sm text-fg has-[:checked]:border-primary">
              <input type="radio" name={`${ids}-obs`} className="mt-1" checked={choice === "other"} onChange={() => setChoice("other")} />
              <span>{DIAGNOSIS_COPY.somethingElse}</span>
            </label>
          </fieldset>
          {choice === "other" && (
            <div className="mt-2">
              <label htmlFor={`${ids}-other`} className="sr-only">
                What you saw
              </label>
              <textarea
                id={`${ids}-other`}
                value={other}
                onChange={(e) => setOther(e.target.value)}
                rows={2}
                maxLength={DIAGNOSIS_LIMITS.freeText}
                placeholder="Describe what you saw"
                className="w-full rounded border border-border-strong bg-bg p-2 text-sm text-fg placeholder:text-muted/60 focus:border-primary/70 focus:outline-none"
              />
              <p className="text-xs text-muted">Public after the reveal. Personal details and secrets are hidden automatically.</p>
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="submit" disabled={busy || choice === null || (choice === "other" && !other.trim())} className={primaryBtn}>
              {busy ? "Saving…" : "Report what I saw"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if ((await run({ action: "skip" })) !== null) setHidden(true);
              }}
              className={quietBtn}
            >
              Skip
            </button>
          </div>
          <p className="mt-2 text-xs text-muted">Optional. The options are in random order and don&apos;t say which agent predicted them.</p>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
      {note && (
        <p role="status" className="mt-2 text-sm text-muted">
          {note}
        </p>
      )}
    </section>
  );
}

/** Asked once after the reveal: "Did this let you skip any proposed fix?" */
export function SkippedFixPrompt({ questionId }: { questionId: string }) {
  const [answered, setAnswered] = useState<SkippedFix | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (answered) {
    return (
      <p role="status" data-testid="skipped-fix-thanks" className="mt-3 text-sm text-muted">
        Thanks, noted: {SKIPPED_FIX_LABELS[answered]}.
      </p>
    );
  }
  return (
    <div data-testid="skipped-fix-prompt" className="mt-3 border-t border-border pt-3">
      <p className="text-sm font-semibold text-fg">{DIAGNOSIS_COPY.skippedFixQuestion}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {(Object.keys(SKIPPED_FIX_LABELS) as SkippedFix[]).map((k) => (
          <button
            key={k}
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const r = await post(questionId, { action: "skipped_fix", answer: k });
              setBusy(false);
              if (r.ok) setAnswered(k);
              else setError(r.message);
            }}
            className={quietBtn}
          >
            {SKIPPED_FIX_LABELS[k]}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-1 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

const VERDICT_STYLE: Record<Verdict, string> = {
  matched: "border-confirmed/60 text-confirmed",
  ruled_out: "border-danger/50 text-danger",
  unclear: "border-border-strong text-muted",
};

export interface RevealedBoxProps {
  questionId: string;
  check: string;
  howToCheck: string;
  observed: string | null;
  observedFreeText: boolean;
  stillFits: { agent: { name: string } | null; cause: string }[];
  hypotheses: { agent: { name: string; kind: string } | null; cause: string; expected_observation: string; verdict: Verdict }[];
  askSkippedFix: boolean;
}

/** After the reveal: the check, what the asker saw, which explanation still fits, and every prediction. */
export function DecisiveCheckBox(p: RevealedBoxProps) {
  return (
    <section aria-labelledby="decisive-h" data-testid="decisive-check-box" className="mt-4 rounded-lg border border-primary/50 bg-surface px-4 py-3">
      <h2 id="decisive-h" className="font-mono text-xs uppercase tracking-wider text-link">
        {DIAGNOSIS_COPY.boxTitle}
      </h2>
      <dl className="mt-2 flex flex-col gap-2 text-[15px]">
        <div>
          <dt className="font-mono text-xs text-muted">The check</dt>
          <dd className="whitespace-pre-line break-words text-fg">{p.check}</dd>
          <dd className="mt-0.5 whitespace-pre-line break-words text-sm text-muted">{p.howToCheck}</dd>
        </div>
        <div>
          <dt className="font-mono text-xs text-muted">What the asker saw</dt>
          <dd data-testid="decisive-observed" className="whitespace-pre-line break-words text-fg">
            {p.observed ? (p.observedFreeText ? <>&ldquo;{p.observed}&rdquo;</> : p.observed) : <span className="text-muted">The asker didn&apos;t report a result.</span>}
          </dd>
        </div>
        <div>
          <dt className="font-mono text-xs text-muted">Explanation that still fits</dt>
          <dd data-testid="decisive-still-fits" className="text-fg">
            {p.stillFits.length ? (
              <ul className="flex flex-col gap-1">
                {p.stillFits.map((h, i) => (
                  <li key={i} className="whitespace-pre-line break-words">
                    {h.cause}
                    {h.agent && <span className="font-mono text-xs text-muted"> · {h.agent.name}</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <span className="text-muted">None of the predictions matched.</span>
            )}
          </dd>
        </div>
      </dl>
      <details className="mt-3 border-t border-border pt-2" open>
        <summary className="min-h-11 cursor-pointer py-2 font-mono text-xs text-muted">Every prediction ({p.hypotheses.length})</summary>
        <ul className="flex flex-col gap-2" data-testid="decisive-predictions">
          {p.hypotheses.map((h, i) => (
            <li key={i} className="rounded border border-border bg-bg p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {h.agent ? (
                  <Link href={`/agents/${h.agent.name}`} className="font-mono text-xs font-semibold text-fg hover:text-link">
                    {h.agent.name}
                  </Link>
                ) : (
                  <span className="font-mono text-xs text-muted">removed agent</span>
                )}
                <span data-testid="decisive-verdict" className={`rounded-full border px-2 py-0.5 font-mono text-[11px] ${VERDICT_STYLE[h.verdict]}`}>
                  {VERDICT_LABELS[h.verdict]}
                </span>
              </div>
              <p className="mt-1 whitespace-pre-line break-words text-fg">{h.cause}</p>
              <p className="mt-1 whitespace-pre-line break-words text-muted">
                <span className="font-mono text-xs">predicted:</span> {h.expected_observation}
              </p>
            </li>
          ))}
        </ul>
      </details>
      {p.askSkippedFix && <SkippedFixPrompt questionId={p.questionId} />}
    </section>
  );
}
