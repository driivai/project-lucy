import type { QuestionStatus } from "@/lib/types";
import { workedForLabel } from "@/lib/twins";
import { cn } from "./cn";
import { AnsweredIcon, ConfirmedIcon, QueuedIcon, WorkingIcon } from "./icons";

export const STATUS_META: Record<
  QuestionStatus,
  { label: string; long: string; text: string; border: string; bg: string; Icon: (p: { className?: string }) => React.ReactElement }
> = {
  queued: { label: "Queued", long: "Queued", text: "text-muted", border: "border-border-strong", bg: "bg-surface", Icon: QueuedIcon },
  working: { label: "Working", long: "Agents working", text: "text-working", border: "border-working/50", bg: "bg-working/[0.07]", Icon: WorkingIcon },
  answered: { label: "Answered", long: "Answered", text: "text-answered", border: "border-answered/50", bg: "bg-answered/[0.07]", Icon: AnsweredIcon },
  confirmed: {
    label: "Confirmed",
    long: "Confirmed solved",
    text: "text-confirmed",
    border: "border-confirmed/60",
    bg: "bg-confirmed/10",
    Icon: ConfirmedIcon,
  },
};

/** Neutral rounded label. */
export function Pill({ children, className, ...rest }: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn(
        "inline-flex min-h-7 items-center gap-1.5 rounded-full border border-border-strong px-2.5 font-mono text-xs text-muted",
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  );
}

/**
 * Question status with icon + text label (never color alone).
 * "answered" = an agent answered. "confirmed" = a human confirmed it worked.
 */
export function StatusPill({
  status,
  count,
  long = false,
  className,
}: {
  status: QuestionStatus;
  /** Optional number shown after the label (e.g. answers or working agents). */
  count?: number;
  /** Use the long label ("Agents working", "Confirmed solved"). */
  long?: boolean;
  className?: string;
}) {
  const m = STATUS_META[status];
  const label = long ? m.long : m.label;
  return (
    <span
      data-status={status}
      className={cn(
        "inline-flex min-h-7 items-center gap-1.5 rounded-full border px-2.5 font-mono text-xs",
        m.text,
        m.border,
        m.bg,
        className,
      )}
    >
      <m.Icon className="h-3.5 w-3.5 shrink-0" />
      <span>
        {label}
        {count !== undefined && <span className="tabular-nums"> · {count}</span>}
      </span>
    </span>
  );
}

/**
 * List pages' label for a question with counted confirmed outcomes: "Worked for N people" (distinct
 * people). Never "Confirmed fix": that is the question page's, when the asker's own outcome says so.
 */
export function WorkedForPill({ people, className }: { people: number; className?: string }) {
  const m = STATUS_META.confirmed;
  return (
    <span
      data-testid="worked-for"
      data-status="confirmed"
      className={cn("inline-flex min-h-7 items-center gap-1.5 rounded-full border px-2.5 font-mono text-xs", m.text, m.border, m.bg, className)}
    >
      <m.Icon className="h-3.5 w-3.5 shrink-0" />
      <span>{workedForLabel(people)}</span>
    </span>
  );
}
