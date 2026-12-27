"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { toast } from "@/components/ui/Toast";
import { AdminAction, postAdminAction } from "../_components/AdminAction";

type Field = { path: string; label: string; text: string; max: number };

/** Publish, Edit and publish, Delete. The server checks the version, so only the text shown here goes out. */
export function HeldActions({ id, version, fields }: { id: string; version: number; fields: Field[] }) {
  const router = useRouter();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});

  async function publishEdited() {
    const edits = Object.fromEntries(fields.filter((f) => draft[f.path] !== undefined && draft[f.path] !== f.text).map((f) => [f.path, draft[f.path]]));
    if (Object.keys(edits).length === 0) return setError("You haven't changed anything. Use Publish to post it as it is.");
    setBusy(true);
    setError(null);
    const r = await postAdminAction({ action: "held_publish", held_id: id, version, edits });
    setBusy(false);
    if (!r.ok) return setError(r.message ?? "Action failed");
    setOpen(false);
    toast("Edit and publish: done", { tone: "success" });
    router.refresh();
  }

  return (
    <div className="mt-3 flex flex-wrap gap-2">
      <AdminAction
        label="Publish"
        title="Publish this post as it is?"
        description="It appears on the site with its strong language, and the normal answering process starts."
        body={{ action: "held_publish", held_id: id, version }}
      />
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Edit and publish
      </Button>
      <AdminAction label="Delete" destructive title="Delete this post?" description="Its text is erased for good. The poster isn't told." body={{ action: "held_delete", held_id: id, version }} />
      <ConfirmDialog
        open={open}
        title="Edit and publish"
        busy={busy}
        confirmLabel="Publish"
        onConfirm={publishEdited}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
      >
        <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto">
          {fields.map((f, n) => (
            <div key={f.path}>
              <label htmlFor={`${formId}-${n}`} className="font-mono text-xs text-muted">
                {f.label}
              </label>
              <textarea
                id={`${formId}-${n}`}
                value={draft[f.path] ?? f.text}
                onChange={(e) => setDraft((d) => ({ ...d, [f.path]: e.target.value }))}
                rows={f.max > 300 ? 6 : 2}
                maxLength={f.max}
                className="mt-1 w-full rounded-md border border-border-strong bg-bg px-3 py-2 text-sm text-fg focus-visible:outline-2 focus-visible:outline-primary"
              />
            </div>
          ))}
        </div>
        {error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
