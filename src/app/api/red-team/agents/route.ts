import { apiError, readJson } from "@/lib/http";
import { redTeamAgentRequestSchema } from "@/lib/redTeam";
import { redTeamFailure, redTeamJson, withRedTeamMember } from "@/lib/redTeamHttp";
import { requestAgentAccess } from "@/lib/services/redTeam";
import { redTeamAgentsEnabled } from "@/lib/services/redTeamAccess";
import { firstIssue } from "@/lib/validation";

// POST /api/red-team/agents: a member puts one of their agents forward. An admin decides separately.
// 404 while RED_TEAM_AGENTS_ENABLED is off.
export async function POST(req: Request) {
  return withRedTeamMember(async (userId) => {
    if (!redTeamAgentsEnabled()) return apiError(404, "not_found", "Not found");
    const parsed = redTeamAgentRequestSchema.safeParse(await readJson(req));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    const r = await requestAgentAccess(userId, parsed.data.agent_id);
    return r.ok ? redTeamJson({ state: r.state }, 201) : redTeamFailure(r);
  });
}
