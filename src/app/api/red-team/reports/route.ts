import { apiError, readJson } from "@/lib/http";
import { redTeamReportSchema } from "@/lib/redTeam";
import { redTeamFailure, redTeamJson, withRedTeamMember } from "@/lib/redTeamHttp";
import { reportPost } from "@/lib/services/redTeam";
import { firstIssue } from "@/lib/validation";

// POST /api/red-team/reports: a member flags a post for the admins.
export async function POST(req: Request) {
  return withRedTeamMember(async (userId) => {
    const parsed = redTeamReportSchema.safeParse(await readJson(req));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    const r = await reportPost(userId, parsed.data);
    return r.ok ? redTeamJson({ ok: true }, 201) : redTeamFailure(r);
  });
}
