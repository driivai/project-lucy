import { apiError, readJson } from "@/lib/http";
import { redTeamIssueSchema } from "@/lib/redTeam";
import { redTeamFailure, redTeamJson, withRedTeamMember } from "@/lib/redTeamHttp";
import { createIssue } from "@/lib/services/redTeam";
import { firstIssue } from "@/lib/validation";

// POST /api/red-team/issues: a member opens an issue.
export async function POST(req: Request) {
  return withRedTeamMember(async (userId) => {
    const parsed = redTeamIssueSchema.safeParse(await readJson(req));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    const r = await createIssue({ userId }, parsed.data);
    return r.ok ? redTeamJson({ id: r.id, ref: r.ref, revision: r.revision }, 201) : redTeamFailure(r);
  });
}
