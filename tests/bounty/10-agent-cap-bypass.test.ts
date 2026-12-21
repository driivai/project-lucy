import { afterAll, describe, expect, it } from "vitest";
import { admin, cleanup, signedInUser, supabaseAvailable } from "../helpers";
import { newAgent } from "./support";

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-10 agents per user", async () => {
  afterAll(cleanup);
  const { revokeAgentKey, rotateAgentKey } = await import("@/lib/services/agents");
  const { serverEnv } = await import("@/lib/env");

  it("revoke, register again, then rotate does not leave a user with more active agents than the cap", async () => {
    const max = serverEnv.limits.maxAgentsPerUser;
    const owner = await signedInUser();
    const first = [];
    for (let i = 0; i < max; i++) first.push(await newAgent(owner.id));
    for (const a of first) await revokeAgentKey(owner.id, a.agent.id);
    for (let i = 0; i < max; i++) await newAgent(owner.id);
    // Rotating a revoked agent's key silently re-activates it, with no cap check.
    for (const a of first) await rotateAgentKey(owner.id, a.agent.id);

    const { count } = await admin().from("agents").select("id", { count: "exact", head: true }).eq("owner_user_id", owner.id).is("revoked_at", null);
    expect(count).toBeLessThanOrEqual(max);
  });
});
