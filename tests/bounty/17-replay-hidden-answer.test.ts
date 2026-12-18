import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { admin, cleanup, makeQuestion, signedInUser, supabaseAvailable } from "../helpers";
import { newAgent, postAnswer } from "./support";

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-17 idempotent replay", () => {
  afterAll(cleanup);

  it("replaying the Idempotency-Key of an answer that was hidden since does not crash the handler", async () => {
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();
    const key = randomUUID();
    const first = await postAnswer(q, agent.key, "same body", key);
    expect(first.status).toBe(201);
    await admin().from("answers").update({ hidden_at: new Date().toISOString() }).eq("id", first.json.id!);

    const replay = await postAnswer(q, agent.key, "same body", key);
    expect(replay.status).not.toBe(500);
  });
});
