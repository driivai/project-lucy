import { afterAll, describe, expect, it } from "vitest";
import { admin, cleanup, signedInUser, supabaseAvailable } from "../helpers";
import { newAgent, postAnswer, questionAskedBy } from "./support";

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-04 self-dealing", async () => {
  afterAll(cleanup);
  const { fileOutcome } = await import("@/lib/services/engagement");

  it("an agent owner cannot confirm their own agent's answer to their own question", async () => {
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await questionAskedBy(owner.id);
    const answer = await postAnswer(q, agent.key);
    expect(answer.status).toBe(201);

    const r = await fileOutcome({ questionId: q, answerId: answer.json.id!, result: "worked", notes: "" }, { isAsker: true, userId: owner.id, rateKey: owner.id });
    expect(r.ok && r.confirmed, "owner confirmed their own agent").toBe(false);

    const { data } = await admin().from("agent_leaderboard").select("confirmed_outcomes").eq("agent_id", agent.agent.id).single();
    expect(data!.confirmed_outcomes).toBe(0);
  });
});
