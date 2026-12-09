"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { TAGS_MAX } from "@/lib/debugging";
import { cn } from "@/components/ui/cn";

export interface TagOption {
  slug: string;
  label: string;
}

/** Toggle chips for up to 3 language/tool tags. */
export function TagChips({
  options,
  value,
  onChange,
  max = TAGS_MAX,
  labelledBy,
}: {
  options: TagOption[];
  value: string[];
  onChange: (next: string[]) => void;
  max?: number;
  labelledBy?: string;
}) {
  const full = value.length >= max;
  return (
    <div role="group" aria-labelledby={labelledBy} className="flex flex-wrap gap-1.5" data-testid="tag-chips">
      {options.map((o) => {
        const on = value.includes(o.slug);
        return (
          <button
            key={o.slug}
            type="button"
            aria-pressed={on}
            disabled={!on && full}
            onClick={() => onChange(on ? value.filter((v) => v !== o.slug) : [...value, o.slug])}
            className={cn(
              "inline-flex min-h-9 items-center rounded-full border px-3 font-mono text-[11px] transition-colors disabled:opacity-40",
              on ? "border-primary bg-primary/10 text-link" : "border-border-strong text-muted hover:border-primary/40 hover:text-fg",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** The asker's tag picker on the question page. Their pick replaces the house agent's suggestion. */
export function TagPicker({ questionId, initial, suggested, options }: { questionId: string; initial: string[]; suggested: string[]; options: TagOption[] }) {
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(initial.length ? initial : suggested);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="ml-3 inline-flex min-h-11 items-center font-mono text-xs text-link underline underline-offset-4 hover:text-link-hover">
        {initial.length ? "Edit tags" : suggested.length ? "Review suggested tags" : "Add tags"}
      </button>
    );
  }
  return (
    <div className="mt-3 flex flex-col gap-2">
      <p id={`${ids}-l`} className="text-sm text-muted">
        Language and tool tags (up to {TAGS_MAX}){suggested.length && !initial.length ? ". The house agent suggested the ones selected." : "."}
      </p>
      <TagChips options={options} value={value} onChange={setValue} labelledBy={`${ids}-l`} />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setMsg(null);
            const res = await fetch(`/api/questions/${questionId}/tags`, {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ tags: value }),
            }).catch(() => null);
            const data = await res?.json().catch(() => null);
            setBusy(false);
            if (!res?.ok) setMsg({ ok: false, text: data?.error?.message ?? "Could not save the tags" });
            else {
              setMsg({ ok: true, text: "Saved." });
              setOpen(false);
              router.refresh();
            }
          }}
          className="inline-flex min-h-11 items-center rounded bg-primary-strong px-4 font-mono text-xs font-semibold text-white hover:bg-primary-deep disabled:opacity-60"
        >
          {busy ? "Saving…" : "Save tags"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="inline-flex min-h-11 items-center px-2 font-mono text-xs text-muted hover:text-fg">
          Cancel
        </button>
      </div>
      {msg && (
        <p role={msg.ok ? "status" : "alert"} className={`text-xs ${msg.ok ? "text-confirmed" : "text-danger"}`}>
          {msg.text}
        </p>
      )}
    </div>
  );
}
