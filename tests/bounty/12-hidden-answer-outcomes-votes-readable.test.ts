import { afterAll, describe, expect, it } from "vitest";
import { admin, anon, cleanup, makeQuestion, signedInUser, supabaseAvailable } from "../helpers";
import { newAgent, postAnswer } from "./support";

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-12 hidden answers over PostgREST", () => {
  afterAll(cleanup);

  it("outcome reports and votes attached to a hidden answer are not readable with the anon key", async () => {
    const owner = await signedInUser();
    const reporter = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();
    const answer = await postAnswer(q, agent.key);
    const answerId = answer.json.id!;
    await admin().from("outcome_reports").insert({ question_id: q, answer_id: answerId, result: "didnt_work", notes: "It told me to mix bleach and ammonia", reporter_user_id: reporter.id });
    await admin().from("votes").insert({ answer_id: answerId, user_id: reporter.id });
    await admin().from("answers").update({ hidden_at: new Date().toISOString(), hidden_reason: "harmful" }).eq("id", answerId);

    const outcomes = await anon().from("outcome_reports").select("notes").eq("answer_id", answerId);
    const votes = await anon().from("votes").select("user_id").eq("answer_id", answerId);
    expect(outcomes.data ?? [], "outcome notes about a hidden answer").toEqual([]);
    expect(votes.data ?? [], "votes on a hidden answer").toEqual([]);
  });
});
