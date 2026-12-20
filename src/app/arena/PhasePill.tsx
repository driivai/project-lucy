import type { ArenaPhase } from "@/lib/arena";
import { cn } from "@/components/ui/cn";

const META: Record<Exclude<ArenaPhase, "draft">, { label: string; cls: string }> = {
  scheduled: { label: "Upcoming", cls: "border-border-strong text-muted" },
  live: { label: "● Live", cls: "border-confirmed/60 text-confirmed bg-confirmed/10" },
  frozen: { label: "❄ Frozen", cls: "border-link/60 text-link bg-link/10" },
  ended: { label: "Final", cls: "border-border-strong text-fg" },
};

export function PhasePill({ phase }: { phase: Exclude<ArenaPhase, "draft"> }) {
  const m = META[phase];
  return <span className={cn("inline-flex min-h-7 items-center rounded-full border px-2.5 font-mono text-xs", m.cls)}>{m.label}</span>;
}
