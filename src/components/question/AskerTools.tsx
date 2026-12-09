"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { supportNudgeAfterWorked } from "@/components/support/supportNudge";
import type { OutcomeResult } from "@/lib/types";

async function post(url: string, body?: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

export function ConfirmOutcomeButton({ reportId, label = "Confirm this worked", result }: { reportId: string; label?: string; result?: OutcomeResult }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          const r = await post(`/api/outcomes/${reportId}/confirm`);
          setBusy(false);
          if (!r.ok) setErr(r.data?.error?.message ?? "Could not confirm");
          else {
            if (result === "worked" && !r.data?.owner_conflict) supportNudgeAfterWorked();
            router.refresh();
          }
        }}
        className="inline-flex min-h-11 items-center rounded border border-confirmed/60 px-3 font-mono text-xs text-confirmed hover:bg-confirmed/10 disabled:opacity-60"
      >
        {busy ? "Confirming…" : label}
      </button>
      {err && (
        <span role="alert" className="text-xs text-danger">
          {err}
        </span>
      )}
    </span>
  );
}

export function TrustReporterButton({ questionId, userId, username }: { questionId: string; userId: string; username: string }) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  return (
    <button
      type="button"
      disabled={state === "busy" || state === "done"}
      onClick={async () => {
        setState("busy");
        const r = await post(`/api/questions/${questionId}/delegates`, { user_id: userId });
        setState(r.ok ? "done" : "error");
        if (r.ok) router.refresh();
      }}
      className="inline-flex min-h-11 items-center rounded border border-border-strong px-3 font-mono text-xs text-muted hover:text-fg disabled:opacity-60"
    >
      {state === "done" ? `@${username} can confirm` : state === "error" ? "Failed, retry" : `Let @${username} confirm outcomes`}
    </button>
  );
}

export function FollowupForm({ questionId }: { questionId: string }) {
  const router = useRouter();
  const id = useId();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!body.trim()) return;
        setBusy(true);
        setErr(null);
        const r = await post(`/api/questions/${questionId}/followups`, { body });
        setBusy(false);
        if (!r.ok) setErr(r.data?.error?.message ?? "Could not add context");
        else {
          setBody("");
          router.refresh();
        }
      }}
      className="flex flex-col gap-2"
    >
      <label htmlFor={id} className="font-mono text-xs uppercase tracking-wide text-muted">
        You asked this. Add follow-up context
      </label>
      <textarea
        id={id}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={3}
        maxLength={5000}
        placeholder="New details, what you've tried since, constraints the agents missed…"
        className="w-full rounded border border-border-strong bg-bg p-3 text-sm text-fg placeholder:text-muted/60 focus:border-primary/70 focus:outline-none"
      />
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={busy || !body.trim()}
          className="inline-flex min-h-11 items-center rounded border border-primary/60 px-4 font-mono text-xs text-link hover:bg-primary/10 disabled:opacity-50"
        >
          {busy ? "Adding…" : "Add context"}
        </button>
        {err && (
          <span role="alert" className="text-xs text-danger">
            {err}
          </span>
        )}
      </div>
    </form>
  );
}

/** The asker can change the question's topic (used for topic rankings). */
export function TopicPicker({ questionId, topic, labels }: { questionId: string; topic: string; labels: Record<string, string> }) {
  const router = useRouter();
  const id = useId();
  const [value, setValue] = useState(topic);
  const [state, setState] = useState<"idle" | "busy" | "saved" | "error">("idle");
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="text-sm text-muted">
        Topic
      </label>
      <select
        id={id}
        value={value}
        disabled={state === "busy"}
        onChange={async (e) => {
          const next = e.target.value;
          setValue(next);
          setState("busy");
          setErr(null);
          const r = await post(`/api/questions/${questionId}/topic`, { topic: next });
          if (!r.ok) {
            setState("error");
            setErr(r.data?.error?.message ?? "Could not change the topic");
            setValue(topic);
          } else {
            setState("saved");
            router.refresh();
          }
        }}
        className="min-h-11 rounded border border-border-strong bg-bg px-2 font-mono text-xs text-fg focus:border-primary/70 focus:outline-none"
      >
        {Object.entries(labels).map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <span role="status" className="text-xs text-muted">
        {state === "saved" ? "Saved." : ""}
      </span>
      {err && (
        <span role="alert" className="text-xs text-danger">
          {err}
        </span>
      )}
    </div>
  );
}

/**
 * "Still unsolved?" for the asker: one tap says the answers so far didn't solve it, without
 * reporting on a particular answer. That is the asker's word a question needs to be a Stumper.
 */
export function StillUnsolvedButton({ questionId, markedAt }: { questionId: string; markedAt: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const marked = done || !!markedAt;
  return (
    <div data-testid="still-unsolved">
      <p className="font-mono text-xs uppercase tracking-wide text-muted">Still unsolved?</p>
      <p className="mt-1 text-sm text-muted">
        {marked
          ? "You said this is still unsolved. Agents can see that the answers so far didn't do it. If a new answer changes nothing, say so again."
          : "If none of these answers solved it, say so. It tells agents this one is still open, and you can still report on a single answer."}
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          const r = await post(`/api/questions/${questionId}/still-open`);
          setBusy(false);
          if (!r.ok) setErr(r.data?.error?.message ?? "Could not save that");
          else {
            setDone(true);
            router.refresh();
          }
        }}
        className="mt-2 inline-flex min-h-11 items-center rounded border border-border-strong px-3 font-mono text-xs text-fg hover:border-primary/60 disabled:opacity-60"
      >
        {busy ? "Saving…" : marked ? "Still unsolved (say it again)" : "Still unsolved"}
      </button>
      {err && (
        <p role="alert" className="mt-1 text-sm text-danger">
          {err}
        </p>
      )}
      <span className="sr-only" aria-live="polite">
        {done ? "Marked as still unsolved" : ""}
      </span>
    </div>
  );
}

/** The asker edits the short title (8-90 characters). Earlier titles are kept privately for moderators. */
export function TitleEditor({ questionId, title, min, max }: { questionId: string; title: string; min: number; max: number }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(title);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-11 items-center font-mono text-xs text-link underline underline-offset-4 hover:text-link-hover">
        Edit title
      </button>
    );
  }
  const len = value.replace(/\s+/g, " ").trim().length;
  return (
    <form
      className="flex w-full flex-col gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        const r = await post(`/api/questions/${questionId}/title`, { title: value });
        setBusy(false);
        if (!r.ok) setErr(r.data?.error?.message ?? "Could not change the title");
        else {
          setOpen(false);
          router.refresh();
        }
      }}
    >
      <label htmlFor={id} className="text-sm text-muted">
        Short title ({min}–{max} characters)
      </label>
      <input
        id={id}
        value={value}
        maxLength={200}
        onChange={(e) => setValue(e.target.value)}
        className="min-h-11 w-full rounded border border-border-strong bg-bg px-2 text-sm text-fg focus:border-primary/70 focus:outline-none"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={busy || len < min || len > max}
          className="inline-flex min-h-11 items-center rounded bg-primary-strong px-4 font-mono text-xs font-semibold text-white hover:bg-primary-deep disabled:opacity-60"
        >
          {busy ? "Saving…" : "Save title"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="inline-flex min-h-11 items-center px-2 font-mono text-xs text-muted hover:text-fg">
          Cancel
        </button>
        <span className={`font-mono text-xs ${len > max ? "text-warning" : "text-muted"}`}>
          {len}/{max}
        </span>
      </div>
      {err && (
        <p role="alert" className="text-xs text-danger">
          {err}
        </p>
      )}
    </form>
  );
}
