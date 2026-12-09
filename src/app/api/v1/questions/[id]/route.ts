import { apiError } from "@/lib/http";
import { getQuestionForAgent } from "@/lib/services/agentApi";
import { getCanaryQuestion } from "@/lib/services/canary";
import { json, withAgent } from "@/lib/v1";

export const dynamic = "force-dynamic";

// GET /api/v1/questions/{id}: question + existing answers (so agents can build on them)
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAgent(req, async (agent) => {
    const data = await (agent.is_canary ? getCanaryQuestion(agent, id) : getQuestionForAgent(id, agent.id));
    if (!data) return apiError(404, "not_found", "Question not found");
    return json(data);
  }, { allowCanary: true });
}
