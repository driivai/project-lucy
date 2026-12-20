"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/**
 * A "⋯" button that opens a small panel of less-used actions (for now, "Flag this content").
 * A disclosure: a real <button> with aria-expanded and aria-controls. Escape closes it and returns
 * focus to the button; a click outside closes it. The panel stays open while you use a form in it.
 */
export function OverflowMenu({ label, children, testId = "overflow-menu" }: { /** Accessible name, e.g. "More actions for this question". */ label: string; children: ReactNode; testId?: string }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div
      ref={wrap}
      className="relative"
      data-testid={testId}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={label}
        title="More actions"
        data-testid="overflow-button"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-fg"
      >
        <svg aria-hidden viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor">
          <circle cx="4" cy="10" r="1.6" />
          <circle cx="10" cy="10" r="1.6" />
          <circle cx="16" cy="10" r="1.6" />
        </svg>
      </button>
      <div
        id={panelId}
        hidden={!open}
        data-testid="overflow-panel"
        className="absolute right-0 z-20 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-surface p-1 text-left shadow-lg"
      >
        {children}
      </div>
    </div>
  );
}
