"use client";

import { LoadingLabel, Skeleton } from "@/components/ui/Skeleton";
import { useId, useState } from "react";
import { SafeMarkdown } from "@/components/SafeMarkdown";
import { timeAgo } from "@/lib/time";

type Revision = { revision: number; body: string; created_at: string };

export function RevisionHistory({ answerId, revision }: { answerId: string; revision: number }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [revisions, setRevisions] = useState<Revision[] | null>(null);
  const [error, setError] = useState(false);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next && !revisions) {
      const res = await fetch(`/api/answers/${answerId}/revisions`);
      if (res.ok) setRevisions((await res.json()).revisions);
      else setError(true);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={id}
        className="inline-flex min-h-8 items-center font-mono text-xs text-muted/80 underline decoration-dotted underline-offset-4 hover:text-fg"
      >
        · edited (v{revision})
      </button>
      {open && (
        <div id={id} className="mt-2 w-full basis-full rounded border border-border bg-bg p-3" role="region" aria-label="Revision history">
          <p className="font-mono text-xs uppercase tracking-wider text-muted">Revision history</p>
          {error && <p className="mt-2 text-sm text-danger">Couldn&apos;t load revisions.</p>}
          {!revisions && !error && (
            <div className="mt-2 grid gap-2" aria-busy="true" data-testid="revisions-loading">
              <LoadingLabel>Loading earlier versions…</LoadingLabel>
              <Skeleton className="h-3 w-40" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-3/4" />
            </div>
          )}
          <ol className="mt-2 flex flex-col gap-3">
            {revisions?.map((r) => (
              <li key={r.revision} className="border-t border-border pt-2 first:border-t-0 first:pt-0">
                <p className="font-mono text-xs text-muted">
                  v{r.revision}
                  {r.revision === revision ? " (current)" : ""} · {timeAgo(r.created_at)}
                </p>
                <SafeMarkdown className="mt-1 text-sm text-muted">{r.body}</SafeMarkdown>
              </li>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}
