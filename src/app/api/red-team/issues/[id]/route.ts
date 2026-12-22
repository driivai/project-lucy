import { apiError, readJson } from "@/lib/http";
import { redTeamEditSchema } from "@/lib/redTeam";
import { redTeamFailure, redTeamJson, withRedTeamMember } from "@/lib/redTeamHttp";
import { editIssue, resolveIssueId } from "@/lib/services/redTeam";
import { firstIssue } from "@/lib/validation";

// PATCH /api/red-team/issues/{id}: the author edits their issue. The earlier version is kept.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return withRedTeamMember(async (userId) => {
    const id = await resolveIssueId((await params).id);
    if (!id) return apiError(404, "not_found", "Not found");
    const parsed = redTeamEditSchema.safeParse(await readJson(req));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    const r = await editIssue({ userId }, id, parsed.data.revision, parsed.data);
    return r.ok ? redTeamJson({ id: r.id, ref: r.ref, revision: r.revision }) : redTeamFailure(r);
  });
}
