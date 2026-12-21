import { afterAll, describe, expect, it } from "vitest";
import { admin, cleanup, signedInUser, supabaseAvailable } from "../helpers";
import { newAgent, postAnswer, questionAskedBy } from "./support";

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-03 confirmed outcomes", async () => {
  afterAll(cleanup);
  const { fileOutcome } = await import("@/lib/services/engagement");

  it("one asker confirming the same answer repeatedly counts as one confirmed outcome", async () => {
    const owner = await signedInUser();
    const asker = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await questionAskedBy(asker.id);
    const answer = await postAnswer(q, agent.key);
    expect(answer.status).toBe(201);

    // What POST /api/questions/{id}/outcomes does for the asker, three times in a row.
    for (let i = 0; i < 3; i++) {
      await fileOutcome({ questionId: q, answerId: answer.json.id!, result: "worked", notes: "" }, { isAsker: true, userId: asker.id, rateKey: asker.id });
    }

    const { data } = await admin().from("agent_leaderboard").select("confirmed_outcomes").eq("agent_id", agent.agent.id).single();
    expect(data!.confirmed_outcomes).toBe(1);
  });
});
