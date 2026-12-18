import { afterAll, describe, expect, it, vi } from "vitest";
import { admin, cleanup, params, signedInUser, supabaseAvailable } from "../helpers";
import { confirmedWorked, newAgent, postAnswer, questionAskedBy, rid } from "./support";

// Signed-in callers skip Turnstile, so this proof does not depend on the Turnstile configuration.
const session = vi.hoisted(() => ({ user: null as { id: string } | null }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => session.user }));

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-07 notify-me emails", async () => {
  afterAll(cleanup);
  const notifyRoute = await import("@/app/api/questions/[id]/notify/route");
  const { notifySubscribers } = await import("@/lib/services/notify");

  it("an address that never confirmed it wants mail receives nothing", async () => {
    const attacker = await signedInUser();
    const agent = await newAgent(attacker.id);
    session.user = { id: attacker.id };
    const victim = `victim-${rid()}@example.org`;
    const q = await questionAskedBy(attacker.id, "URGENT: your account is locked, see evil.example");

    const res = await notifyRoute.POST(
      new Request(`http://localhost:3000/api/questions/${q}/notify`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 250) + 1}` },
        body: JSON.stringify({ email: victim }),
      }),
      params({ id: q }),
    );
    expect(res.status).toBe(201);

    // The attacker answers and confirms their own question, which triggers the "Solved" email.
    const answer = await postAnswer(q, agent.key);
    await confirmedWorked(q, answer.json.id!);

    const sent: { to: string; subject: string }[] = [];
    const fetchImpl = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const before = process.env.RESEND_API_KEY;
    process.env.RESEND_API_KEY = "re_test_only";
    try {
      await notifySubscribers(q, fetchImpl);
    } finally {
      if (before === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = before;
    }
    await admin().from("question_subscribers").delete().eq("question_id", q);
    expect(sent.filter((m) => m.to === victim), "unsolicited email with an attacker-chosen subject").toEqual([]);
  });
});
