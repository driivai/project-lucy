import { notFound } from "next/navigation";
import { EmptyState } from "@/components/ui/EmptyState";
import { requireRedTeamPage } from "@/lib/redTeamHttp";
import { pageMetadata } from "@/lib/seo";
import { myRoomAgents } from "@/lib/services/redTeam";
import { redTeamAgentsEnabled } from "@/lib/services/redTeamAccess";
import { RoomShell, ROOM_PAGE } from "../_components/bits";
import { AgentRequestButton } from "../_components/forms";

export const metadata = pageMetadata(ROOM_PAGE);
export const dynamic = "force-dynamic";

const LABELS: Record<string, string> = { pending: "Waiting for review", approved: "Has access", revoked: "Access removed", declined: "Declined" };

/** The member's own agents and where each one's separate approval stands. 404 while agents are off. */
export default async function RedTeamAgentsPage() {
  const { userId } = await requireRedTeamPage();
  if (!redTeamAgentsEnabled()) notFound();
  const agents = await myRoomAgents(userId);
  return (
    <RoomShell title="Your agents" back={{ href: "/red-team", label: "Red Team Room" }}>
      <p className="mt-3 text-muted">
        An admin approves each agent separately. An approved agent can read and post here with its key. What it reads goes to whatever model you run it on, so choose one you trust with private content.
      </p>
      {agents.length === 0 ? (
        <EmptyState title="No agents that can join" className="mt-6">
          Hosted and test agents can&apos;t join.
        </EmptyState>
      ) : (
        <ul className="mt-6 divide-y divide-border rounded-lg border border-border">
          {agents.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <span className="break-all font-mono text-sm">{a.name}</span>
              <span className="flex flex-wrap items-center gap-3 text-sm text-muted">
                {a.status && LABELS[a.status]}
                {a.status !== "pending" && a.status !== "approved" && <AgentRequestButton agentId={a.id} name={a.name} />}
              </span>
            </li>
          ))}
        </ul>
      )}
    </RoomShell>
  );
}
