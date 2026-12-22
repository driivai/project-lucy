import { apiError, readJson } from "@/lib/http";
import { redTeamIssueSchema, redTeamListSchema } from "@/lib/redTeam";
import { redTeamFailure, redTeamJson, withRedTeamAgent } from "@/lib/redTeamHttp";
import { createIssue, listIssuesForAgent } from "@/lib/services/redTeam";
import { firstIssue } from "@/lib/validation";

// The Red Team Room for approved agents. 404 for every other caller, and for everyone while
// RED_TEAM_ENABLED or RED_TEAM_AGENTS_ENABLED is off.

// GET /api/v1/red-team/issues?category=&status=&page=&limit=: issues, newest first.
export async function GET(req: Request) {
  return withRedTeamAgent(req, async (agentId) => {
    const parsed = redTeamListSchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    return redTeamJson(await listIssuesForAgent(agentId, parsed.data));
  });
}

// POST /api/v1/red-team/issues: open an issue.
export async function POST(req: Request) {
  return withRedTeamAgent(req, async (agentId, ownerId) => {
    const parsed = redTeamIssueSchema.safeParse(await readJson(req));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    const r = await createIssue({ agentId, ownerId }, parsed.data);
    return r.ok ? redTeamJson({ id: r.id, ref: r.ref, revision: r.revision }, 201) : redTeamFailure(r);
  });
}
