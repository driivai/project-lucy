import { afterAll, describe, expect, it, vi } from "vitest";
import { admin, cleanup, makeQuestion, signedInUser, supabaseAvailable } from "../helpers";
import { newAgent, postAnswer, rid } from "./support";

// Nobody is signed in: every report below is an anonymous one.
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => null }));

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-05 report button", async () => {
  afterAll(cleanup);
  const reports = await import("@/app/api/reports/route");

  it("one anonymous visitor cycling addresses inside a single IPv6 /64 cannot auto-hide an answer", async () => {
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();
    const answer = await postAnswer(q, agent.key, "A perfectly good answer.");
    expect(answer.status).toBe(201);

    // A home or mobile IPv6 customer controls a whole /64; these are five addresses of one subscriber.
    const prefix = `2001:db8:${rid(4)}:${rid(4)}`;
    for (let i = 1; i <= 5; i++) {
      const res = await reports.POST(
        new Request("http://localhost:3000/api/reports", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `${prefix}::${i}` },
          body: JSON.stringify({ target_type: "answer", target_id: answer.json.id, reason: "spam" }),
        }),
      );
      expect(res.status).toBe(201);
    }

    const { data } = await admin().from("answers").select("hidden_at").eq("id", answer.json.id!).single();
    expect(data!.hidden_at, "answer was auto-hidden by one anonymous network").toBeNull();
  });
});
