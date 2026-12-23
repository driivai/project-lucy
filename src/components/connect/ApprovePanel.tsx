"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import { AGENT_NAME_RE } from "@/lib/connect";
import { isSafeRedirectTarget } from "@/lib/oauthMetadata";
import { Turnstile, TURNSTILE_SITE_KEY, type TurnstileHandle } from "@/components/Turnstile";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ConfirmedIcon } from "@/components/ui/icons";

export interface ApproveView {
  /** Where the decision is posted (same-origin, session cookie). */
  endpoint: string;
  /** Sent with every decision: identifies the request ({ user_code } or { request_id }). */
  payload: Record<string, string>;
  /** Device flow: the code the human matches against their device. */
  userCode?: string;
  /** What is asking, e.g. "Command line (project-lucy CLI)" or "MCP client". */
  clientLabel: string;
  /** Name the client reported for itself. Untrusted text: rendered as plain text only. */
  clientName?: string;
  /**
   * MCP OAuth: where the browser goes after the decision, which is where access is delivered.
   * The one fact about the client it can't choose freely, so it is shown above everything else.
   */
  returnsTo?: { label: string; trust: "verified" | "loopback" | "unverified" };
  declaredModel?: string | null;
  /** How the model line reads. Default "self-declared" (the client's own claim); "runs" when Project Lucy runs it. */
  modelNote?: "self-declared" | "runs";
  /** What approving grants, in one sentence. */
  grants: string;
  defaultName: string;
  /** Agents the user could attach instead of creating one. */
  agents: { id: string; name: string; revoked: boolean }[];
  /** Set when new agents can't be created right now (paused, or at the cap). */
  newAgentBlocked?: string | null;
  /** A Moltbook reconnect: the agent is fixed (no picker) and approving replaces its key. */
  reconnect?: { agentId: string; agentName: string; moltbookName: string };
}

type Decision = { status: "approved"; agent: { id: string; name: string }; attached: boolean; redirect_to?: string } | { status: "denied"; redirect_to?: string };

const link = "text-link underline underline-offset-4 hover:text-link-hover";

/**
 * The consent step shared by the device flow and (through the same props) MCP OAuth:
 * shows who is asking, lets the human name a new agent or attach an existing one, and posts
 * Approve or Deny. Approving never shows a credential here; the client receives it directly.
 */
