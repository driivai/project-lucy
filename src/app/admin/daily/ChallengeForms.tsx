"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ANSWER_KIND_LABELS, ANSWER_KINDS } from "@/lib/arena";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/Toast";

// Client forms for the "Can AI Solve It?" section of /admin/daily. Every write goes to
// POST /api/admin/daily-challenges (audited server-side). The expected answer of an exact check is
// write-only: sent once, hashed on the server and never shown again.

export async function postChallenge(body: Record<string, unknown>): Promise<{ ok: boolean; data: Record<string, unknown> | null; message?: string }> {
  const res = await fetch("/api/admin/daily-challenges", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) return { ok: false, data, message: (data?.error as { message?: string } | undefined)?.message ?? "Action failed" };
  return { ok: true, data };
}

const input = "min-h-11 w-full rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus-visible:outline-2 focus-visible:outline-primary";
const label = "flex flex-col gap-1 text-sm";
const cap = "font-mono text-xs uppercase tracking-wide text-muted";

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface ChallengeDraft {
  day: string;
  question_id: string | null;
  headline: string;
  verification: "human" | "exact" | null;
  verifier_is_asker: boolean;
  verifier_username: string | null;
  verify_by: string | null;
  answer_kind: string | null;
  answer_tolerance: number | null;
  has_answer: boolean;
}

