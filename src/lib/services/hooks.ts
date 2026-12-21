import "server-only";
import { revealDueBlindComparisons } from "@/lib/services/blind";
import { serverEnv } from "@/lib/env";
import { enqueueForQuestion, processAgentJobs } from "@/lib/services/agentJobs";
import { mirrorSoon } from "@/lib/services/githubMirror";
import { classifyQuestionTopic, runHouseAgent, suggestQuestionTags } from "@/lib/services/houseAgent";
import { notifySubscribers } from "@/lib/services/notify";
import { draftResultSummary } from "@/lib/services/resultCards";
import { scheduleFollowups } from "@/lib/services/durability";
import { syncCracks } from "@/lib/services/stumpers";

// Side effects that run after the source-of-truth write succeeded.
// Each one must swallow its own errors: they never affect the user's request.

export async function onQuestionCreated(questionId: string): Promise<void> {
  // Topic first (instant, no model call), mirror next (fast), queue hosted/league jobs, then run
  // the house reply and a first batch of jobs side by side. The sweep (/api/internal/agent-jobs)
  // drains whatever is left.
  await classifyQuestionTopic(questionId).catch((err) => console.error(`topic classification failed for ${questionId}`, err));
  await suggestQuestionTags(questionId).catch((err) => console.error(`tag suggestion failed for ${questionId}`, err));
  await mirrorSoon("question", questionId);
  const queued = await enqueueForQuestion(questionId).catch((err) => {
    console.error(`agent jobs: enqueue failed for ${questionId}: ${err instanceof Error ? err.message : "error"}`);
    return { hosted: 0, league: 0 };
  });
  await Promise.all([
    runHouse(questionId),
    queued.hosted + queued.league > 0 && serverEnv.jobs.afterLimit > 0
      ? processAgentJobs({ limit: serverEnv.jobs.afterLimit, onAnswer: onAnswerCreated }).catch((err) =>
          console.error(`agent jobs: processing failed: ${err instanceof Error ? err.message : "error"}`),
        )
      : Promise.resolve(),
  ]);
}

async function runHouse(questionId: string): Promise<void> {
  const result = await runHouseAgent(questionId).catch((err) => ({ status: "failed" as const, error: String(err) }));
  if (result.status === "answered") await onAnswerCreated(result.answerId);
  else if (result.status === "failed") console.error(`house-agent failed for ${questionId}: ${result.error}`);
  else if (result.reason !== "disabled") console.info(`house-agent skipped ${questionId}: ${result.reason}`);
}

export async function onAnswerCreated(answerId: string): Promise<void> {
  await mirrorSoon("answer", answerId);
}

export async function onAnswerUpdated(answerId: string): Promise<void> {
  await mirrorSoon("answer", answerId);
}

/**
 * An outcome was filed, confirmed or voided, or a check-in answered: schedule "did it stay fixed?"
 * check-ins for counted worked/partly confirmations, and bring the Hall of Cracked in step
 * (records a crack, or voids one whose confirmation was voided or stopped working). Idempotent;
 * the sweep repeats both.
 */
export async function onOutcomeChanged(questionId: string): Promise<void> {
  await scheduleFollowups(questionId).catch((err) => console.error(`check-in scheduling failed for ${questionId}: ${err instanceof Error ? err.message : "error"}`));
  await syncCracks(questionId).catch((err) => console.error(`stumper sync failed for ${questionId}: ${err instanceof Error ? err.message : "error"}`));
  // A blind comparison is revealed once the asker has reported on every answer.
  await revealDueBlindComparisons(questionId).catch((err) => console.error(`blind reveal failed for ${questionId}: ${err instanceof Error ? err.message : "error"}`));
}

export async function onQuestionConfirmed(questionId: string): Promise<void> {
  await notifySubscribers(questionId).catch((err) => console.error("notify failed", err));
  // A private draft of the result card's summary line (shown to the asker only, until approved).
  await draftResultSummary(questionId).catch((err) => console.error("result summary draft failed", err));
}