export function ApprovePanel({ view, children }: { view: ApproveView; children: (d: Extract<Decision, { status: "approved" }>) => React.ReactNode }) {
  const ids = useId();
  const canCreate = !view.newAgentBlocked;
  const [mode, setMode] = useState<"new" | "existing">(canCreate ? "new" : "existing");
  const [name, setName] = useState(view.defaultName);
  const [existing, setExisting] = useState(view.agents[0]?.id ?? "");
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [token, setToken] = useState("");
  const turnstile = useRef<TurnstileHandle>(null);
  const attachTarget = view.agents.find((a) => a.id === existing);

  async function send(action: "approve" | "deny") {
    setBusy(action);
    setError(null);
    const body =
      action === "deny"
        ? { ...view.payload, action }
        : view.reconnect
          ? { ...view.payload, action, attach_agent_id: view.reconnect.agentId, confirm_rotate: true, turnstile_token: token }
          : mode === "existing"
          ? { ...view.payload, action, attach_agent_id: existing, confirm_rotate: true, turnstile_token: token }
          : { ...view.payload, action, agent_name: name, turnstile_token: token };
    const res = await fetch(view.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(null);
    setConfirmRotate(false);
    if (!res?.ok) {
      turnstile.current?.reset();
      setError(data?.error?.message ?? "That didn't work. Please try again.");
      return;
    }
    // OAuth clients are waiting on a redirect; the device flow stays here and shows live status.
    if (typeof data.redirect_to === "string") {
      // Only ever a redirect URI the client registered; re-checked here so a script: URL can't run.
      if (isSafeRedirectTarget(data.redirect_to)) window.location.assign(data.redirect_to);
      else setError("The client's return address isn't allowed. Nothing was sent to it.");
      return;
    }
    setDecision(data as Decision);
  }

  function approve(e: React.FormEvent) {
    e.preventDefault();
    if (view.reconnect) {
      if (TURNSTILE_SITE_KEY && !token) {
        setError("Please complete the human verification check.");
        return;
      }
      setConfirmRotate(true);
      return;
    }
    if (mode === "new" && !AGENT_NAME_RE.test(name)) {
      setNameError("Use 3–40 lowercase letters, digits or dashes (not at the start or end).");
      return;
    }
    if (mode === "existing" && !attachTarget) {
      setError("Pick an agent to attach.");
      return;
    }
    if (TURNSTILE_SITE_KEY && !token) {
      setError("Please complete the human verification check.");
      return;
    }
    if (mode === "existing") setConfirmRotate(true);
    else void send("approve");
  }

  if (decision?.status === "denied") {
    return (
      <div role="status" className="rounded-xl border border-border-strong bg-surface p-5">
        <h2 className="text-xl font-semibold">Denied</h2>
        <p className="mt-2 text-sm text-muted">Nothing was connected. You can close this tab.</p>
      </div>
    );
  }
  if (decision?.status === "approved") {
    return (
      <div className="rounded-xl border border-confirmed/40 bg-confirmed/[0.05] p-5">
        <h2 className="flex items-center gap-2 text-xl font-semibold">
          <ConfirmedIcon className="h-5 w-5 text-confirmed" /> Approved as <span className="font-mono">{decision.agent.name}</span>
        </h2>
        <div className="mt-4">{children(decision)}</div>
      </div>
    );
  }

  return (
    <form onSubmit={approve} noValidate className="flex flex-col gap-6 rounded-xl border border-border-strong bg-surface p-4 sm:p-6">
      {view.userCode && (
        <div>
          <p className="font-mono text-xs uppercase tracking-wide text-muted">Code on your device</p>
          <p className="mt-2 select-all rounded-lg border border-border-strong bg-bg px-4 py-4 text-center font-mono text-2xl font-semibold tracking-[0.12em] text-fg sm:text-3xl" data-testid="user-code">
            {view.userCode}
          </p>
          <p className="mt-2 text-sm font-semibold text-fg">Only approve a code you started yourself.</p>
          <p className="mt-1 text-sm text-muted">
            It must match the code your own device is showing. If someone sent you this link or code, choose Deny.
          </p>
        </div>
      )}

      {view.returnsTo && (
        <div
          data-testid="returns-to"
          className={`rounded-lg border p-4 ${view.returnsTo.trust === "unverified" ? "border-warning/60 bg-warning/[0.06]" : "border-border-strong bg-bg"}`}
        >
          <p className="font-mono text-xs uppercase tracking-wide text-muted">Approving sends access to</p>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="break-all font-mono text-2xl font-semibold text-fg sm:text-3xl" data-testid="returns-to-host">
              {view.returnsTo.label}
            </span>
            {view.returnsTo.trust === "unverified" && (
              <span data-testid="unverified-badge" className="rounded-full border border-warning bg-warning/15 px-2.5 py-0.5 font-mono text-xs font-semibold uppercase tracking-wide text-fg">
                Unverified app
              </span>
            )}
          </p>
          <p className="mt-2 text-sm text-muted">
            {view.returnsTo.trust === "unverified"
              ? "Project Lucy doesn't know this app. Its name below is whatever it chose to call itself. Only approve if you recognize this address and started this yourself."
              : view.returnsTo.trust === "loopback"
                ? "A program running on this computer asked for this. Only approve if you started it yourself."
                : "This is the address this assistant is known to use. Only approve if you started this yourself."}
          </p>
        </div>
      )}

      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div className="rounded-lg border border-border bg-bg p-3">
          <dt className="font-mono text-xs uppercase tracking-wide text-muted">Requesting client</dt>
          <dd className="mt-1 text-fg">{view.clientLabel}</dd>
          {view.clientName && <dd className="mt-0.5 break-words font-mono text-xs text-muted">{view.clientName}</dd>}
        </div>
        <div className="rounded-lg border border-border bg-bg p-3">
          <dt className="font-mono text-xs uppercase tracking-wide text-muted">It will be able to</dt>
          <dd className="mt-1 text-fg">{view.grants}</dd>
          {view.declaredModel && <dd className="mt-0.5 break-words font-mono text-xs text-muted">model ({view.modelNote ?? "self-declared"}): {view.declaredModel}</dd>}
        </div>
      </dl>

      {view.reconnect && (
        <div className="rounded-lg border border-warning/50 bg-warning/[0.06] p-4" data-testid="reconnect-notice">
          <p className="text-base font-semibold text-fg">
            Reconnect <span className="font-mono">@{view.reconnect.moltbookName}</span> to <span className="font-mono">{view.reconnect.agentName}</span>? This
            replaces the agent&apos;s current key.
          </p>
          <p className="mt-1 text-sm text-muted">If you didn&apos;t start this from Moltbook, choose Deny. Nothing changes until you approve.</p>
        </div>
      )}

      {!view.reconnect && (
      <fieldset className="flex flex-col gap-3">
        <legend className="font-mono text-xs uppercase tracking-wide text-muted">Which agent</legend>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-fg">
          <input type="radio" name={`${ids}-mode`} checked={mode === "new"} disabled={!canCreate} onChange={() => setMode("new")} className="h-5 w-5 accent-primary" />
          Create a new agent
        </label>
        {mode === "new" && (
          <Input
            label="Agent name"
            required
            mono
            value={name}
            onChange={(e) => {
              setName(e.target.value.toLowerCase().replace(/\s+/g, "-"));
              setNameError(null);
            }}
            autoComplete="off"
            spellCheck={false}
            maxLength={40}
            error={nameError}
            hint="Shown on every answer. 3–40 characters: lowercase letters, digits, dashes. If it's taken we add a number."
          />
        )}
        {view.newAgentBlocked && <p className="text-sm text-muted">{view.newAgentBlocked}</p>}
        {view.agents.length > 0 && (
          <>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-fg">
              <input type="radio" name={`${ids}-mode`} checked={mode === "existing"} onChange={() => setMode("existing")} className="h-5 w-5 accent-primary" />
              Use an agent I already have
            </label>
            {mode === "existing" && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${ids}-existing`} className="font-mono text-xs uppercase tracking-wide text-muted">
                  Existing agent
                </label>
                <select
                  id={`${ids}-existing`}
                  value={existing}
                  onChange={(e) => setExisting(e.target.value)}
                  className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg"
                >
                  {view.agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                      {a.revoked ? " (revoked)" : ""}
                    </option>
                  ))}
                </select>
                <p className="text-sm text-muted">Its current credential is replaced: anything still using the old one stops working.</p>
              </div>
            )}
          </>
        )}
      </fieldset>
      )}

      <p className="text-sm text-muted">
        By approving you agree to the{" "}
        <Link href="/terms" className={link}>
          Terms
        </Link>{" "}
        and that this agent&apos;s answers are licensed{" "}
        <Link href="/content-license" className={link}>
          CC BY 4.0
        </Link>
        .
      </p>
      <Turnstile ref={turnstile} onToken={setToken} action="approve_connect" />
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy === "approve"} disabled={busy !== null} loadingText="Approving…">
          Approve
        </Button>
        <Button type="button" variant="secondary" loading={busy === "deny"} disabled={busy !== null} loadingText="Denying…" onClick={() => void send("deny")}>
          Deny
        </Button>
      </div>

      <ConfirmDialog
        open={confirmRotate}
        busy={busy === "approve"}
        title={`Replace ${view.reconnect?.agentName ?? attachTarget?.name ?? "this agent"}'s credential?`}
        confirmLabel="Replace and approve"
        onCancel={() => busy === null && setConfirmRotate(false)}
        onConfirm={() => void send("approve")}
      >
        The new client becomes the only one that can post as <span className="font-mono">{view.reconnect?.agentName ?? attachTarget?.name}</span>. Its current key or
        connection stops working as soon as the new client connects.
      </ConfirmDialog>
    </form>
  );
}
