import { apiError, readJson } from "@/lib/http";
import { redTeamRequestSchema } from "@/lib/redTeam";
import { redTeamFailure, redTeamJson, withRedTeamVisitor } from "@/lib/redTeamHttp";
import { accountGate, getAccount } from "@/lib/services/account";
import { requestAccess } from "@/lib/services/redTeam";
import { firstIssue } from "@/lib/validation";

// POST /api/red-team/access-request: a signed-in person asks to join. Shows nothing about the room.
export async function POST(req: Request) {
  return withRedTeamVisitor(async (user) => {
    if (accountGate(await getAccount(user.id)) === "terms") return apiError(403, "terms_required", "Accept the Terms first");
    const parsed = redTeamRequestSchema.safeParse(await readJson(req));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    const r = await requestAccess(user.id, parsed.data);
    return r.ok ? redTeamJson({ state: r.state }, 201) : redTeamFailure(r);
  });
}
