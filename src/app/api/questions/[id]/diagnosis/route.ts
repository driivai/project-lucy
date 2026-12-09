import "server-only";
import { NextResponse } from "next/server";
import { checkAsker } from "@/lib/asker";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, readJson, tooManyRequests } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { getQuestion } from "@/lib/queries";
import { enforceLimit } from "@/lib/rateLimit";
import {
  answerSkippedFix,
  confirmMapping,
  diagnosisAskersEnabled,
  diagnosisEnabled,
  recordObservation,
  skipCheck,
  startRound,
} from "@/lib/services/diagnosis";
import { isAdmin } from "@/lib/services/moderation";
import { diagnosisActionSchema, firstIssue } from "@/lib/validation";

// "Something else" asks the house model which option it matches, inside the request.
export const maxDuration = 60;

// Decisive Question actions from the question page.
// - start: an admin, or the asker when DIAGNOSIS_ROUNDS_ASKERS is on.
// - observe / observe_other / confirm_mapping / skip / skipped_fix: the asker only, by account or
//   by the private asker cookie (the same rule as outcome reports). Delegates can't answer.
// With DIAGNOSIS_ROUNDS_ENABLED off, every action is a 404.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!diagnosisEnabled()) return apiError(404, "not_found", "Not found");
  const { id } = await params;
  const question = await getQuestion(id);
  if (!question) return apiError(404, "not_found", "Question not found");
  const parsed = diagnosisActionSchema.safeParse(await readJson(req));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const action = parsed.data;

  const asker = await checkAsker(question);
  const rateKey = asker.userId ?? `ip:${identityHash(clientIp(req), serverEnv.identityHashSecret)}`;

  const fail = (r: { status: number; code: string; message: string; retryAfter?: number }) =>
    r.status === 429 ? tooManyRequests(r.retryAfter ?? 3600, r.message) : apiError(r.status, r.code, r.message);

  if (action.action === "start") {
    const admin = asker.userId ? await isAdmin(asker.userId) : false;
    // Not the asker or an admin, or the asker while asker-started rounds are off: same 404 as "off".
    if (!admin && !(asker.isAsker && diagnosisAskersEnabled())) return apiError(404, "not_found", "Not found");
    const limited = await enforceLimit(WRITE_LIMITS.diagnosisAction, rateKey, "Too many requests this hour.");
    if (limited) return limited;
    const r = await startRound({ questionId: id, role: admin ? "admin" : "asker", userId: asker.userId, rateKey });
    return r.ok ? NextResponse.json({ round_id: r.roundId }, { status: 201 }) : fail(r);
  }

  if (!asker.isAsker) return apiError(403, "forbidden", "Only the person who asked can answer the decisive check");
  const limited = await enforceLimit(WRITE_LIMITS.diagnosisAction, rateKey, "Too many requests this hour.");
  if (limited) return limited;

  switch (action.action) {
    case "observe": {
      const r = await recordObservation(id, { option: action.option });
      return r.ok ? NextResponse.json({ revealed: r.revealed }) : fail(r);
    }
    case "observe_other": {
      const r = await recordObservation(id, { something_else: action.text });
      return r.ok ? NextResponse.json({ revealed: r.revealed, proposal: r.proposal ?? null, redactions: r.redactions ?? [] }) : fail(r);
    }
    case "confirm_mapping": {
      const r = await confirmMapping(id, action.option);
      return r.ok ? NextResponse.json({ revealed: true }) : fail(r);
    }
    case "skip": {
      const r = await skipCheck(id);
      return r.ok ? NextResponse.json({ ok: true }) : fail(r);
    }
    case "skipped_fix": {
      const r = await answerSkippedFix(id, action.answer);
      return r.ok ? NextResponse.json({ ok: true }) : fail(r);
    }
  }
}
