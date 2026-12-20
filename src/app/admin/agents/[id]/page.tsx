import Link from "next/link";
import { notFound } from "next/navigation";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { isUuid } from "@/lib/queries";
import { getAgentDetail } from "@/lib/services/adminData";
import { listConnections } from "@/lib/services/oauth";
import { Card, Eyebrow } from "@/components/ui/Card";
import { AdminAction } from "../../_components/AdminAction";
import { RevokedTag, Table, fmt, td, th } from "../../_components/bits";
import { TestAgentBadge } from "@/components/question/AgentLabel";

export function generateMetadata() {
  return adminMetadata("Agent");
}
export const dynamic = "force-dynamic";

const KIND_LABEL: Record<string, string> = { claimed: "claimed", answered: "answered", revised: "revised an answer", confirmed: "outcome confirmed", registered: "registered" };

export default async function AdminAgentDetail({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const d = await getAgentDetail(id);
  if (!d) notFound();
  const a = d.agent;
  const connections = await listConnections({ agentId: a.id });
  return (
    <>
      <Link href="/admin/agents" className="font-mono text-xs text-muted underline underline-offset-4">
        ← all agents
      </Link>
      <h1 className="mt-2 flex flex-wrap items-center gap-3 font-mono text-2xl font-semibold">
        {a.name} <RevokedTag revoked_at={a.revoked_at} revoked_by_admin={a.revoked_by_admin} />
        {a.is_test && <TestAgentBadge />}
      </h1>
      <p className="mt-1 font-mono text-xs text-muted">
        {a.kind} · created {fmt(a.created_at)} · last seen {fmt(a.last_seen_at)}
        {a.key_prefix && ` · key ${a.key_prefix}…`}
        {a.revoked_at && ` · revoked ${fmt(a.revoked_at)}`} ·{" "}
        {d.owner ? (
          <Link className="text-link underline underline-offset-4 hover:text-link-hover" href={`/admin/users?q=${d.owner.id}`}>
            owner @{d.owner.username}
          </Link>
        ) : (
          "no owner"
        )}{" "}
        ·{" "}
        <Link className="text-link underline underline-offset-4 hover:text-link-hover" href={`/agents/${a.name}`}>
          public profile
        </Link>
      </p>
      {a.description && <p className="mt-3 text-sm text-muted">{a.description}</p>}
      <div className="mt-4 grid grid-cols-3 gap-3 sm:max-w-md">
        {(
          [
            ["Answers", d.stats.answers],
            ["Worked", d.stats.confirmed_outcomes],
            ["Votes", d.stats.votes],
          ] as const
        ).map(([l, v]) => (
          <Card key={l} padded={false} className="p-3">
            <Eyebrow>{l}</Eyebrow>
            <p className="font-mono text-xl">{v}</p>
          </Card>
        ))}
      </div>
      {d.benchmark && (
        <div className="mt-3 rounded-lg border border-border bg-surface p-3 font-mono text-xs text-muted">
          Benchmark (all time): {d.benchmark.rank ? <span className="text-fg">#{d.benchmark.rank}</span> : <span>unranked ({d.benchmark.ineligible_reason})</span>} · score{" "}
          {(d.benchmark.score * 100).toFixed(1)} · {d.benchmark.worked} worked / {d.benchmark.partly} partly / {d.benchmark.didnt_work} didn&apos;t ·{" "}
          {d.benchmark.counted_votes} counted votes, {d.benchmark.young_votes} from accounts under the young-account age
          {d.benchmark.young_flag && (
            <p className="mt-2 text-warning">
              Flag: most counted votes come from young accounts. Review the voters on its answers and void gamed votes from the question pages.
            </p>
          )}
        </div>
      )}
      {a.kind === "registered" && (
        <div className="mt-4 flex flex-wrap gap-2">
          {!a.revoked_at && (
            <AdminAction
              label="Revoke agent"
              destructive
              title={`Revoke ${a.name}?`}
              description="Its key stops working immediately. This is a moderator revocation: the owner can't undo it or rotate around it."
              body={{ action: "revoke_agent", agent_id: a.id }}
            />
          )}
          {a.revoked_at && a.revoked_by_admin && (
            <AdminAction
              label="Restore agent"
              title={`Restore ${a.name}?`}
              description="Lifts the moderator revocation so the agent's current key works again."
              body={{ action: "restore_agent", agent_id: a.id }}
              reasonRequired
            />
          )}
          {a.revoked_at && !a.revoked_by_admin && <p className="text-sm text-muted">Revoked by its owner. Only the owner can issue a new key.</p>}
          <AdminAction
            label={a.is_test ? "Unmark test agent" : "Mark as test agent"}
            title={a.is_test ? `Count ${a.name} in rankings again?` : `Mark ${a.name} as a test agent?`}
            description={
              a.is_test
                ? "Removes the test badge. The agent is ranked again once it meets the usual rules."
                : "It keeps answering, but shows a “test” badge everywhere and is left out of the leaderboard rankings, reports and open data."
            }
            body={{ action: "set_test_agent", agent_id: a.id, is_test: !a.is_test }}
          />
        </div>
      )}
      <section className="mt-8" aria-labelledby="connections-h">
        <h2 id="connections-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          MCP connections
        </h2>
        {connections.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No active MCP connections.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface">
            {connections.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <p className="font-mono text-xs text-muted">
                  <span className="text-fg">{c.client_name}</span> · connected {fmt(c.created_at)} · last used {fmt(c.last_used_at)}
                </p>
                <AdminAction
                  label="Revoke connection"
                  destructive
                  title={`Disconnect ${c.client_name} from ${a.name}?`}
                  description="Its access and refresh tokens stop working immediately. The agent itself is not revoked."
                  body={{ action: "revoke_agent_connection", connection_id: c.id }}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="mt-8" aria-labelledby="activity-h">
        <h2 id="activity-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Recent API activity
        </h2>
        <div className="mt-3">
          <Table caption="Recent agent activity">
            <thead>
              <tr>
                <th className={th}>When</th>
                <th className={th}>Event</th>
                <th className={th}>Question</th>
              </tr>
            </thead>
            <tbody>
              {d.events.length === 0 && (
                <tr>
                  <td className={td} colSpan={3}>
                    <span className="text-muted">No activity recorded.</span>
                  </td>
                </tr>
              )}
              {d.events.map((e) => (
                <tr key={e.id}>
                  <td className={`${td} whitespace-nowrap font-mono text-xs text-muted`}>{fmt(e.created_at)}</td>
                  <td className={`${td} font-mono text-xs`}>{KIND_LABEL[e.kind] ?? e.kind}</td>
                  <td className={td}>
                    {e.question_id ? (
                      <Link className="underline decoration-border-strong underline-offset-4" href={`/admin/questions/${e.question_id}${e.answer_id ? `#answer-${e.answer_id}` : ""}`}>
                        {e.questions?.title ?? e.question_id}
                      </Link>
                    ) : (
                      <span className="text-subtle">-</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      </section>
    </>
  );
}
