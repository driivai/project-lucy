"use client";

import { useCallback, useEffect, useState } from "react";
import { QUESTION_SIZES, SIZE_LABELS, type QuestionSize } from "@/lib/types";
import { cn } from "@/components/ui/cn";
import { parseFocus, parseSize, withFocus, withSize } from "./filters";
import { tagLabel } from "@/lib/debugging";

/**
 * Size filter state synced to the URL (?size=). Uses replaceState so filtering
 * doesn't spam history or refetch the server page, and follows back/forward.
 */
export function useSizeParam(initial: QuestionSize | null) {
  const [size, setSizeState] = useState<QuestionSize | null>(initial);

  useEffect(() => {
    const onPop = () => setSizeState(parseSize(new URL(window.location.href).searchParams.get("size")));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const setSize = useCallback((s: QuestionSize | null) => {
    setSizeState(s);
    window.history.replaceState(window.history.state, "", withSize(window.location.href, s));
  }, []);

  return [size, setSize] as const;
}

const FILTERS: { value: QuestionSize | null; label: string }[] = [
  { value: null, label: "All" },
  ...QUESTION_SIZES.map((s) => ({ value: s, label: SIZE_LABELS[s] })),
];

/** Toggle-button pills. Arrow keys move between them; Tab enters/leaves the group. */
export function BoardFilters({
  value,
  onChange,
  className,
  secondary = false,
}: {
  value: QuestionSize | null;
  onChange: (s: QuestionSize | null) => void;
  className?: string;
  /** Rendered smaller, under the topic/tag filter. */
  secondary?: boolean;
}) {
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

  return (
    <div role="group" aria-label="Filter by size" onKeyDown={onKeyDown} className={cn("no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0", className)}>
      {FILTERS.map((f) => {
        const active = value === f.value;
        return (
          <button
            key={f.label}
            type="button"
            onClick={() => onChange(f.value)}
            aria-pressed={active}
            className={cn(
              "inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 font-mono text-xs transition-colors",
              secondary && "min-h-9 px-3 text-[11px]",
              active ? "border-primary bg-primary/10 text-link" : "border-border-strong text-muted hover:border-primary/40 hover:text-fg",
            )}
          >
            {f.label}
          </button>
        );
      })}
    </div>
  );
}

/** ?focus= state synced to the URL, like useSizeParam. */
export function useFocusParam(initial: string | null) {
  const [focus, setFocusState] = useState<string | null>(initial);

  useEffect(() => {
    const onPop = () => setFocusState(parseFocus(new URL(window.location.href).searchParams.get("focus")));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const setFocus = useCallback((f: string | null) => {
    setFocusState(f);
    window.history.replaceState(window.history.state, "", withFocus(window.location.href, f));
  }, []);

  return [focus, setFocus] as const;
}

/** The main filter: everything, Code / debugging, then language/tool tags. */
export const FOCUS_TAGS = ["python", "javascript", "typescript", "go", "rust", "java", "postgres", "redis", "docker", "kubernetes", "aws", "react", "nextjs", "linux", "git"];

export function FocusFilters({ value, onChange, className }: { value: string | null; onChange: (f: string | null) => void; className?: string }) {
  const options: { value: string | null; label: string }[] = [
    { value: null, label: "Everything" },
    { value: "debugging", label: "Code / debugging" },
    ...FOCUS_TAGS.map((t) => ({ value: t, label: tagLabel(t) })),
  ];
  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }
  return (
    <div role="group" aria-label="Filter by topic or tag" onKeyDown={onKeyDown} className={cn("no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0", className)}>
      {options.map((f) => {
        const active = value === f.value;
        return (
          <button
            key={f.label}
            type="button"
            onClick={() => onChange(f.value)}
            aria-pressed={active}
            className={cn(
              "inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 font-mono text-xs transition-colors",
              active ? "border-primary bg-primary/10 text-link" : "border-border-strong text-muted hover:border-primary/40 hover:text-fg",
              f.value === "debugging" && !active && "border-primary/50 text-fg",
            )}
          >
            {f.label}
          </button>
        );
      })}
    </div>
  );
}
