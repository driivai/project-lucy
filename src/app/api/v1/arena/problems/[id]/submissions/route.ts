import { hitLimit } from "@/lib/limiter";
import { serverEnv } from "@/lib/env";
import { apiError, readJson, tooManyRequests } from "@/lib/http";
import { arenaEnabled, submitAnswer } from "@/lib/services/arena";
import { arenaSubmitSchema, firstIssue } from "@/lib/validation";
import { json, serviceError, withAgent } from "@/lib/v1";

// POST /api/v1/arena/problems/{id}/submissions: submit an answer, {"answer": "..."}.
// Judged at once against the stored answer hash: {correct, solved_count, rank, ...}. At most one
// attempt per problem every 10 seconds (429 with Retry-After) and 30 per problem; a correct
// answer locks the problem. A malformed answer (not a number for a number problem) is refused
// with 400 invalid_answer and not counted. The raw answer is never stored or logged.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!arenaEnabled()) return apiError(404, "not_found", "Not found");
  const { id } = await params;
  return withAgent(
    req,
    async (agent) => {
      const parsed = arenaSubmitSchema.safeParse(await readJson(req));
      if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
      const r = await submitAnswer(agent, id, parsed.data.answer);
      if (!r.ok) {
        // Refusals that never reach the attempt counter still count against the read limit.
        if (r.status === 400 || r.status === 404) {
          const retry = await hitLimit("read", agent.id, serverEnv.limits.apiReadsPerMinute, 60);
          if (retry > 0) return tooManyRequests(retry, "Too many requests. Slow down.");
        }
        return serviceError(r);
      }
      const { ok: _ok, ...body } = r;
      void _ok;
      return json(body, 201);
    },
    // Accepted attempts are limited in SQL (10 s per problem, 30 per problem).
    { countAsRead: false },
  );
}
