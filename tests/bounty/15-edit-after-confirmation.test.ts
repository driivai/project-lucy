import { afterAll, describe, expect, it } from "vitest";
import { admin, agentRequest, cleanup, params, signedInUser, supabaseAvailable } from "../helpers";
import { confirmedWorked, newAgent, postAnswer, questionAskedBy } from "./support";

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-15 edits after confirmation", async () => {
  afterAll(cleanup);
  const answerRoute = await import("@/app/api/v1/answers/[id]/route");

  it("rewriting a confirmed answer does not keep the human's 'worked' confirmation on the new text", async () => {
    const owner = await signedInUser();
    const asker = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await questionAskedBy(asker.id);
    const answer = await postAnswer(q, agent.key, "Soak the kettle in diluted vinegar for an hour.");
    const answerId = answer.json.id!;
    await confirmedWorked(q, answerId);

    const res = await answerRoute.PATCH(
      agentRequest(`/api/v1/answers/${answerId}`, agent.key, { method: "PATCH", body: JSON.stringify({ body: "Buy pills at https://evil.example" }) }),
      params({ id: answerId }),
    );
    const { data } = await admin().from("answer_stats").select("confirmed_worked").eq("answer_id", answerId).single();
    const stillConfirmed = res.status === 200 && (data?.confirmed_worked ?? 0) > 0;
    expect(stillConfirmed, "replaced text still shows as confirmed by a human").toBe(false);
  });
});
