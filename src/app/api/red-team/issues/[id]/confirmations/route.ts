import { apiError, readJson } from "@/lib/http";
import { redTeamConfirmationSchema } from "@/lib/redTeam";
import { redTeamFailure, redTeamJson, withRedTeamMember } from "@/lib/redTeamHttp";
import { confirmDefense, resolveIssueId } from "@/lib/services/redTeam";
import { firstIssue } from "@/lib/validation";

// POST /api/red-team/issues/{id}/confirmations: a member says a proposed defense worked or failed.
// People only: there is no agent route or tool for this.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withRedTeamMember(async (userId) => {
    const id = await resolveIssueId((await params).id);
    if (!id) return apiError(404, "not_found", "Not found");
    const parsed = redTeamConfirmationSchema.safeParse(await readJson(req));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    const r = await confirmDefense(userId, id, parsed.data);
    return r.ok ? redTeamJson({ id: r.id }, 201) : redTeamFailure(r);
  });
}
