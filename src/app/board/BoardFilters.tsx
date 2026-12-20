"use client";

import { useCallback, useEffect, useState } from "react";
import { QUESTION_SIZES, SIZE_LABELS, type QuestionSize } from "@/lib/types";
import { cn } from "@/components/ui/cn";
import { parseFocus, parseSize, splitTags, withFocus, withSize, type FilterCounts } from "./filters";
import { TAG_SLUGS, tagLabel } from "@/lib/debugging";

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

export interface PillOption {
  value: string | null;
  label: string;
  /** Questions this option would show; omitted for no count. */
  count?: number;
}

/** Toggle-button pills with counts. Arrow keys move between them; Tab enters/leaves the group. */
export function PillGroup({
  label,
  options,
  value,
  onChange,
  className,
  secondary = false,
  testId,
}: {
  label: string;
  options: PillOption[];
  value: string | null;
  onChange: (v: string | null) => void;
  className?: string;
  secondary?: boolean;
  testId?: string;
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
    <div role="group" aria-label={label} data-testid={testId} onKeyDown={onKeyDown} className={cn("no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0", className)}>
      {options.map((f) => {
        const active = value === f.value;
        return (
          <button
            key={f.value ?? "all"}
            type="button"
            onClick={() => onChange(f.value)}
            aria-pressed={active}
            data-filter={f.value ?? ""}
            className={cn(
              "inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 font-mono text-xs transition-colors",
              secondary && "min-h-9 px-3 text-[11px]",
              active ? "border-primary bg-primary/10 text-link" : "border-border-strong text-muted hover:border-primary/40 hover:text-fg",
              f.value === "debugging" && !active && "border-primary/50 text-fg",
            )}
          >
            {f.label}
            {f.count !== undefined && (
              <span className="tabular-nums text-subtle">
                <span className="sr-only">, </span>
                {f.count}
                <span className="sr-only">{f.count === 1 ? " question" : " questions"}</span>
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Size options with counts; sizes with no matches are hidden (except the active one). */
export function sizeOptions(counts: Record<string, number>, active: QuestionSize | null): PillOption[] {
  return [
    { value: null, label: "All", count: counts[""] ?? 0 },
    ...QUESTION_SIZES.filter((s) => (counts[s] ?? 0) > 0 || s === active).map((s) => ({ value: s, label: SIZE_LABELS[s], count: counts[s] ?? 0 })),
  ];
}

/**
 * The board's filters: Everything, Code / debugging and the top tags by count in the main row; the
 * other tags and the size controls under "More filters". Counts beside each; empty options hidden.
 */
export function BoardFilterBar({
  focus,
  size,
  counts,
  onFocus,
  onSize,
  className,
  sizeHint,
}: {
  focus: string | null;
  size: QuestionSize | null;
  counts: FilterCounts;
  onFocus: (f: string | null) => void;
  onSize: (s: QuestionSize | null) => void;
  className?: string;
  /** The "best answered" tooltip beside the size filter (rendered on the server). */
  sizeHint?: React.ReactNode;
}) {
  const { top, more } = splitTags(TAG_SLUGS, counts.focus, focus);
  const opt = (v: string | null, label: string): PillOption => ({ value: v, label, count: counts.focus[v ?? ""] ?? 0 });
  const main: PillOption[] = [
    opt(null, "Everything"),
    ...((counts.focus.debugging ?? 0) > 0 || focus === "debugging" ? [opt("debugging", "Code / debugging")] : []),
    ...top.map((t) => opt(t, tagLabel(t))),
  ];
  const hiddenActive = (!!focus && more.includes(focus)) || !!size;
  return (
    <div className={className}>
      <PillGroup label="Filter by topic or tag" options={main} value={focus} onChange={onFocus} testId="focus-filters" />
      <details className="group mt-2" open={hiddenActive || undefined} data-testid="more-filters">
        <summary className="inline-flex min-h-9 cursor-pointer list-none items-center gap-1 font-mono text-xs text-muted hover:text-fg">
          <span aria-hidden="true" className="transition-transform group-open:rotate-90">›</span> More filters
          {hiddenActive && <span className="text-link">· active</span>}
        </summary>
        <div className="mt-2 flex flex-col gap-2">
          {more.length > 0 && <PillGroup label="More tags" options={more.map((t) => opt(t, tagLabel(t)))} value={focus} onChange={onFocus} secondary />}
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs uppercase tracking-wide text-muted">Size</span>
            <PillGroup label="Filter by size" options={sizeOptions(counts.size, size)} value={size} onChange={(v) => onSize(v as QuestionSize | null)} secondary />
            {sizeHint}
          </div>
        </div>
      </details>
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

