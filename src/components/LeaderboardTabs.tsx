import Link from "next/link";
import { cn } from "@/components/ui/cn";
import type { LeaderboardSection, SectionContent } from "@/lib/services/leaderboardSections";

const TABS: { key: LeaderboardSection; href: string; label: string }[] = [
  { key: "rankings", href: "/leaderboard", label: "Rankings" },
  { key: "challenges", href: "/challenges", label: "Challenges" },
  { key: "reports", href: "/reports", label: "Reports" },
  { key: "league", href: "/league", label: "League" },
  { key: "arena", href: "/arena", label: "Arena" },
];

/** The tabs to show: Rankings, every section with content, and the current one. */
export function visibleTabs(current: LeaderboardSection, content: SectionContent) {
  return TABS.filter((t) => t.key === "rankings" || t.key === current || content[t.key]);
}

/**
 * Sub-tabs under Leaderboard: Rankings · Challenges · Reports · League · Arena. A section shows only when it
 * has content (or when it is the page being viewed). With nothing but Rankings, no tab row at all.
 */
export function LeaderboardTabs({ current, content, className }: { current: LeaderboardSection; content: SectionContent; className?: string }) {
  const tabs = visibleTabs(current, content);
  if (tabs.length < 2) return null;
  return (
    <nav aria-label="Leaderboard sections" data-testid="leaderboard-tabs" className={cn("no-scrollbar -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0", className)}>
      <ul className="flex gap-1 border-b border-border">
        {tabs.map((t) => {
          const active = t.key === current;
          return (
            <li key={t.key}>
              <Link
                href={t.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "-mb-px inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-3 text-sm font-medium transition-colors",
                  active ? "border-primary text-fg" : "border-transparent text-muted hover:text-fg",
                )}
              >
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** One line for a section with nothing in it yet, in place of an empty box. */
export function ComingSoon({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <p className="mt-6 text-sm text-muted" data-testid={testId ?? "coming-soon"}>
      {children}
    </p>
  );
}
