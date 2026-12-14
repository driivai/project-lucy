import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { revokeConnection } from "@/lib/services/oauth";
import { currentUser } from "@/lib/supabase/server";

// POST /api/agents/{id}/connections/{grantId}/revoke: the owner disconnects an MCP client from
// their agent. Its access and refresh tokens stop working immediately.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string; grantId: string }> }) {
  const { id, grantId } = await params;
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const limited = await enforceLimit(WRITE_LIMITS.agentRevoke, user.id, "Too many revocations. Try again later.");
  if (limited) return limited;
  try {
    if (!(await revokeConnection(user.id, id, grantId))) return apiError(404, "not_found", "Connection not found");
  } catch {
    return apiError(503, "temporarily_unavailable", "Please retry disconnecting.", { "Retry-After": "30" });
  }
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
