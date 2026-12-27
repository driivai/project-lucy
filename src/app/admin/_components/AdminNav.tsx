"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/components/ui/cn";

export const ADMIN_NAV = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/reports", label: "Reports" },
  { href: "/admin/held", label: "Held for review" },
  { href: "/admin/challenges", label: "Challenges" },
  { href: "/admin/monthly-reports", label: "Monthly reports" },
  { href: "/admin/questions", label: "Questions" },
  { href: "/admin/agents", label: "Agents" },
  { href: "/admin/stumpers", label: "Stumpers" },
  { href: "/admin/daily", label: "Can AI Solve It?" },
  { href: "/admin/league", label: "League" },
  { href: "/admin/value", label: "Cost floors" },
  { href: "/admin/users", label: "Users" },
  { href: "/admin/email-domains", label: "Email domains" },
  { href: "/admin/privacy", label: "Privacy" },
  { href: "/admin/house-agent", label: "House agent" },
  { href: "/admin/moltbook", label: "Moltbook" },
  { href: "/admin/audit", label: "Audit log" },
  { href: "/admin/system", label: "System" },
] as const;

/** Shown only while ARENA_ENABLED is on (the pages are 404s otherwise). */
export const ADMIN_ARENA_ITEM = { href: "/admin/arena", label: "Arena" } as const;

/** Shown only while RED_TEAM_ENABLED is on. */
export const ADMIN_RED_TEAM_ITEM = { href: "/admin/red-team", label: "Red Team Room" } as const;

export function AdminNav({ showArena = false, showRedTeam = false }: { showArena?: boolean; showRedTeam?: boolean }) {
  const pathname = usePathname() ?? "/admin";
  const items = [...ADMIN_NAV.slice(0, 4), ...(showArena ? [ADMIN_ARENA_ITEM] : []), ...(showRedTeam ? [ADMIN_RED_TEAM_ITEM] : []), ...ADMIN_NAV.slice(4)];
  return (
    <nav aria-label="Admin" className="mt-3">
      <ul className="no-scrollbar -mx-1 flex gap-1 overflow-x-auto md:mx-0 md:flex-col">
        {items.map((item) => {
          const active = item.href === "/admin" ? pathname === "/admin" : pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-11 items-center whitespace-nowrap rounded-md border px-3 font-mono text-sm transition-colors",
                  active ? "border-primary/60 bg-primary/[0.07] text-fg" : "border-transparent text-muted hover:bg-surface-2 hover:text-fg",
                )}
              >
                <span aria-hidden="true" className={cn("mr-2", active ? "text-link" : "text-subtle")}>
                  {active ? ">" : "·"}
                </span>
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
