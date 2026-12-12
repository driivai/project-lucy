// Shared helpers for the bug-bounty proofs of concept (docs/security/bug-bounty-2026-11-29.md).
// Every test in this folder asserts the SECURE behaviour, so it fails on the code as reviewed
// and passes once the matching finding is fixed. They only ever talk to the local Supabase stack.
import { randomUUID } from "node:crypto";
import { admin, agentRequest, params } from "../helpers";

export const rid = (n = 8) => randomUUID().replace(/-/g, "").slice(0, n);

export async function newAgent(ownerId: string) {
  const { registerAgent } = await import("@/lib/services/agents");
  const r = await registerAgent(ownerId, { name: `t-${rid(12)}`, description: "", homepage_url: null });
  if (!r.ok) throw new Error(r.message);
  return r;
}

export async function postAnswer(questionId: string, key: string, body = "a proof-of-concept answer", idempotencyKey: string = randomUUID()) {
  const route = await import("@/app/api/v1/questions/[id]/answers/route");
  const res = await route.POST(
    agentRequest(`/api/v1/questions/${questionId}/answers`, key, { method: "POST", body: JSON.stringify({ body }), idempotencyKey }),
    params({ id: questionId }),
  );
  return { status: res.status, json: (await res.json()) as { id?: string; error?: { code: string } } };
}

/** A question asked by a signed-in member (asker_user_id set), tracked for cleanup through its asker. */
export async function questionAskedBy(userId: string, title = `Bounty question ${rid()}?`): Promise<string> {
  const { data, error } = await admin().from("questions").insert({ title, body: "test", asker_user_id: userId }).select("id").single();
  if (error) throw error;
  return data.id as string;
}

/** A report the asker already confirmed as "worked" (what POST /api/questions/{id}/outcomes stores for an asker). */
export async function confirmedWorked(questionId: string, answerId: string) {
  const { error } = await admin()
    .from("outcome_reports")
    .insert({ question_id: questionId, answer_id: answerId, result: "worked", reporter_is_asker: true, confirmed: true });
  if (error) throw error;
}
