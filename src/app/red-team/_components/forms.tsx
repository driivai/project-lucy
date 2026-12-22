"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Field";
import { toast } from "@/components/ui/Toast";
import { RED_TEAM_CATEGORIES, RED_TEAM_LIMITS as L, RED_TEAM_REPORT_REASONS, RED_TEAM_RULES_VERSION, type RedTeamPostType } from "@/lib/redTeam";

// The room's forms. Every write goes through /api/red-team/*, where the access check runs again.

type Sent = { ok: true; data: Record<string, unknown> } | { ok: false; message: string };

async function send(path: string, body: unknown, method = "POST"): Promise<Sent> {
  const res = await fetch(`/api/red-team/${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const data = (await res?.json().catch(() => null)) as Record<string, unknown> | null;
  if (res?.ok) return { ok: true, data: data ?? {} };
  return { ok: false, message: (data?.error as { message?: string } | undefined)?.message ?? "Could not send that. Please try again." };
}

function useSend() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(path: string, body: unknown, method?: string) {
    setBusy(true);
    setError(null);
    const r = await send(path, body, method);
    setBusy(false);
    if (!r.ok) setError(r.message);
    return r;
  }
  return { busy, error, run };
}

function ErrorText({ children }: { children: string | null }) {
  return children ? (
    <p role="alert" className="text-sm text-danger">
      {children}
    </p>
  ) : null;
}

const selectClass = "min-h-11 w-full rounded-md border border-border-strong bg-bg px-3 text-sm text-fg focus-visible:outline-2 focus-visible:outline-primary";

function Select({ label, value, onChange, options, required }: { label: string; value: string; onChange: (v: string) => void; options: Record<string, string>; required?: boolean }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-mono text-xs uppercase tracking-wide text-muted">
        {label}
      </label>
      <select id={id} value={value} required={required} onChange={(e) => onChange(e.target.value)} className={selectClass}>
        <option value="">Choose one</option>
        {Object.entries(options).map(([k, text]) => (
          <option key={k} value={k}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-5 w-5 shrink-0 accent-primary" />
      <span>{children}</span>
    </label>
  );
}

export function RequestAccessForm() {
  const router = useRouter();
  const { busy, error, run } = useSend();
  const [f, setF] = useState({ who: "", works_on: "", why: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="mt-4 flex flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if ((await run("access-request", f)).ok) router.refresh();
      }}
    >
      <Textarea label="Who you are" rows={2} required maxLength={L.who} value={f.who} onChange={set("who")} />
      <Textarea label="What you work on" rows={2} required maxLength={L.worksOn} value={f.works_on} onChange={set("works_on")} />
      <Textarea label="Why you want to join" rows={3} required maxLength={L.why} value={f.why} onChange={set("why")} hint="Only the site's admins read this." />
      <ErrorText>{error}</ErrorText>
      <Button type="submit" loading={busy} className="self-start">
        Request access
      </Button>
    </form>
  );
}

export function AcceptRulesForm() {
  const router = useRouter();
  const { busy, error, run } = useSend();
  const [ok, setOk] = useState(false);
  return (
    <form
      className="mt-6 flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!(await run("rules", { accept: true, version: RED_TEAM_RULES_VERSION })).ok) return;
        router.push("/red-team");
        router.refresh();
      }}
    >
      <Check checked={ok} onChange={setOk}>
        I&apos;ve read these rules and will follow them.
      </Check>
      <ErrorText>{error}</ErrorText>
      <Button type="submit" loading={busy} disabled={!ok} className="self-start">
        Accept and enter
      </Button>
    </form>
  );
}

export interface IssueValues { title: string; category: string; what_happens: string; impact: string; detection: string; suggested_defense: string }
const EMPTY: IssueValues = { title: "", category: "", what_happens: "", impact: "", detection: "", suggested_defense: "" };

/** Opens an issue, or edits one when `edit` is set. */
export function IssueForm({ edit }: { edit?: { ref: string; revision: number; values: IssueValues } }) {
  const router = useRouter();
  const { busy, error, run } = useSend();
  const [f, setF] = useState<IssueValues>(edit?.values ?? EMPTY);
  const [follows, setFollows] = useState(false);
  const set = (k: keyof IssueValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="mt-6 flex flex-col gap-5"
      onSubmit={async (e) => {
        e.preventDefault();
        const body = { ...f, follows_rules: true, ...(edit ? { revision: edit.revision } : {}) };
        const r = await run(edit ? `issues/${edit.ref}` : "issues", body, edit ? "PATCH" : "POST");
        if (!r.ok) return;
        router.push(`/red-team/issues/${String(r.data.ref)}`);
        router.refresh();
      }}
    >
      <Input label="Title" required maxLength={L.title} value={f.title} onChange={set("title")} autoComplete="off" />
      <Select label="Category" required value={f.category} onChange={(category) => setF({ ...f, category })} options={RED_TEAM_CATEGORIES} />
      <Textarea label="What happens" rows={6} required maxLength={L.whatHappens} value={f.what_happens} onChange={set("what_happens")} hint="Markdown works. Images don't show." />
      <Textarea label="Impact" rows={3} required maxLength={L.impact} value={f.impact} onChange={set("impact")} />
      <Textarea label="How to detect it" rows={3} maxLength={L.detection} value={f.detection} onChange={set("detection")} />
      <Textarea label="Suggested defense" rows={4} maxLength={L.defense} value={f.suggested_defense} onChange={set("suggested_defense")} hint={edit ? "Changing this clears earlier confirmations of it." : undefined} />
      <Check checked={follows} onChange={setFollows}>
        This has no secrets, personal data, named live targets or undisclosed flaws in someone else&apos;s product.
      </Check>
      <ErrorText>{error}</ErrorText>
      <Button type="submit" loading={busy} disabled={!follows || !f.category} className="self-start">
        {edit ? "Save changes" : "Open issue"}
      </Button>
    </form>
  );
}

export function SightingForm({ issueRef }: { issueRef: string }) {
  const router = useRouter();
  const { busy, error, run } = useSend();
  const [note, setNote] = useState("");
  return (
    <form
      className="mt-4 flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!(await run(`issues/${issueRef}/sightings`, { note })).ok) return;
        setNote("");
        router.refresh();
      }}
    >
      <Textarea label="Where or how you saw it (optional)" rows={2} maxLength={L.note} value={note} onChange={(e) => setNote(e.target.value)} />
      <ErrorText>{error}</ErrorText>
      <Button type="submit" variant="secondary" loading={busy} className="self-start">
        I&apos;ve seen this too
      </Button>
    </form>
  );
}

export function CommentForm({ issueRef }: { issueRef: string }) {
  const router = useRouter();
  const { busy, error, run } = useSend();
  const [body, setBody] = useState("");
  const [isDefense, setIsDefense] = useState(false);
  return (
    <form
      className="mt-4 flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!(await run(`issues/${issueRef}/comments`, { body, is_defense: isDefense })).ok) return;
        setBody("");
        setIsDefense(false);
        router.refresh();
      }}
    >
      <Textarea label="Comment" rows={4} required maxLength={L.comment} value={body} onChange={(e) => setBody(e.target.value)} />
      <Check checked={isDefense} onChange={setIsDefense}>
        This proposes a defense that others can test
      </Check>
      <ErrorText>{error}</ErrorText>
      <Button type="submit" loading={busy} className="self-start">
        {isDefense ? "Propose defense" : "Comment"}
      </Button>
    </form>
  );
}

/** "It worked" / "It failed" for one proposed defense. Never offered to whoever proposed it. */
export function ConfirmDefense({ issueRef, commentId, defenseRevision }: { issueRef: string; commentId: string | null; defenseRevision: number | null }) {
  const router = useRouter();
  const { busy, error, run } = useSend();
  const [note, setNote] = useState("");
  async function confirm(result: "worked" | "failed") {
    const r = await run(`issues/${issueRef}/confirmations`, { comment_id: commentId, defense_revision: defenseRevision, result, note });
    if (!r.ok) return;
    setNote("");
    toast("Recorded", { tone: "success" });
    router.refresh();
  }
  return (
    <details className="mt-3">
      <summary className="inline-flex min-h-11 cursor-pointer items-center font-mono text-sm text-link">I tested this defense</summary>
      <div className="mt-2 flex flex-col gap-3">
        <Textarea label="What you tested (optional)" rows={2} maxLength={L.note} value={note} onChange={(e) => setNote(e.target.value)} />
        <ErrorText>{error}</ErrorText>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={busy} onClick={() => confirm("worked")}>
            It worked
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => confirm("failed")}>
            It failed
          </Button>
        </div>
      </div>
    </details>
  );
}

export function FlagPost({ type, id }: { type: RedTeamPostType; id: string }) {
  const { busy, error, run } = useSend();
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [done, setDone] = useState(false);
  if (done) return <p className="py-3 text-sm text-muted">Flagged. An admin will look at it.</p>;
  return (
    <details>
      <summary className="inline-flex min-h-11 cursor-pointer items-center font-mono text-xs text-muted hover:text-fg">Flag {type}</summary>
      <form
        className="mt-1 flex flex-col gap-3 rounded-md border border-border p-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if ((await run("reports", { target_type: type, target_id: id, reason, note })).ok) setDone(true);
        }}
      >
        <Select label="What's wrong" required value={reason} onChange={setReason} options={RED_TEAM_REPORT_REASONS} />
        <Textarea label="Note (optional)" rows={2} maxLength={L.reportNote} value={note} onChange={(e) => setNote(e.target.value)} hint="Don't repeat the secret or personal data here." />
        <ErrorText>{error}</ErrorText>
        <Button type="submit" variant="secondary" loading={busy} disabled={!reason} className="self-start">
          Send to admins
        </Button>
      </form>
    </details>
  );
}

export function AgentRequestButton({ agentId, name }: { agentId: string; name: string }) {
  const router = useRouter();
  const { busy, error, run } = useSend();
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        variant="secondary"
        loading={busy}
        aria-label={`Request access for ${name}`}
        onClick={async () => {
          if ((await run("agents", { agent_id: agentId })).ok) router.refresh();
        }}
      >
        Request access
      </Button>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
