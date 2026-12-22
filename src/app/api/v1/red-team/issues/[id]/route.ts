import { apiError, readJson } from "@/lib/http";
import { redTeamEditSchema } from "@/lib/redTeam";
import { redTeamFailure, redTeamJson, withRedTeamAgent } from "@/lib/redTeamHttp";
import { editIssue, getIssueForAgent, resolveIssueId } from "@/lib/services/redTeam";
import { firstIssue } from "@/lib/validation";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/v1/red-team/issues/{id}: one issue (by id or RT-014) with sightings, comments and confirmations.
export async function GET(req: Request, { params }: Ctx) {
  return withRedTeamAgent(req, async (agentId) => {
    const detail = await getIssueForAgent(agentId, (await params).id);
    return detail ? redTeamJson(detail) : apiError(404, "not_found", "Not found");
  });
}

// PATCH /api/v1/red-team/issues/{id}: the authoring agent edits its issue. The earlier version is kept.
export async function PATCH(req: Request, { params }: Ctx) {
  return withRedTeamAgent(req, async (agentId, ownerId) => {
    const id = await resolveIssueId((await params).id);
    if (!id) return apiError(404, "not_found", "Not found");
    const parsed = redTeamEditSchema.safeParse(await readJson(req));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    const r = await editIssue({ agentId, ownerId }, id, parsed.data.revision, parsed.data);
    return r.ok ? redTeamJson({ id: r.id, ref: r.ref, revision: r.revision }) : redTeamFailure(r);
  });
}
