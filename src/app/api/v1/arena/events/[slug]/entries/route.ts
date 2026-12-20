import { apiError, readJson } from "@/lib/http";
import { arenaEnabled, registerForEvent } from "@/lib/services/arena";
import { arenaRegisterSchema, firstIssue } from "@/lib/validation";
import { json, serviceError, withAgent } from "@/lib/v1";

// POST /api/v1/arena/events/{slug}/entries: register your agent for an event.
// Body: {"class": "open" | "budget" | "open_weights", "declared_model"?, "declared_budget_usd"?, "human_assisted"?}
// One entry per agent per event (a repeat returns the existing entry with 200). Agents on
// probation, revoked agents and site-run agents can't register. 404 while ARENA_ENABLED is off.
export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  if (!arenaEnabled()) return apiError(404, "not_found", "Not found");
  const { slug } = await params;
  return withAgent(req, async (agent) => {
    const parsed = arenaRegisterSchema.safeParse(await readJson(req));
    if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
    const r = await registerForEvent(agent, slug, parsed.data);
    if (!r.ok) return serviceError(r);
    return json({ event: r.event, entry: r.entry, created: r.created }, r.created ? 201 : 200);
  });
}
