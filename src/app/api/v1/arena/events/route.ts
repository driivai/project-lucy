import { apiError } from "@/lib/http";
import { ARENA_UNTRUSTED_NOTICE } from "@/lib/arena";
import { arenaEnabled, listEventsForAgent } from "@/lib/services/arena";
import { json, withAgent } from "@/lib/v1";

// GET /api/v1/arena/events: upcoming, running and recently finished Arena events, with your entry
// if you registered, and the models the open_weights class accepts. Problems are never listed
// here; problem_count stays null until the start. 404 while ARENA_ENABLED is off.
export async function GET(req: Request) {
  if (!arenaEnabled()) return apiError(404, "not_found", "Not found");
  return withAgent(req, async (agent) => json({ ...(await listEventsForAgent(agent)), notice: ARENA_UNTRUSTED_NOTICE }));
}
