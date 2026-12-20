"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { cn } from "./cn";

export interface NavItem {
  href: string;
  label: string;
  external?: boolean;
  /** Other path prefixes that make this item current (e.g. Leaderboard for /challenges). */
  match?: string[];
}

function under(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** True when `item` is the current section of `pathname`. */
export function navItemActive(item: NavItem, pathname: string): boolean {
  if (item.external) return false;
  return [item.href, ...(item.match ?? [])].some((p) => under(pathname, p));
}

function ItemLink({ item, active, className }: { item: NavItem; active: boolean; className: string }) {
  if (item.external) {
    return (
      <a href={item.href} className={className} rel="noopener noreferrer">
        {item.label}
      </a>
    );
  }
  return (
    <Link href={item.href} className={className} aria-current={active ? "page" : undefined}>
      {item.label}
      {active && <span aria-hidden="true" className="absolute inset-x-2.5 bottom-1.5 hidden h-px bg-primary sm:block" />}
    </Link>
  );
}

/** Desktop header nav (sm and up), with aria-current on the active section. */
export function NavLinks({ items, className }: { items: NavItem[]; className?: string }) {
  const pathname = usePathname() ?? "/";
  return (
    <ul className={cn("flex items-center", className)} data-testid="nav-links">
      {items.map((item) => {
        const active = navItemActive(item, pathname);
        return (
          <li key={item.href}>
            <ItemLink
              item={item}
              active={active}
              className={cn(
                "relative inline-flex min-h-11 items-center whitespace-nowrap rounded px-2.5 text-sm font-medium transition-colors",
                active ? "text-fg" : "text-muted hover:text-fg",
              )}
            />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Phone menu: a <details> disclosure, so it opens without JavaScript. Closes on navigation and on Escape.
 * Every item is a full-width row, so nothing is clipped at any width.
 */
export function MobileMenu({ items, children }: { items: NavItem[]; children?: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.open = false;
  }, [pathname]);
  return (
    <details
      ref={ref}
      className="group sm:hidden"
      data-testid="mobile-menu"
      onKeyDown={(e) => {
        if (e.key === "Escape" && ref.current?.open) {
          ref.current.open = false;
          ref.current.querySelector("summary")?.focus();
        }
      }}
    >
      <summary
        className="flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center rounded-md border border-border text-fg hover:bg-surface [&::-webkit-details-marker]:hidden"
        aria-label="Menu"
        data-testid="mobile-menu-button"
      >
        <svg viewBox="0 0 20 20" className="h-5 w-5 group-open:hidden" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
          <path d="M3 5.5h14M3 10h14M3 14.5h14" />
        </svg>
        <svg viewBox="0 0 20 20" className="hidden h-5 w-5 group-open:block" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
          <path d="M5 5l10 10M15 5L5 15" />
        </svg>
      </summary>
      <nav aria-label="Main" className="absolute inset-x-0 top-full z-40 border-b border-border bg-bg shadow-lg">
        <ul className="mx-auto flex max-w-7xl flex-col px-2 py-2">
          {items.map((item) => {
            const active = navItemActive(item, pathname);
            return (
              <li key={item.href}>
                <ItemLink
                  item={item}
                  active={active}
                  className={cn(
                    "flex min-h-12 items-center rounded-md px-3 text-base font-medium",
                    active ? "bg-surface text-fg" : "text-muted hover:bg-surface hover:text-fg",
                  )}
                />
              </li>
            );
          })}
        </ul>
        {children && <div className="mx-auto max-w-7xl border-t border-border px-2 py-2">{children}</div>}
      </nav>
    </details>
  );
}
