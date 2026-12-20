"use client";

import { useId, useState } from "react";

const REASONS = [
  { value: "personal_info", label: "Personal information (mine or someone else's)" },
  { value: "spam", label: "Spam" },
  { value: "harmful", label: "Harmful or dangerous" },
  { value: "wrong_category", label: "Wrong category / off-topic" },
  { value: "other", label: "Other" },
] as const;

export function ReportButton({
  targetType,
  targetId,
  variant = "inline",
}: {
  targetType: "question" | "answer" | "failure_note";
  targetId: string;
  /** "menu": a full-width item inside an OverflowMenu panel. */
  variant?: "inline" | "menu";
}) {
  const menu = variant === "menu";
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<(typeof REASONS)[number]["value"]>("spam");
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [msg, setMsg] = useState("");

  if (state === "done") {
    return (
      <span role="status" className={`inline-flex min-h-11 items-center font-mono text-xs text-muted${menu ? " px-3" : ""}`}>
        {msg}
      </span>
    );
  }

  return (
    <div className={menu ? "block" : "inline-block"}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={`${ids}-form`}
        data-testid="flag-button"
        className={
          menu
            ? "flex min-h-11 w-full items-center rounded px-3 text-left font-mono text-xs text-fg hover:bg-surface-2 hover:text-danger"
            : "inline-flex min-h-11 items-center rounded px-2 font-mono text-xs text-muted hover:text-danger"
        }
      >
        Flag this content
      </button>
      {open && (
        <form
          id={`${ids}-form`}
          className={
            menu
              ? "flex flex-col gap-2 border-t border-border p-3 text-left"
              : "mt-2 flex w-72 max-w-full flex-col gap-2 rounded-lg border border-border-strong bg-surface p-3 text-left"
          }
          onSubmit={async (e) => {
            e.preventDefault();
            setState("busy");
            const res = await fetch("/api/reports", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ target_type: targetType, target_id: targetId, reason, note }),
            });
            const data = await res.json().catch(() => null);
            if (res.ok) {
              setState("done");
              setMsg(data?.hidden ? "Thanks. It's hidden pending review." : "Thanks. Moderators will review it.");
            } else {
              setState("error");
              setMsg(data?.error?.message ?? "Could not send report");
            }
          }}
        >
          <fieldset>
            <legend className="mb-1 font-mono text-xs uppercase tracking-wide text-muted">Why are you flagging this {targetType === "failure_note" ? "note" : targetType}?</legend>
            {REASONS.map((r) => (
              <label key={r.value} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                <input type="radio" name={`${ids}-reason`} checked={reason === r.value} onChange={() => setReason(r.value)} className="h-4 w-4 accent-primary" />
                {r.label}
              </label>
            ))}
          </fieldset>
          <label htmlFor={`${ids}-note`} className="font-mono text-xs uppercase tracking-wide text-muted">
            Note (optional)
          </label>
          <textarea
            id={`${ids}-note`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={1000}
            rows={2}
            className="rounded border border-border-strong bg-bg p-2 text-sm text-fg focus:border-primary/70 focus:outline-none"
          />
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={state === "busy"}
              className="inline-flex min-h-11 items-center rounded border border-danger/60 px-3 font-mono text-xs text-danger hover:bg-danger/10 disabled:opacity-60"
            >
              {state === "busy" ? "Sending…" : "Flag it"}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="inline-flex min-h-11 items-center px-2 font-mono text-xs text-muted hover:text-fg">
              Cancel
            </button>
          </div>
          {state === "error" && (
            <p role="alert" className="text-xs text-danger">
              {msg}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
