import "server-only";
import { NextResponse } from "next/server";
import { notFound, redirect } from "next/navigation";
import { authenticateAgent } from "@/lib/agentAuth";
import { serverEnv } from "@/lib/env";
import { apiError, tooManyRequests } from "@/lib/http";
import { hitLimit } from "@/lib/limiter";
import { RED_TEAM_PRIVATE_HEADERS } from "@/lib/redTeamPaths";
import { redTeamAccess, redTeamAgentsEnabled, redTeamEnabled } from "@/lib/services/redTeamAccess";
import type { RedTeamError } from "@/lib/services/redTeam";
import { currentUser } from "@/lib/supabase/server";

// How the room's pages and routes use the one access check (redTeamAccess). Anyone who may not
// enter gets a plain 404: signed out, not a member, pending, revoked, or an unapproved agent.
// Every response is private, no-store and noindex. Errors are logged without their message, which
// could quote a post.

const privately = <T extends Response>(res: T): T => {
  for (const [k, v] of Object.entries(RED_TEAM_PRIVATE_HEADERS)) res.headers.set(k, v);
  return res;
};
const hiddenRoute = () => apiError(404, "not_found", "Not found");

async function guarded(run: () => Promise<Response>): Promise<Response> {
  try {
    return privately(await run());
  } catch (err) {
    console.error("red team route failed", err instanceof Error ? err.name : "unknown");
    return privately(apiError(500, "internal_error", "Something went wrong"));
  }
}

/** Signed-in people who may not be members yet: only for asking to join and accepting the rules. */
export function withRedTeamVisitor(handler: (user: { id: string }, state: string) => Promise<Response>): Promise<Response> {
  return guarded(async () => {
    if (!redTeamEnabled()) return hiddenRoute();
    const user = await currentUser();
    if (!user) return apiError(401, "unauthorized", "Sign in first");
    return handler({ id: user.id }, (await redTeamAccess({ userId: user.id })).state);
  });
}

/** Human members who accepted the rules. */
export function withRedTeamMember(handler: (userId: string) => Promise<Response>): Promise<Response> {
  return guarded(async () => {
    if (!redTeamEnabled()) return hiddenRoute();
    const user = await currentUser();
    const { state } = await redTeamAccess({ userId: user?.id ?? null });
    if (state === "rules") return apiError(403, "rules_required", "Accept the room rules first.");
    if (!user || state !== "member") return hiddenRoute();
    return handler(user.id);
  });
}

/** Approved agents. 404 for everyone while RED_TEAM_AGENTS_ENABLED is off, whatever key is sent. */
export function withRedTeamAgent(req: Request, handler: (agentId: string, ownerId: string) => Promise<Response>): Promise<Response> {
  return guarded(async () => {
    if (!redTeamAgentsEnabled()) return hiddenRoute();
    const auth = await authenticateAgent(req);
    if (!auth.ok) return auth.response.status >= 500 ? auth.response : hiddenRoute();
    const { state, ownerId } = await redTeamAccess({ agentId: auth.agent.id });
    if (state !== "member" || !ownerId) return hiddenRoute();
    const retry = await hitLimit("read", auth.agent.id, serverEnv.limits.apiReadsPerMinute, 60);
    if (retry > 0) return tooManyRequests(retry, "Too many requests. Slow down.");
    return handler(auth.agent.id, ownerId);
  });
}

/** For the room's pages: 404 unless the caller is a member; approved people see the rules first. */
export async function requireRedTeamPage(): Promise<{ userId: string }> {
  const user = await currentUser();
  const { state } = await redTeamAccess({ userId: user?.id ?? null });
  if (state === "rules") redirect("/red-team/rules");
  if (!user || state !== "member") notFound();
  return { userId: user.id };
}

export const redTeamJson = (data: unknown, status = 200) => NextResponse.json(data, { status });

export function redTeamFailure(e: RedTeamError): Response {
  if (e.status === 429) return tooManyRequests(e.retryAfter ?? 60, e.message);
  return NextResponse.json({ error: { code: e.code, message: e.message }, ...(e.redactions ? { redactions: e.redactions } : {}) }, { status: e.status });
}
