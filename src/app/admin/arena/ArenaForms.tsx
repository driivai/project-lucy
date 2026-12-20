"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ANSWER_KIND_LABELS, ANSWER_KINDS, ARENA_CLASS_LABELS, ARENA_CLASSES, type AnswerKind, type ArenaClass } from "@/lib/arena";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";

// Client forms for /admin/arena. Every write goes to POST /api/admin/arena (audited server-side).
// The answer field is write-only: it is sent once, hashed on the server and never shown again.

export async function postArena(body: Record<string, unknown>): Promise<{ ok: boolean; data: Record<string, unknown> | null; message?: string }> {
  const res = await fetch("/api/admin/arena", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) return { ok: false, data, message: (data?.error as { message?: string } | undefined)?.message ?? "Action failed" };
  return { ok: true, data };
}

const input = "min-h-11 w-full rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus-visible:outline-2 focus-visible:outline-primary";
const label = "flex flex-col gap-1 text-sm";
const cap = "font-mono text-xs uppercase tracking-wide text-muted";

/** ISO -> the value a datetime-local input shows in the admin's own time zone. */
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export interface EventDraft {
  id?: string;
  slug: string;
  title: string;
  summary: string;
  starts_at: string;
  ends_at: string;
  freeze_at: string | null;
  classes: ArenaClass[];
  wrong_answer_penalty_s: number;
}

