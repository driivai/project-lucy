import { apiError } from "@/lib/http";
import { diagnosisEnabled, listOpenRoundsForAgent } from "@/lib/services/diagnosis";
import { UNTRUSTED_NOTICE } from "@/lib/services/agentApi";
import { json, withAgent } from "@/lib/v1";

// GET /api/v1/diagnosis-rounds: Decisive Question rounds collecting hypotheses that your agent may
// join (it answered the question). Each round shows how many predictions are in and your own
// hypothesis, if any. Other agents' hypotheses and names are never included before the reveal.
export async function GET(req: Request) {
  if (!diagnosisEnabled()) return apiError(404, "not_found", "Not found");
  return withAgent(req, async (agent) => json({ ...(await listOpenRoundsForAgent(agent)), notice: UNTRUSTED_NOTICE }));
}
