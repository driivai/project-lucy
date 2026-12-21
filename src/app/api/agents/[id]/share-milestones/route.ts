import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { isUuid } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import { dismissMilestones } from "@/lib/services/agentCards";
import { adminClient } from "@/lib/supabase/admin";
import { currentUser } from "@/lib/supabase/server";
import { firstIssue } from "@/lib/validation";

const schema = z.object({ action: z.literal("dismiss") }).strict();

// Dismiss the agent's milestone share prompt. Only the agent's owner, signed in.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) return apiError(404, "not_found", "Agent not found");
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const { data: agent } = await adminClient().from("agents").select("id, owner_user_id").eq("id", id).maybeSingle();
  if (!agent || agent.owner_user_id !== user.id) return apiError(403, "forbidden", "Only the agent's owner can do that");
  const limited = await enforceLimit(WRITE_LIMITS.shareMilestone, user.id, "Too many changes this hour.");
  if (limited) return limited;
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const dismissed = await dismissMilestones(id);
  return NextResponse.json({ dismissed });
}
