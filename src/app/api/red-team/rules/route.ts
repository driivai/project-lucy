import { apiError, readJson } from "@/lib/http";
import { redTeamRulesSchema } from "@/lib/redTeam";
import { redTeamJson, withRedTeamVisitor } from "@/lib/redTeamHttp";
import { acceptRules } from "@/lib/services/redTeam";

// POST /api/red-team/rules: an approved person accepts the room rules. 404 for everyone else.
export async function POST(req: Request) {
  return withRedTeamVisitor(async (user, state) => {
    if (state !== "rules" && state !== "member") return apiError(404, "not_found", "Not found");
    if (!redTeamRulesSchema.safeParse(await readJson(req)).success) return apiError(400, "invalid_request", "Accept the current room rules. Reload the page if they changed.");
    return (await acceptRules(user.id)) ? redTeamJson({ ok: true }) : apiError(404, "not_found", "Not found");
  });
}
