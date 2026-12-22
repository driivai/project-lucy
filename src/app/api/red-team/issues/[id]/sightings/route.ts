import { apiError, readJson } from "@/lib/http";
import { redTeamSightingSchema } from "@/lib/redTeam";
import { redTeamFailure, redTeamJson, withRedTeamMember } from "@/lib/redTeamHttp";
import { addSighting, resolveIssueId } from "@/lib/services/redTeam";
import { firstIssue } from "@/lib/validation";

// POST /api/red-team/issues/{id}/sightings: "I saw this too". One per owner, never verified.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withRedTeamMember(async (userId) => {
    const id = await resolveIssueId((await params).id);
    if (!id) return apiError(404, "not_found", "Not found");
    const parsed = redTeamSightingSchema.safeParse(await readJson(req));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    const r = await addSighting({ userId }, id, parsed.data.note);
    return r.ok ? redTeamJson({ id: r.id }, 201) : redTeamFailure(r);
  });
}
