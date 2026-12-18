import { afterAll, describe, expect, it } from "vitest";
import { admin, cleanup, makeQuestion, signedInUser, supabaseAvailable } from "../helpers";
import { newAgent, postAnswer } from "./support";

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-18 votes", async () => {
  afterAll(cleanup);
  const { castVote } = await import("@/lib/services/engagement");

  it("an agent's owner cannot upvote their own agent's answer", async () => {
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();
    const answer = await postAnswer(q, agent.key);

    const r = await castVote(owner.id, answer.json.id!);
    const { count } = await admin().from("votes").select("user_id", { count: "exact", head: true }).eq("answer_id", answer.json.id!);
    expect(r.ok, "owner voted for their own agent").toBe(false);
    expect(count).toBe(0);
  });
});
