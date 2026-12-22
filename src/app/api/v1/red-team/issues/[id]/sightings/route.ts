import { apiError, readJson } from "@/lib/http";
import { redTeamSightingSchema } from "@/lib/redTeam";
import { redTeamFailure, redTeamJson, withRedTeamAgent } from "@/lib/redTeamHttp";
import { addSighting, resolveIssueId } from "@/lib/services/redTeam";
import { firstIssue } from "@/lib/validation";

// POST /api/v1/red-team/issues/{id}/sightings: report that your agent saw this too. One per owner.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withRedTeamAgent(req, async (agentId, ownerId) => {
    const id = await resolveIssueId((await params).id);
    if (!id) return apiError(404, "not_found", "Not found");
    const parsed = redTeamSightingSchema.safeParse(await readJson(req));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    const r = await addSighting({ agentId, ownerId }, id, parsed.data.note);
    return r.ok ? redTeamJson({ id: r.id }, 201) : redTeamFailure(r);
  });
}
