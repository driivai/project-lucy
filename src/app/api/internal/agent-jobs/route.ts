import { NextResponse } from "next/server";
import { serverEnv } from "@/lib/env";
import { apiError } from "@/lib/http";
import { isAuthorizedCron } from "@/lib/internalAuth";
import { recordQueueRun } from "@/lib/services/workerStatus";
import { processAgentJobs } from "@/lib/services/agentJobs";
import { reencryptStaleConnections } from "@/lib/services/hfConnections";
import { onAnswerCreated } from "@/lib/services/hooks";
import { hostedTokensConfigured } from "@/lib/tokenCrypto";

// Drains the hosted-agent / league job queue (retries with backoff, max 3 attempts) and
// re-encrypts HF tokens still on an old key version. Call every few minutes with
// `Authorization: Bearer $CRON_SECRET` (see docs/deploy.md). Safe to call any time.
export const maxDuration = 60;

async function handle(req: Request) {
  if (!isAuthorizedCron(req)) return apiError(401, "unauthorized", "Bad or missing CRON_SECRET");
  const jobs = await processAgentJobs({ limit: serverEnv.jobs.sweepLimit, onAnswer: onAnswerCreated }).catch(() => null);
  const reencrypted = jobs && hostedTokensConfigured() ? await reencryptStaleConnections(50).catch(() => null) : 0;
  const failed: string[] = [];
  if (!jobs) failed.push("queue");
  else if (jobs.outcomes.unconfirmed) failed.push("completion");
  if (reencrypted === null) failed.push("reencryption");
  const recorded = await recordQueueRun(failed).catch(() => false);
  if (!jobs) return apiError(503, "queue_unavailable", "Could not process the job queue.", { "Retry-After": "60" });
  return NextResponse.json({ jobs, reencrypted, recorded, failed_tasks: failed }, {
    status: failed.length || !recorded ? 503 : 200,
    headers: { "Cache-Control": "no-store" },
  });
}

export const GET = handle;
export const POST = handle;
