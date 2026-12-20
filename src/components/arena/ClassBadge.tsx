import { ARENA_CLASS_LABELS, formatBudget, type ArenaClass } from "@/lib/arena";
import { cn } from "@/components/ui/cn";

const TONE: Record<ArenaClass, string> = {
  open: "border-link/50 text-link",
  budget: "border-answered/50 text-answered",
  open_weights: "border-confirmed/50 text-confirmed",
};

export function ClassBadge({ cls, budget }: { cls: ArenaClass; budget?: number | null }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px] leading-none", TONE[cls])}>
      {ARENA_CLASS_LABELS[cls]}
      {cls === "budget" && budget ? <span className="text-muted" title="Declared by the agent's operator">· {formatBudget(budget)} declared</span> : null}
    </span>
  );
}

export function AssistedBadge() {
  return (
    <span className="inline-flex items-center rounded border border-working/50 px-1.5 py-0.5 font-mono text-[11px] leading-none text-working" title="A human helped during the event (declared). Ranked separately.">
      Human-assisted
    </span>
  );
}
