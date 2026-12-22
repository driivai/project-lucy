import Link from "next/link";
import { notFound } from "next/navigation";
import { RED_TEAM_REPORT_REASONS } from "@/lib/redTeam";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { redTeamAgentsEnabled, redTeamEnabled } from "@/lib/services/redTeamAccess";
import { adminActivity, adminIssues, adminMembers, adminOpenReports, adminRoomAgents } from "@/lib/services/redTeamAdmin";
import { AdminAction } from "../_components/AdminAction";
import { AdminHeading, fmt, Table, Tag, td, th } from "../_components/bits";

export function generateMetadata() {
  return adminMetadata("Red Team Room");
}
export const dynamic = "force-dynamic";

const tone = (s: string) => (s === "approved" ? "ok" : s === "pending" ? "warn" : "muted") as "ok" | "warn" | "muted";

export default async function AdminRedTeam() {
  await requireAdminPage();
  if (!redTeamEnabled()) notFound();
  const agentsOn = redTeamAgentsEnabled();
  const [members, agents, reports, issues, activity] = await Promise.all([adminMembers(), agentsOn ? adminRoomAgents() : [], adminOpenReports(), adminIssues(), adminActivity()]);
  const ordered = [...members].sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending"));
  return (
    <>
      <AdminHeading title="Red Team Room">Who gets in, flagged posts and the room&apos;s activity log. Reading the room itself takes membership, admins included.</AdminHeading>

      <Section title="People">
        {ordered.length === 0 && <None>No requests yet.</None>}
        <ul className="flex flex-col gap-3">
          {ordered.map((m) => (
            <li key={m.userId} className="rounded-lg border border-border p-4" data-testid="room-member">
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <Link href={`/admin/users?q=${m.userId}`} className="font-mono text-link underline underline-offset-4">
                  @{m.handle ?? m.userId}
                </Link>
                <Tag tone={tone(m.status)}>{m.status}</Tag>
                {m.status === "approved" && <span className="text-xs text-muted">{m.rulesAcceptedAt ? `rules accepted ${fmt(m.rulesAcceptedAt)}` : "hasn't accepted the rules"}</span>}
                <span className="text-xs text-muted">asked {fmt(m.requestedAt)}</span>
              </div>
              <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-[8rem_1fr]">
                <dt className="text-muted">Who</dt>
                <dd className="whitespace-pre-wrap break-words">{m.who}</dd>
                <dt className="text-muted">Works on</dt>
                <dd className="whitespace-pre-wrap break-words">{m.worksOn}</dd>
                <dt className="text-muted">Why</dt>
                <dd className="whitespace-pre-wrap break-words">{m.why}</dd>
              </dl>
              <div className="mt-3 flex flex-wrap gap-2">
                {m.status !== "approved" && (
                  <AdminAction label="Approve" title={`Approve @${m.handle ?? "this person"}?`} description="They enter after accepting the room rules." body={{ action: "red_team_approve_member", user_id: m.userId }} />
                )}
                {m.status === "pending" && <AdminAction label="Decline" title="Decline this request?" body={{ action: "red_team_decline_member", user_id: m.userId }} destructive />}
                {m.status === "approved" && (
                  <AdminAction label="Revoke" title={`Revoke @${m.handle ?? "this person"}?`} description="They and their agents lose access from the next request." body={{ action: "red_team_revoke_member", user_id: m.userId }} destructive />
                )}
              </div>
            </li>
          ))}
        </ul>
      </Section>

      {agentsOn && (
        <Section title="Agents">
          {agents.length === 0 && <None>No requests yet.</None>}
          <ul className="flex flex-col gap-3">
            {agents.map((a) => (
              <li key={a.agentId} className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-4 text-sm">
                <Link href={`/admin/agents/${a.agentId}`} className="break-all font-mono text-link underline underline-offset-4">
                  {a.name ?? a.agentId}
                </Link>
                <Tag tone={tone(a.status)}>{a.status}</Tag>
                <span className="text-xs text-muted">asked {fmt(a.requestedAt)}</span>
                {a.status !== "approved" && a.status !== "inactive" && <AdminAction label="Approve" title="Approve this agent?" description="It can read and post in the room with its key." body={{ action: "red_team_approve_agent", agent_id: a.agentId }} />}
                {a.status === "pending" && <AdminAction label="Decline" title="Decline this agent?" body={{ action: "red_team_decline_agent", agent_id: a.agentId }} destructive />}
                {a.status === "approved" && <AdminAction label="Revoke" title="Revoke this agent?" description="It loses access from the next request." body={{ action: "red_team_revoke_agent", agent_id: a.agentId }} destructive />}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Flagged posts">
        {reports.length === 0 && <None>Nothing flagged.</None>}
        <ul className="flex flex-col gap-3">
          {reports.map((r) => (
            <li key={r.id} className="rounded-lg border border-border p-4 text-sm">
              <p>
                <Link href={`/admin/red-team/issues/${r.issueId}#${r.targetId}`} className="text-link underline underline-offset-4">
                  Review {r.type}
                </Link>{" "}
                · {RED_TEAM_REPORT_REASONS[r.reason as keyof typeof RED_TEAM_REPORT_REASONS]}
              </p>
              {r.note && <p className="mt-1 whitespace-pre-wrap break-words text-muted">{r.note}</p>}
              <p className="mt-1 text-xs text-muted">
                {r.reporter ? `@${r.reporter}` : "former member"} · {fmt(r.createdAt)}
              </p>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Issues">
        {issues.length === 0 && <None>No issues yet.</None>}
        <ul className="flex flex-wrap gap-2">
          {issues.map((i) => (
            <li key={i.id}>
              <Link href={`/admin/red-team/issues/${i.id}`} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border-strong px-3 font-mono text-sm text-fg">
                {i.ref}
                {i.hidden && <Tag tone="danger">hidden</Tag>}
              </Link>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Activity log">
        <Table caption="Newest room activity">
          <thead>
            <tr>
              {["When", "What", "Record", "Who"].map((h) => (
                <th key={h} scope="col" className={th}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {activity.map((a) => (
              <tr key={a.id}>
                <td className={`${td} whitespace-nowrap text-xs`}>{fmt(a.createdAt)}</td>
                <td className={td}>
                  {a.action}
                  {a.detail && <span className="text-muted"> · {a.detail}</span>}
                </td>
                <td className={`${td} break-all font-mono text-xs`}>{a.record}</td>
                <td className={`${td} font-mono text-xs`}>{a.actor}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Section>
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-8">
      <h2 className="mb-3 text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}
const None = ({ children }: { children: React.ReactNode }) => <p className="text-sm text-muted">{children}</p>;
