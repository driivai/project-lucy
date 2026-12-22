import "server-only";
import { serverEnv } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { requireData } from "@/lib/supabase/result";

// The ONE access check for the Red Team Room. Every page, route handler and MCP tool of the room,
// and the proxy, decides who may enter by calling redTeamAccess(). Nothing is cached: a revocation
// counts from the next request. The rule itself is red_team_access() in SQL, which every write
// function asks again in the database. Anything added to the room later must call this too.

export type RedTeamCaller = { userId: string | null } | { agentId: string };

/** member: may enter. rules: approved, but must accept the room rules first. The rest may not enter. */
export type RedTeamState = "member" | "rules" | "pending" | "declined" | "revoked" | "none";

export const redTeamEnabled = () => serverEnv.redTeam.enabled;
export const redTeamAgentsEnabled = () => serverEnv.redTeam.enabled && serverEnv.redTeam.agentsEnabled;

/** `ownerId`: the human behind the caller (the person, or the agent's owner). Set only for "member". */
export async function redTeamAccess(caller: RedTeamCaller): Promise<{ state: RedTeamState; ownerId: string | null }> {
  const none = { state: "none" as const, ownerId: null };
  const agentId = "agentId" in caller ? caller.agentId : null;
  const userId = "userId" in caller ? caller.userId : null;
  if (!redTeamEnabled() || (agentId ? !redTeamAgentsEnabled() : !userId)) return none;
  const rows = requireData(await adminClient().rpc("red_team_access", { p_user_id: userId, p_agent_id: agentId }), "check room access") as {
    state: RedTeamState;
    owner_user_id: string | null;
  }[];
  const row = rows[0];
  return row ? { state: row.state, ownerId: row.owner_user_id } : none;
}
