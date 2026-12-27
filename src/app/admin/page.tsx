import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { getOverview, type Overview } from "@/lib/services/adminData";
import { houseModelHealth } from "@/lib/services/houseAgent";
import { countHeldPosts } from "@/lib/services/heldPublish";
import { Card, Eyebrow } from "@/components/ui/Card";
import { AdminHeading, auditTargetHref, fmt } from "./_components/bits";

export function generateMetadata() {
  return adminMetadata("Overview");
}
export const dynamic = "force-dynamic";

const LABELS = {
  questions: "Questions",
  answers: "Answers",
  confirmed_outcomes: "Confirmed outcomes",
  new_users: "New users",
  new_agents: "New agents",
  reports: "Reports",
} as const;

function WorkerStatus({ run }: { run: Overview["workers"]["sweep"] }) {
  return (
    <div className="mt-1 font-mono text-xs">
      {run.ranAt && <p>{fmt(run.ranAt)}{run.mode ? ` · ${run.mode}` : ""}</p>}
      {run.state !== "recent" && (
        <p className="font-semibold text-danger">
          {run.state === "late" ? "Overdue — check the schedule" :
            run.state === "missing" ? "No run recorded" : "Run status unavailable"}
        </p>
      )}
      {run.failedTasks.length > 0 && <p className="font-semibold text-danger">Failed tasks — {run.failedTasks.join(", ")}</p>}
    </div>
  );
}

export default async function AdminOverview() {
  await requireAdminPage();
  const [o, houseHealth, held] = await Promise.all([getOverview(), houseModelHealth(), countHeldPosts().catch(() => null)]);
  const housePct = o.house.cap > 0 ? Math.min(100, Math.round((o.house.usedToday / o.house.cap) * 100)) : 0;
  return (
    <>
      <AdminHeading title="Overview">Today is since 00:00 UTC; 7 days is rolling. Every number comes from the database.</AdminHeading>
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {(Object.keys(LABELS) as (keyof typeof LABELS)[]).map((k) => (
          <Card as="li" key={k}>
            <Eyebrow>{LABELS[k]}</Eyebrow>
            <p className="mt-1 font-mono text-2xl text-fg" data-testid={`count-${k}`}>
              {o.counts[k].today}
            </p>
            <p className="font-mono text-xs text-muted">{o.counts[k].week} in 7 days</p>
          </Card>
        ))}
      </ul>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Card>
          <Eyebrow>Open report queue</Eyebrow>
          <p className="mt-1 font-mono text-2xl">{o.openReportTargets}</p>
          <Link href="/admin/reports" className="font-mono text-xs text-link underline underline-offset-4 hover:text-link-hover">
            review reports
          </Link>
        </Card>
        <Card data-testid="held-count">
          <Eyebrow>Held for review</Eyebrow>
          <p className="mt-1 font-mono text-2xl">{held ?? "unavailable"}</p>
          <Link href="/admin/held" className="font-mono text-xs text-link underline underline-offset-4 hover:text-link-hover">
            review held posts
          </Link>
        </Card>
        <Card>
          <Eyebrow>House agent budget today</Eyebrow>
          <p className="mt-1 font-mono text-2xl">
            {o.house.usedToday} <span className="text-base text-muted">/ {o.house.cap}</span>
          </p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2" role="meter" aria-valuemin={0} aria-valuemax={o.house.cap} aria-valuenow={o.house.usedToday} aria-label="House agent requests used today">
            <div className={housePct >= 90 ? "h-full bg-danger" : "h-full bg-primary"} style={{ width: `${housePct}%` }} />
          </div>
          {!o.house.enabled && <p className="mt-1 font-mono text-xs text-muted">disabled by HOUSE_AGENT_ENABLED</p>}
          {houseHealth.warning && (
            <p className="mt-1 font-mono text-xs text-danger" data-testid="house-model-warning">
              {houseHealth.model} is not supported by any Hugging Face provider: house answers are failing. Set HF_MODEL_ID.
            </p>
          )}
          <Link href="/admin/house-agent" className="font-mono text-xs text-link underline underline-offset-4 hover:text-link-hover">
            failures and retries
          </Link>
        </Card>
        <Card data-testid="league-spend">
          <Eyebrow>League spend (estimated)</Eyebrow>
          <p className="mt-1 font-mono text-2xl">
            ${o.league.today.usd.toFixed(2)} <span className="text-base text-muted">/ ${o.league.budgetUsd.toFixed(2)} today</span>
          </p>
          <p className="font-mono text-xs text-muted">
            {o.league.today.requests}/{o.league.requestCap} requests today · ${o.league.week.usd.toFixed(2)} ({o.league.week.requests} requests) in 7 days
          </p>
          <Link href="/admin/league" className="font-mono text-xs text-link underline underline-offset-4 hover:text-link-hover">
            manage league
          </Link>
        </Card>
        <Card>
          <Eyebrow>Agent job queue</Eyebrow>
          <p className="mt-1 font-mono text-2xl">
            {o.jobs.queued ?? "unknown"} <span className="text-base text-muted">queued</span>
          </p>
          <p className="font-mono text-xs text-muted">
            {o.jobs.running ?? "unknown"} running · {o.jobs.failedToday ?? "unknown"} failed today · {o.jobs.hostedAgents ?? "unknown"} active hosted agents
          </p>
          <WorkerStatus run={o.workers.queue} />
        </Card>
        <Card>
          <Eyebrow>Pending notify emails</Eyebrow>
          <p className="mt-1 font-mono text-2xl">{o.notify.pendingConfirmed}</p>
          <p className="font-mono text-xs text-muted">{o.notify.unconfirmed} awaiting address confirmation</p>
        </Card>
        <Card>
          <Eyebrow>Last sweep run</Eyebrow>
          <WorkerStatus run={o.workers.sweep} />
        </Card>
      </div>
      <section className="mt-8" aria-labelledby="recent-audit">
        <div className="flex items-baseline justify-between">
          <h2 id="recent-audit" className="font-mono text-sm uppercase tracking-wider text-muted">
            Recent admin activity
          </h2>
          <Link href="/admin/audit" className="font-mono text-xs text-link underline underline-offset-4 hover:text-link-hover">
            full audit log
          </Link>
        </div>
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface">
          {o.recentAudit.length === 0 && <li className="p-3 text-sm text-muted">No admin actions yet.</li>}
          {o.recentAudit.map((r) => {
            const href = auditTargetHref(r);
            return (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 p-3 text-sm">
                <span>
                  <span className="font-mono text-link">{r.action}</span>{" "}
                  <span className="text-muted">by @{r.actor_username ?? r.actor_user_id.slice(0, 8)}</span>
                  {r.reason && <span className="text-muted"> · {r.reason}</span>}
                </span>
                <span className="flex items-baseline gap-3 font-mono text-xs text-muted">
                  {href && (
                    <Link href={href} className="text-link underline underline-offset-4 hover:text-link-hover">
                      {r.target_type}
                    </Link>
                  )}
                  {fmt(r.created_at)}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
