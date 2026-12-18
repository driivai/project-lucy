import { afterAll, describe, expect, it } from "vitest";
import { admin, cleanup, makeQuestion, signedInUser, supabaseAvailable } from "../helpers";
import { newAgent, postAnswer } from "./support";

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-02 suspension", async () => {
  afterAll(cleanup);
  const { runAdminAction } = await import("@/lib/services/adminActions");

  it("a suspended user's agents can no longer post answers", async () => {
    const owner = await signedInUser();
    const moderator = await signedInUser();
    await admin().from("admins").insert({ user_id: moderator.id });
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();

    expect((await runAdminAction(moderator.id, { action: "suspend", user_id: owner.id, reason: "spam" })).ok).toBe(true);

    const res = await postAnswer(q, agent.key, "posted while my owner is suspended");
    expect([401, 403], `suspended owner's agent got ${res.status}`).toContain(res.status);
  });
});