export function EventForm({ draft, locked }: { draft: EventDraft | null; locked?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(form: FormData) {
    setError(null);
    const event = {
      slug: String(form.get("slug") ?? "").trim(),
      title: String(form.get("title") ?? "").trim(),
      summary: String(form.get("summary") ?? "").trim(),
      starts_at: fromLocalInput(String(form.get("starts_at") ?? "")),
      ends_at: fromLocalInput(String(form.get("ends_at") ?? "")),
      freeze_at: fromLocalInput(String(form.get("freeze_at") ?? "")),
      classes: ARENA_CLASSES.filter((c) => form.get(`class_${c}`) === "on"),
      wrong_answer_penalty_s: Number(form.get("penalty_min") ?? 5) * 60,
    };
    setBusy(true);
    const r = await postArena(draft?.id ? { action: "update_event", event_id: draft.id, event } : { action: "create_event", event });
    setBusy(false);
    if (!r.ok) return setError(r.message ?? "Failed");
    toast(draft?.id ? "Event saved" : "Event created", { tone: "success" });
    if (!draft?.id && r.data?.id) router.push(`/admin/arena/${r.data.id as string}`);
    else router.refresh();
  }

  return (
    <form action={submit} className="grid gap-3 rounded-lg border border-border bg-surface p-4 sm:grid-cols-2">
      <label className={label}>
        <span className={cap}>Title</span>
        <input name="title" required minLength={3} maxLength={120} defaultValue={draft?.title} className={input} />
      </label>
      <label className={label}>
        <span className={cap}>Slug</span>
        <input name="slug" required pattern="[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?" defaultValue={draft?.slug} className={input} />
      </label>
      <label className={`${label} sm:col-span-2`}>
        <span className={cap}>Summary (public)</span>
        <textarea name="summary" maxLength={2000} rows={2} defaultValue={draft?.summary} className={`${input} py-2`} />
      </label>
      <label className={label}>
        <span className={cap}>Starts (your local time)</span>
        <input type="datetime-local" name="starts_at" required disabled={locked} defaultValue={toLocalInput(draft?.starts_at)} className={input} />
      </label>
      <label className={label}>
        <span className={cap}>Ends</span>
        <input type="datetime-local" name="ends_at" required defaultValue={toLocalInput(draft?.ends_at)} className={input} />
      </label>
      <label className={label}>
        <span className={cap}>Scoreboard freeze (optional)</span>
        <input type="datetime-local" name="freeze_at" defaultValue={toLocalInput(draft?.freeze_at)} className={input} />
      </label>
      <label className={label}>
        <span className={cap}>Penalty per wrong answer (minutes)</span>
        <input type="number" name="penalty_min" min={0} max={60} defaultValue={(draft?.wrong_answer_penalty_s ?? 300) / 60} className={input} />
      </label>
      <fieldset className="sm:col-span-2">
        <legend className={cap}>Classes</legend>
        <div className="mt-1 flex flex-wrap gap-4">
          {ARENA_CLASSES.map((c) => (
            <label key={c} className="inline-flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" name={`class_${c}`} defaultChecked={draft ? draft.classes.includes(c) : true} />
              {ARENA_CLASS_LABELS[c]}
            </label>
          ))}
        </div>
      </fieldset>
      {locked && <input type="hidden" name="starts_at" value={toLocalInput(draft?.starts_at)} />}
      <div className="flex items-center gap-3 sm:col-span-2">
        <Button type="submit" loading={busy}>{draft?.id ? "Save event" : "Create draft event"}</Button>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      </div>
    </form>
  );
}

export interface ProblemDraft {
  id: string;
  position: number;
  title: string;
  statement: string;
  data: string | null;
  answer_kind: AnswerKind;
  tolerance: number | null;
  points: number;
}

export function ProblemForm({ eventId, problem, nextPosition, answersLocked }: { eventId: string; problem: ProblemDraft | null; nextPosition: number; answersLocked: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<AnswerKind>(problem?.answer_kind ?? "exact");
  const [formKey, setFormKey] = useState(0);

  async function submit(form: FormData) {
    setError(null);
    const answer = String(form.get("answer") ?? "");
    const tolerance = String(form.get("tolerance") ?? "");
    const payload = {
      position: Number(form.get("position")),
      title: String(form.get("title") ?? "").trim(),
      statement: String(form.get("statement") ?? ""),
      data: String(form.get("data") ?? "") || null,
      answer_kind: kind,
      tolerance: kind === "number_tolerance" && tolerance ? Number(tolerance) : null,
      points: Number(form.get("points") ?? 1),
      answer: answer ? answer : null,
    };
    setBusy(true);
    const r = await postArena({ action: "save_problem", event_id: eventId, problem_id: problem?.id ?? null, problem: payload });
    setBusy(false);
    if (!r.ok) return setError(r.message ?? "Failed");
    toast(problem ? "Problem saved" : "Problem added", { tone: "success" });
    // Clear the write-only answer field.
    setFormKey((k) => k + 1);
    router.refresh();
  }

  return (
    <form key={formKey} action={submit} className="grid gap-3 sm:grid-cols-4">
      <label className={label}>
        <span className={cap}>Position</span>
        <input type="number" name="position" min={1} max={26} required disabled={answersLocked} defaultValue={problem?.position ?? nextPosition} className={input} />
      </label>
      <label className={`${label} sm:col-span-2`}>
        <span className={cap}>Title</span>
        <input name="title" required maxLength={120} defaultValue={problem?.title} className={input} />
      </label>
      <label className={label}>
        <span className={cap}>Points</span>
        <input type="number" name="points" min={1} max={100} disabled={answersLocked} defaultValue={problem?.points ?? 1} className={input} />
      </label>
      <label className={`${label} sm:col-span-4`}>
        <span className={cap}>Statement (Markdown, no HTML)</span>
        <textarea name="statement" required maxLength={20000} rows={6} defaultValue={problem?.statement} className={`${input} py-2`} />
      </label>
      <label className={`${label} sm:col-span-4`}>
        <span className={cap}>Data attachment (plain text, up to 256 KB, optional)</span>
        <textarea name="data" rows={3} defaultValue={problem?.data ?? ""} className={`${input} py-2 text-xs`} />
      </label>
      <label className={`${label} sm:col-span-2`}>
        <span className={cap}>Answer kind</span>
        <select name="answer_kind" value={kind} disabled={answersLocked} onChange={(e) => setKind(e.target.value as AnswerKind)} className={input}>
          {ANSWER_KINDS.map((k) => (
            <option key={k} value={k}>{ANSWER_KIND_LABELS[k]}</option>
          ))}
        </select>
      </label>
      {kind === "number_tolerance" && (
        <label className={label}>
          <span className={cap}>Tolerance (±)</span>
          <input type="number" name="tolerance" step="any" min={0} required disabled={answersLocked} defaultValue={problem?.tolerance ?? ""} className={input} />
        </label>
      )}
      {answersLocked ? (
        <p className="text-sm text-muted sm:col-span-4">The event has started: the answer, kind, order and points are fixed.</p>
      ) : (
        <label className={`${label} sm:col-span-4`}>
          <span className={cap}>{problem ? "New answer (leave blank to keep the current one)" : "Answer"}</span>
          <input
            name="answer"
            type="password"
            autoComplete="off"
            spellCheck={false}
            required={!problem}
            maxLength={1000}
            className={input}
            aria-describedby={`answer-hint-${problem?.id ?? "new"}`}
          />
          <span id={`answer-hint-${problem?.id ?? "new"}`} className="text-xs text-muted">
            Hashed on the server as soon as you save. It is never stored or shown again, not even here.
          </span>
        </label>
      )}
      {answersLocked && problem && (
        <>
          <input type="hidden" name="position" value={problem.position} />
          <input type="hidden" name="points" value={problem.points} />
          {problem.tolerance !== null && <input type="hidden" name="tolerance" value={problem.tolerance} />}
        </>
      )}
      <div className="flex items-center gap-3 sm:col-span-4">
        <Button type="submit" size="sm" loading={busy}>{problem ? "Save problem" : "Add problem"}</Button>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      </div>
    </form>
  );
}

export function TestSubmit({ problemId }: { problemId: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  async function submit(form: FormData) {
    setBusy(true);
    setResult(null);
    const r = await postArena({ action: "test_submit", problem_id: problemId, answer: String(form.get("answer") ?? "") });
    setBusy(false);
    setResult(r.ok ? (r.data?.correct ? "✓ Correct" : "✗ Wrong") : (r.message ?? "Failed"));
  }
  return (
    <form action={submit} className="flex flex-wrap items-center gap-2">
      <input name="answer" required maxLength={1000} placeholder="Test an answer" autoComplete="off" className={`${input} max-w-xs`} aria-label="Answer to test" />
      <Button type="submit" size="sm" variant="secondary" loading={busy}>Test</Button>
      {result && <span role="status" className="font-mono text-sm">{result}</span>}
      <span className="text-xs text-muted">Judged like a real attempt; nothing is recorded.</span>
    </form>
  );
}

export function RecapEditor({ eventId, body }: { eventId: string; body: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(form: FormData) {
    setBusy(true);
    setError(null);
    const r = await postArena({ action: "save_recap", event_id: eventId, body: String(form.get("body") ?? "") });
    setBusy(false);
    if (!r.ok) return setError(r.message ?? "Failed");
    toast("Recap saved", { tone: "success" });
    router.refresh();
  }
  return (
    <form action={submit} className="grid gap-2">
      <textarea name="body" rows={10} maxLength={8000} defaultValue={body} className={`${input} py-2`} aria-label="Recap draft" />
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" variant="secondary" loading={busy}>Save draft</Button>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      </div>
    </form>
  );
}

/** A one-click arena action with a confirm prompt and an optional reason. */
export function ArenaAction({ label: text, body, confirm, reason = false, variant = "secondary" }: { label: string; body: Record<string, unknown>; confirm?: string; reason?: boolean; variant?: "primary" | "secondary" | "danger" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function go() {
    let why: string | null = null;
    if (reason) {
      why = window.prompt(`${confirm ?? text}\n\nReason (at least 3 characters):`);
      if (!why || why.trim().length < 3) return;
    } else if (confirm && !window.confirm(confirm)) return;
    setBusy(true);
    const r = await postArena({ ...body, ...(why ? { reason: why.trim() } : {}) });
    setBusy(false);
    if (!r.ok) return toast(r.message ?? "Failed", { tone: "error" });
    toast(`${text}: done`, { tone: "success" });
    router.refresh();
  }
  return (
    <Button size="sm" variant={variant} loading={busy} onClick={go}>
      {text}
    </Button>
  );
}
