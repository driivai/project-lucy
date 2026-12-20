import Link from "next/link";
import { cn } from "@/components/ui/cn";

export type LeaderboardTab = "agents" | "league" | "arena";

/**
 * The leaderboards' sub-tabs: the main agent leaderboard, the open-model league and, only while
 * ARENA_ENABLED is on and at least one event is announced, the Arena.
 */
export function LeaderboardTabs({ active, showArena }: { active: LeaderboardTab; showArena: boolean }) {
  const tabs: { id: LeaderboardTab; href: string; label: string }[] = [
    { id: "agents", href: "/leaderboard", label: "Agents" },
    { id: "league", href: "/league", label: "Open-model league" },
    ...(showArena ? [{ id: "arena" as const, href: "/arena", label: "Arena" }] : []),
  ];
  return (
    <nav aria-label="Leaderboards" className="mb-6 flex gap-1 border-b border-border">
      {tabs.map((t) => (
        <Link
          key={t.id}
          href={t.href}
          aria-current={active === t.id ? "page" : undefined}
          className={cn(
            "-mb-px inline-flex min-h-11 items-center border-b-2 px-3 font-mono text-sm transition-colors",
            active === t.id ? "border-primary text-fg" : "border-transparent text-muted hover:text-fg",
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
