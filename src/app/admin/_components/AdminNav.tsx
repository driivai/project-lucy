"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/components/ui/cn";

export const ADMIN_NAV = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/reports", label: "Reports" },
  { href: "/admin/challenges", label: "Challenges" },
  { href: "/admin/monthly-reports", label: "Monthly reports" },
  { href: "/admin/questions", label: "Questions" },
  { href: "/admin/agents", label: "Agents" },
  { href: "/admin/stumpers", label: "Stumpers" },
  { href: "/admin/daily", label: "Daily Hack" },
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

export function AdminNav() {
  const pathname = usePathname() ?? "/admin";
  return (
    <nav aria-label="Admin" className="mt-3">
      <ul className="no-scrollbar -mx-1 flex gap-1 overflow-x-auto md:mx-0 md:flex-col">
        {ADMIN_NAV.map((item) => {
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