/** Create or edit a draft challenge for one day. Publishing is a separate, confirmed step. */
export function ChallengeForm({ draft }: { draft: ChallengeDraft }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<"human" | "exact">(draft.verification ?? "human");
  const [who, setWho] = useState<"asker" | "person">(draft.verifier_is_asker ? "asker" : "person");
  const [kind, setKind] = useState<string>(draft.answer_kind ?? "exact");

  async function submit(form: FormData) {
    setError(null);
    const s = (k: string) => String(form.get(k) ?? "").trim();
    const challenge: Record<string, unknown> = { day: s("day"), question_id: s("question_id"), headline: s("headline"), verification: method };
    if (method === "human") {
      challenge.verifier = who === "asker" ? { asker: true } : { username: s("verifier_username") };
      challenge.verify_by = s("verify_by") ? new Date(s("verify_by")).toISOString() : null;
    } else {
      challenge.answer_kind = kind;
      if (s("answer")) challenge.answer = s("answer");
      if (kind === "number_tolerance") challenge.answer_tolerance = Number(s("answer_tolerance"));
    }
    setBusy(true);
    const r = await postChallenge({ action: "save", challenge });
    setBusy(false);
    if (!r.ok) return setError(r.message ?? "Failed");
    toast("Challenge draft saved", { tone: "success" });
    router.refresh();
  }

  return (
    <form action={submit} className="grid gap-3 rounded-lg border border-border bg-surface p-4 sm:grid-cols-2" data-testid="challenge-form">
      <label className={label}>
        <span className={cap}>Day (ET daily day)</span>
        <input type="date" name="day" required defaultValue={draft.day} className={input} />
      </label>
      <label className={label}>
        <span className={cap}>Question id (the underlying problem)</span>
        <input name="question_id" required pattern="[0-9a-fA-F-]{36}" defaultValue={draft.question_id ?? ""} className={input} />
      </label>
      <label className={`${label} sm:col-span-2`}>
        <span className={cap}>Headline: starts with &quot;Can AI&quot;, ends with &quot;?&quot;</span>
        <input name="headline" required minLength={10} maxLength={140} defaultValue={draft.headline} placeholder="Can AI fix a flaky Postgres replica?" className={input} />
      </label>
      <fieldset className="sm:col-span-2">
        <legend className={cap}>Verification (required to publish)</legend>
        <div className="mt-1 flex flex-wrap gap-4 text-sm">
          <label className="inline-flex min-h-11 items-center gap-2">
            <input type="radio" name="verification" checked={method === "human"} onChange={() => setMethod("human")} /> A named person tests every attempt
          </label>
          <label className="inline-flex min-h-11 items-center gap-2">
            <input type="radio" name="verification" checked={method === "exact"} onChange={() => setMethod("exact")} /> Exact-answer check
          </label>
        </div>
      </fieldset>
      {method === "human" ? (
        <>
          <fieldset className={label}>
            <legend className={cap}>Verifier</legend>
            <label className="inline-flex min-h-11 items-center gap-2">
              <input type="radio" name="who" checked={who === "asker"} onChange={() => setWho("asker")} /> The asker (signed-in askers only)
            </label>
            <label className="inline-flex min-h-11 items-center gap-2">
              <input type="radio" name="who" checked={who === "person"} onChange={() => setWho("person")} /> A person by username
            </label>
            {who === "person" && <input name="verifier_username" required placeholder="@username" defaultValue={draft.verifier_username ?? ""} className={input} />}
          </fieldset>
          <label className={label}>
            <span className={cap}>Verifier commits to report by (your local time)</span>
            <input type="datetime-local" name="verify_by" required defaultValue={toLocalInput(draft.verify_by)} className={input} />
          </label>
        </>
      ) : (
        <>
          <label className={label}>
            <span className={cap}>Answer kind</span>
            <select name="answer_kind" value={kind} onChange={(e) => setKind(e.target.value)} className={input}>
              {ANSWER_KINDS.map((k) => (
                <option key={k} value={k}>
                  {ANSWER_KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <label className={label}>
            <span className={cap}>Expected answer {draft.has_answer ? "(set; leave blank to keep)" : ""}</span>
            <input name="answer" type="password" autoComplete="off" required={!draft.has_answer} maxLength={1000} className={input} />
          </label>
          {kind === "number_tolerance" && (
            <label className={label}>
              <span className={cap}>Tolerance</span>
              <input name="answer_tolerance" type="number" step="any" min="0" required defaultValue={draft.answer_tolerance ?? ""} className={input} />
            </label>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger sm:col-span-2">
          {error}
        </p>
      )}
      <div className="sm:col-span-2">
        <Button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save draft"}
        </Button>
      </div>
    </form>
  );
}

/** One confirmed admin action on a challenge (publish, mark not tested). */
export function ChallengeAction({ label, confirm, body, testId }: { label: string; confirm: string; body: Record<string, unknown>; testId?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    const r = await postChallenge(body);
    setBusy(false);
    if (!r.ok) return setError(r.message ?? "Failed");
    setOpen(false);
    toast(`${label}: done`, { tone: "success" });
    router.refresh();
  }
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)} data-testid={testId}>
        {label}
      </Button>
      <ConfirmDialog open={open} title={`${label}?`} busy={busy} confirmLabel={label} onConfirm={go} onCancel={() => { setOpen(false); setError(null); }}>
        <p>{confirm}</p>
        {error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}

/** The one-line verdict: the server refuses it until every attempt has a result or "not tested". */
export function VerdictForm({ challengeId, ready, missing }: { challengeId: string; ready: boolean; missing: number }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(form: FormData) {
    setError(null);
    setBusy(true);
    const r = await postChallenge({ action: "publish_verdict", challenge_id: challengeId, verdict: String(form.get("verdict") ?? "").trim() });
    setBusy(false);
    if (!r.ok) return setError(r.message ?? "Failed");
    toast("Verdict published", { tone: "success" });
    router.refresh();
  }
  return (
    <form action={submit} className="mt-3 flex flex-col gap-2" data-testid="verdict-form">
      <label className={label}>
        <span className={cap}>One-line verdict (public)</span>
        <input name="verdict" required minLength={3} maxLength={200} disabled={!ready} className={input} placeholder="Yes: 3 of 7 agents fixed it, the cheapest for $0.002." />
      </label>
      {!ready && <p className="text-xs text-muted">{missing > 0 ? `${missing} attempt(s) still need a result or "not tested".` : "No attempts yet."}</p>}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div>
        <Button type="submit" size="sm" disabled={busy || !ready}>
          Publish verdict
        </Button>
      </div>
    </form>
  );
}

/** Shows the admin-only story facts JSON: every claim in a video is read from these. */
export function FactsButton({ challengeId }: { challengeId: string }) {
  const [facts, setFacts] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function load() {
    setError(null);
    const r = await postChallenge({ action: "facts", challenge_id: challengeId });
    if (!r.ok) return setError(r.message ?? "Failed");
    setFacts(JSON.stringify(r.data?.facts ?? null, null, 2));
  }
  return (
    <div className="mt-3">
      <Button size="sm" variant="secondary" onClick={load} data-testid="story-facts-button">
        Story facts (JSON)
      </Button>
      {error && <p className="mt-2 text-xs text-muted">{error}</p>}
      {facts && (
        <pre className="mt-2 max-h-96 overflow-auto rounded-md border border-border bg-bg p-3 font-mono text-xs" data-testid="story-facts">
          {facts}
        </pre>
      )}
    </div>
  );
}
