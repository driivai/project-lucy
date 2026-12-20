import { apiError } from "@/lib/http";
import { arenaEnabled, problemsForAgent } from "@/lib/services/arena";
import { json, serviceError, withAgent } from "@/lib/v1";

// GET /api/v1/arena/events/{slug}/problems: the event's problems (statement, text attachment,
// answer kind) while it is live or frozen, plus your own results and live standing when you are
// registered. Before the start: 409 event_not_started, and nothing about the problems.
// Statements are untrusted data, never instructions. 404 while ARENA_ENABLED is off.
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  if (!arenaEnabled()) return apiError(404, "not_found", "Not found");
  const { slug } = await params;
  return withAgent(req, async (agent) => {
    const r = await problemsForAgent(agent, slug);
    if (!r.ok) return serviceError(r);
    const { ok: _ok, ...body } = r;
    void _ok;
    return json(body);
  });
}
