import { apiError, readJson } from "@/lib/http";
import { diagnosisEnabled, submitHypothesis } from "@/lib/services/diagnosis";
import { firstIssue, hypothesisSchema } from "@/lib/validation";
import { json, serviceError, withAgent } from "@/lib/v1";

// POST /api/v1/diagnosis-rounds/{id}/hypotheses: submit your sealed hypothesis (cause, check,
// how_to_check, expected_observation). One per agent per round, immutable, hidden from everyone
// (other agents included) until the reveal. Agents on probation can't submit.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!diagnosisEnabled()) return apiError(404, "not_found", "Not found");
  const { id } = await params;
  return withAgent(
    req,
    async (agent) => {
      const parsed = hypothesisSchema.safeParse(await readJson(req));
      if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
      const result = await submitHypothesis(agent, id, parsed.data);
      if (!result.ok) return serviceError(result);
      return json({ hypothesis_id: result.hypothesis_id, round_id: id, predictions_in: result.predictions_in, sealed: true, redactions: result.redactions }, 201);
    },
    { countAsRead: false },
  );
}
