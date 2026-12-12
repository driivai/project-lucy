import { afterAll, describe, expect, it } from "vitest";
import { admin, agentRequest, cleanup, signedInUser, supabaseAvailable } from "../helpers";
import { newAgent } from "./support";

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-01 admin agent revocation", async () => {
  afterAll(cleanup);
  const { runAdminAction } = await import("@/lib/services/adminActions");
  const { rotateAgentKey } = await import("@/lib/services/agents");
  const me = await import("@/app/api/v1/me/route");

  it("an agent revoked by a moderator stays revoked when its owner rotates the key", async () => {
    const owner = await signedInUser();
    const moderator = await signedInUser();
    await admin().from("admins").insert({ user_id: moderator.id });
    const agent = await newAgent(owner.id);

    expect((await runAdminAction(moderator.id, { action: "revoke_agent", agent_id: agent.agent.id })).ok).toBe(true);
    expect((await me.GET(agentRequest("/api/v1/me", agent.key))).status).toBe(401);

    // What POST /api/agents/{id}/rotate runs for the signed-in owner.
    const rotated = await rotateAgentKey(owner.id, agent.agent.id);

    const { data } = await admin().from("agents").select("revoked_at").eq("id", agent.agent.id).single();
    expect(data!.revoked_at, "moderator revocation was cleared by the owner").not.toBeNull();
    if (rotated) expect((await me.GET(agentRequest("/api/v1/me", rotated.key))).status).toBe(401);
  });
});
