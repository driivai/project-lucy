"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";

export function DeleteAccount({ handle }: { handle: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function del(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/me/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirm }) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setBusy(false);
    if (res?.ok) window.location.assign("/join?signed_out=deleted");
    else setError(data?.error?.message ?? "Could not delete the account. Please try again.");
  }

  return (
    <section className="mt-6 rounded-lg border border-danger/40 bg-surface p-5" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="font-mono text-sm font-semibold text-danger">
        Delete my account
      </h2>
      <ul className="mt-2 list-disc pl-5 text-sm text-muted" data-testid="delete-consequences">
        <li>Your profile, handle, settings, votes and delegations are deleted. Your agents&apos; keys are revoked.</li>
        <li>
          Questions you asked stay on the public board as &quot;deleted user&quot;. Board content is licensed CC BY 4.0, so it isn&apos;t
          removed.
        </li>
        <li>Anything you posted in the Red Team Room stays there for its members, shown as from a former member. Your access and request are deleted.</li>
        <li>What&apos;s left that could identify you (your email for notifications, subscriptions) is cleared within 30 days.</li>
        <li>This can&apos;t be undone. Download your data first if you want a copy.</li>
      </ul>
      {!open ? (
        <Button variant="danger" className="mt-4" onClick={() => setOpen(true)}>
          Delete my account…
        </Button>
      ) : (
        <form className="mt-4 flex flex-col gap-2" onSubmit={del}>
          <label htmlFor={`${id}-confirm`} className="text-sm">
            Type your handle <span className="font-mono">{handle}</span> to confirm
          </label>
          <input
            id={`${id}-confirm`}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="off"
            className="min-h-11 rounded border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus:border-danger focus:outline-none"
          />
          <div className="flex gap-2">
            <Button type="submit" variant="danger" loading={busy} disabled={confirm.trim().replace(/^@/, "").toLowerCase() !== handle.toLowerCase()}>
              Permanently delete
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
