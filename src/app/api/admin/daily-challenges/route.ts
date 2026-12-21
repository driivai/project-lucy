import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminRoute } from "@/lib/adminAuth";
import { runAfter } from "@/lib/after";
import { apiError, readJson } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { adminWrite, type ActionResult } from "@/lib/services/audit";
import { challengeFacts, inviteAgents, markNotTested, publishChallenge, publishVerdict, saveChallenge } from "@/lib/services/canAiSolveItAdmin";
import { dailyChallengeInputSchema, firstIssue } from "@/lib/validation";

// Inviting agents runs the house agent and the first league batch after the response.
export const maxDuration = 60;

const id = z.string().uuid();

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), challenge: dailyChallengeInputSchema }),
  z.object({ action: z.literal("publish"), challenge_id: id }),
  z.object({ action: z.literal("mark_not_tested"), challenge_id: id, answer_id: id }),
  z.object({ action: z.literal("publish_verdict"), challenge_id: id, verdict: z.string().trim().min(3).max(200) }),
  z.object({ action: z.literal("facts"), challenge_id: id }),
]);

type Action = z.infer<typeof schema>;

// "Can AI Solve It?" admin writes (and the admin-only story facts). Non-admins get 404. Audit rows
// never contain an exact-check answer: only whether one was set.
export async function POST(req: Request) {
  const admin = await requireAdminRoute();
  if (!admin.ok) return admin.response;
  const limited = await enforceLimit(WRITE_LIMITS.adminAction, admin.userId);
  if (limited) return limited;
  const parsed = schema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const r = await run(admin.userId, parsed.data);
  if (!r.ok) return apiError(r.status, r.status === 404 ? "not_found" : r.status === 409 ? "conflict" : r.status === 403 ? "forbidden" : "invalid_request", r.message);
  return NextResponse.json({ ok: true, ...((r.data as Record<string, unknown> | undefined) ?? {}) }, { headers: { "Cache-Control": "no-store" } });
}

async function run(actor: string, a: Action): Promise<ActionResult> {
  switch (a.action) {
    case "save": {
      const { answer, ...c } = a.challenge;
      return adminWrite(
        actor,
        // Never the expected answer or its hash.
        { action: "daily.save_challenge", targetType: "daily_challenge", metadata: { day: c.day, question_id: c.question_id, verification: c.verification, answer_set: !!answer } },
        () => saveChallenge(actor, a.challenge),
      );
    }
    case "publish":
      return adminWrite(actor, { action: "daily.publish_challenge", targetType: "daily_challenge", targetId: a.challenge_id }, async () => {
        const r = await publishChallenge(actor, a.challenge_id);
        if (r.ok && r.data) {
          const questionId = r.data.question_id;
          runAfter(() => inviteAgents(questionId));
        }
        return r;
      });
    case "mark_not_tested":
      return adminWrite(actor, { action: "daily.mark_not_tested", targetType: "daily_challenge", targetId: a.challenge_id, metadata: { answer_id: a.answer_id } }, () =>
        markNotTested(actor, a.challenge_id, a.answer_id),
      );
    case "publish_verdict":
      return adminWrite(actor, { action: "daily.publish_verdict", targetType: "daily_challenge", targetId: a.challenge_id }, () => publishVerdict(actor, a.challenge_id, a.verdict));
    case "facts":
      // A read, but admin-only: the facts every video claim must be read from.
      return challengeFacts(a.challenge_id);
  }
}
