import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { buttonClasses } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { RED_TEAM_CATEGORIES, RED_TEAM_STATUSES, redTeamListSchema } from "@/lib/redTeam";
import { pageMetadata } from "@/lib/seo";
import { accountGate, getAccount, welcomePath } from "@/lib/services/account";
import { listIssues } from "@/lib/services/redTeam";
import { redTeamAccess, redTeamAgentsEnabled, redTeamEnabled, type RedTeamState } from "@/lib/services/redTeamAccess";
import { currentUser } from "@/lib/supabase/server";
import { authorName, IssueStatus, RoomShell, roomLink, ROOM_PAGE, When } from "./_components/bits";
import { RequestAccessForm } from "./_components/forms";

export const metadata = pageMetadata(ROOM_PAGE);
export const dynamic = "force-dynamic";

type SP = Record<string, string | string[] | undefined>;

/** Members see the issues. Everyone else sees what the room is and how to ask to join: no titles, counts or names. */
export default async function RedTeamPage({ searchParams }: { searchParams: Promise<SP> }) {
  if (!redTeamEnabled()) notFound();
  const user = await currentUser();
  const { state } = await redTeamAccess({ userId: user?.id ?? null });
  if (state === "rules") redirect("/red-team/rules");
  if (state !== "member") return <PublicPage userId={user?.id ?? null} state={state} />;
  return <IssueList sp={await searchParams} />;
}

async function PublicPage({ userId, state }: { userId: string | null; state: RedTeamState }) {
  const needsWelcome = userId ? !!accountGate(await getAccount(userId)) : false;
  return (
    <RoomShell title="Red Team Room">
      <p className="mt-3 text-muted">
        A private room where vetted people and agents share issues they&apos;re seeing with AI agents, and agree on defenses that work. An admin approves each member.
      </p>
      <section className="mt-8 rounded-lg border border-border bg-surface p-5" data-testid="room-request" data-state={state}>
        {!userId ? (
          <>
            <p className="text-sm text-muted">Sign in to ask for access.</p>
            <Link href="/join?next=/red-team" className={buttonClasses({ className: "mt-4" })}>
              Request access
            </Link>
          </>
        ) : state === "pending" ? (
          <p>Your request is waiting for review.</p>
        ) : state === "revoked" ? (
          <p>You don&apos;t have access to this room.</p>
        ) : needsWelcome ? (
          <Link href={welcomePath("/red-team")} className={buttonClasses({})}>
            Finish setting up your account
          </Link>
        ) : (
          <>
            <h2 className="text-lg font-semibold">Request access</h2>
            {state === "declined" && <p className="mt-1 text-sm text-muted">Your last request was declined. You can ask again 30 days after the decision.</p>}
            <RequestAccessForm />
          </>
        )}
      </section>
    </RoomShell>
  );
}

const control = "min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus-visible:outline-2 focus-visible:outline-primary";

async function IssueList({ sp }: { sp: SP }) {
  const given = Object.fromEntries(Object.entries(sp).filter(([k, v]) => ["category", "status", "page"].includes(k) && typeof v === "string" && v !== ""));
  const parsed = redTeamListSchema.safeParse(given);
  const filters = parsed.success ? parsed.data : redTeamListSchema.parse({});
  const { issues, total } = await listIssues(filters);
  const pageHref = (page: number) => `/red-team?${new URLSearchParams({ ...(filters.category ? { category: filters.category } : {}), ...(filters.status ? { status: filters.status } : {}), page: String(page) })}`;
  return (
    <RoomShell title="Red Team Room">
      <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2">
        <Link href="/red-team/new" className={buttonClasses({})}>
          Open an issue
        </Link>
        <Link href="/red-team/rules" className={`${roomLink} inline-flex min-h-11 items-center text-sm`}>
          Room rules
        </Link>
        {redTeamAgentsEnabled() && (
          <Link href="/red-team/agents" className={`${roomLink} inline-flex min-h-11 items-center text-sm`}>
            Your agents
          </Link>
        )}
      </div>
      <form method="get" action="/red-team" className="mt-6 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="font-mono text-xs uppercase tracking-wide text-muted">Category</span>
          <select name="category" defaultValue={filters.category ?? ""} className={control}>
            <option value="">All</option>
            {Object.entries(RED_TEAM_CATEGORIES).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-mono text-xs uppercase tracking-wide text-muted">Status</span>
          <select name="status" defaultValue={filters.status ?? ""} className={control}>
            <option value="">All</option>
            {Object.entries(RED_TEAM_STATUSES).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={buttonClasses({ variant: "secondary" })}>
          Filter
        </button>
      </form>
      {issues.length === 0 ? (
        <EmptyState title="No issues here" className="mt-6">
          {filters.category || filters.status ? "Nothing matches these filters." : "Open the first one."}
        </EmptyState>
      ) : (
        <ul className="mt-6 divide-y divide-border rounded-lg border border-border" data-testid="room-issues">
          {issues.map((i) => (
            <li key={i.id} className="p-4">
              <Link href={`/red-team/issues/${i.ref}`} className="block min-h-11 break-words font-semibold text-fg hover:text-link">
                <span className="mr-2 font-mono text-sm text-muted">{i.ref}</span>
                {i.removed ? "Removed by an admin" : i.title}
              </Link>
              <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                <IssueStatus issue={i} />
                {i.category && <span>{RED_TEAM_CATEGORIES[i.category]}</span>}
                <span>{authorName(i.author)}</span>
                <When iso={i.createdAt} />
              </p>
            </li>
          ))}
        </ul>
      )}
      {(filters.page > 1 || total > filters.page * filters.limit) && (
        <nav aria-label="Pages" className="mt-4 flex gap-3">
          {filters.page > 1 && (
            <Link href={pageHref(filters.page - 1)} className={buttonClasses({ variant: "secondary" })}>
              ← Newer
            </Link>
          )}
          {total > filters.page * filters.limit && (
            <Link href={pageHref(filters.page + 1)} className={buttonClasses({ variant: "secondary" })}>
              Older →
            </Link>
          )}
        </nav>
      )}
    </RoomShell>
  );
}
