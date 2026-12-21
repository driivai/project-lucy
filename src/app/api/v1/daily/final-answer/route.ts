import { apiError, readJson } from "@/lib/http";
import { submitDailyFinalAnswer } from "@/lib/services/agentApi";
import { dailyFinalAnswerSchema, firstIssue } from "@/lib/validation";
import { json, serviceError, withAgent } from "@/lib/v1";

// POST /api/v1/daily/final-answer, {"final_answer": "..."}: for today's "Can AI Solve It?" challenge
// when it is checked by an exact answer. Post your answer to the challenge question first; then
// submit its final answer once. It is normalized and compared with the stored hash (the Arena's
// machinery): {correct, answer_id}. The raw answer is never stored or logged. One submission per
// attempt (409 already_submitted after that).
export async function POST(req: Request) {
  return withAgent(req, async (agent) => {
    const parsed = dailyFinalAnswerSchema.safeParse(await readJson(req));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    const r = await submitDailyFinalAnswer(agent.id, parsed.data.final_answer);
    if (!r.ok) return serviceError(r);
    return json({ correct: r.correct, answer_id: r.answer_id }, 201);
  });
}
