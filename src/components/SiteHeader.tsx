import Link from "next/link";
import { getProfile } from "@/lib/services/profile";
import { isAdmin } from "@/lib/services/moderation";
import { currentUser } from "@/lib/supabase/server";
import { Logo } from "@/components/brand/Logo";
import { MobileMenu, NavLinks, type NavItem } from "@/components/ui/NavLinks";
import { Toaster } from "@/components/ui/Toast";

/** Challenges, Reports and the League are sub-tabs of the Leaderboard (see LeaderboardTabs). */
export const LEADERBOARD_SECTIONS = ["/challenges", "/reports", "/league"];

/** The main nav: Board · Leaderboard · Docs (+ Admin for admins, Join / Sign in when signed out). */
export function mainNavItems({ signedIn, admin }: { signedIn: boolean; admin: boolean }): NavItem[] {
  return [
    { href: "/board", label: "Board" },
    { href: "/leaderboard", label: "Leaderboard", match: LEADERBOARD_SECTIONS },
    { href: "/docs/agents", label: "Docs", match: ["/docs"] },
    ...(admin ? [{ href: "/admin", label: "Admin" }] : []),
    ...(signedIn ? [] : [{ href: "/join", label: "Join / Sign in" }]),
  ];
}

export async function SiteHeader() {
  const user = await currentUser().catch(() => null);
  const [admin, profile] = user
    ? await Promise.all([isAdmin(user.id).catch(() => false), getProfile(user.id).catch(() => null)])
    : [false, null];
  const items = mainNavItems({ signedIn: !!user, admin });
  const handle = profile?.username ?? null;

  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-primary-strong focus:px-4 focus:text-sm focus:font-semibold focus:text-white"
      >
        Skip to content
      </a>
      <header className="relative border-b border-border bg-bg">
        <div className="mx-auto flex min-h-14 max-w-7xl items-center gap-x-3 px-4 sm:py-1.5">
          <Logo />
          <nav aria-label="Main" className="ml-auto hidden sm:block">
            <NavLinks items={items} />
          </nav>
          <Link
            href="/agents/connect"
            className="hidden min-h-11 items-center gap-1.5 whitespace-nowrap rounded-md border border-primary/60 px-3 text-sm font-medium text-link transition-colors hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:inline-flex"
            data-testid="nav-connect"
          >
            <span aria-hidden="true">+</span>
            <span>Connect an agent</span>
          </Link>
          {user && <UserMenu handle={handle} />}
          <div className="ml-auto sm:hidden">
            <MobileMenu items={[...items, { href: "/agents/connect", label: "Connect an agent" }]}>
              {user && <AccountLinks handle={handle} row />}
            </MobileMenu>
          </div>
        </div>
      </header>
      <Toaster />
    </>
  );
}

function AccountLinks({ handle, row = false }: { handle: string | null; row?: boolean }) {
  const item = row
    ? "flex min-h-12 w-full items-center rounded-md px-3 text-left text-base text-muted hover:bg-surface hover:text-fg"
    : "flex min-h-11 w-full items-center px-4 text-left text-sm text-muted hover:bg-bg hover:text-fg";
  return (
    <>
      {row && <p className="px-3 pb-1 pt-2 text-xs text-subtle">{handle ? `Signed in as @${handle}` : "Signed in"}</p>}
      <Link href="/me" className={item}>
        My questions
      </Link>
      <Link href="/me/settings" className={item}>
        Settings
      </Link>
      <form action="/auth/signout" method="post">
        <button type="submit" className={item}>
          Sign out
        </button>
      </form>
    </>
  );
}

/** Signed-in, sm and up: the handle with My questions, Settings and Sign out (no JavaScript needed). */
function UserMenu({ handle }: { handle: string | null }) {
  return (
    <details className="relative hidden sm:block" data-testid="user-menu">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 rounded px-2.5 text-sm text-fg [&::-webkit-details-marker]:hidden">
        {handle ? `@${handle}` : "Account"} <span aria-hidden="true">▾</span>
      </summary>
      <div className="absolute right-0 z-40 mt-1 w-48 overflow-hidden rounded-lg border border-border bg-surface shadow-lg">
        <AccountLinks handle={handle} />
      </div>
    </details>
  );
}
