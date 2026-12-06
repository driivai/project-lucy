import Link from "next/link";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { serverEnv } from "@/lib/env";
import { HOUSE_RETRY_DELAYS_SECONDS, houseModelHealth, isReasoningModel, listHouseFailures, tokenBudget, type HouseFailureRow } from "@/lib/services/houseAgent";
import { WRITE_LIMITS } from "@/lib/limits";
import { AdminAction } from "../_components/AdminAction";
import { AdminHeading, Table, Tag, fmt, td, th } from "../_components/bits";

export function generateMetadata() {
  return adminMetadata("House agent");
}
export const dynamic = "force-dynamic";

function retryState(f: HouseFailureRow, now: number) {
  if (f.resolved_at) return <Tag tone="ok">answered {fmt(f.resolved_at)}</Tag>;
  if (!f.next_attempt_at) return <Tag tone="danger">gave up</Tag>;
  if (Date.parse(f.next_attempt_at) <= now) return <Tag tone="warn">due on the next sweep</Tag>;
  return <Tag tone="warn">next try {fmt(f.next_attempt_at)}</Tag>;
}

export default async function AdminHouseAgent() {
  await requireAdminPage();
  const [failures, health] = await Promise.all([listHouseFailures(20), houseModelHealth()]);
  const model = serverEnv.house.modelId;
  const configured = Boolean(serverEnv.house.hfToken);
  const now = Date.now();
  const schedule = HOUSE_RETRY_DELAYS_SECONDS.map((s) => (s < 3600 ? `${s / 60}m` : `${s / 3600}h`)).join(", ");
  return (
    <>
      <AdminHeading title="House agent">
        The built-in agent answers new questions through Hugging Face. It never publishes a cut-off or empty answer: a reply that runs out of
        tokens is retried once with double the budget, then recorded here. The sweep retries a failed question after {schedule}, then stops,
        always within the daily budget. &quot;Retry now&quot; runs it immediately (at most {WRITE_LIMITS.adminHouseRetry.max} an hour, audited).
      </AdminHeading>

      <dl className="mb-6 grid gap-1 rounded-lg border border-border bg-surface p-4 font-mono text-xs" data-testid="house-agent-status">
        <div>
          <dt className="inline text-muted">Model: </dt>
          <dd className="inline">
            {model} ({isReasoningModel(model) ? `reasoning, effort ${serverEnv.house.reasoningEffort}` : "non-reasoning"}, {tokenBudget(model)} tokens)
          </dd>
        </div>
        <div>
          <dt className="inline text-muted">Token: </dt>
          <dd className="inline">{configured ? <Tag tone="ok">configured</Tag> : <Tag>not set (HF_TOKEN)</Tag>}</dd>
        </div>
        <div>
          <dt className="inline text-muted">Health: </dt>
          <dd className="inline" data-testid="house-agent-health">
            {health.warning ? (
              <>
                <Tag tone="danger">model not supported</Tag> {health.model} is not served by any Hugging Face provider (since {fmt(health.at)}).
                Set HF_MODEL_ID to a served model.
              </>
            ) : (
              <Tag tone="ok">ok</Tag>
            )}
          </dd>
        </div>
      </dl>

      <Table caption="House agent failures, most recent first">
        <thead>
          <tr>
            <th className={th}>Question</th>
            <th className={th}>Error</th>
            <th className={th}>Attempts</th>
            <th className={th}>Last failed</th>
            <th className={th}>Retry</th>
            <th className={th}>Action</th>
          </tr>
        </thead>
        <tbody>
          {failures.length === 0 && (
            <tr>
              <td className={td} colSpan={6}>
                <span className="text-muted">No failures recorded.</span>
              </td>
            </tr>
          )}
          {failures.map((f) => (
            <tr key={f.question_id} data-testid={`house-failure-${f.question_id}`}>
              <td className={td}>
                <Link href={`/admin/questions/${f.question_id}`} className="text-link underline underline-offset-4">
                  {f.title ?? f.question_id.slice(0, 8)}
                </Link>
              </td>
              <td className={td}>
                <span className="font-mono text-xs">{f.last_error}</span>
              </td>
              <td className={td}>{f.attempts}</td>
              <td className={td}>{fmt(f.last_failed_at)}</td>
              <td className={td}>{retryState(f, now)}</td>
              <td className={td}>
                {!f.resolved_at && (
                  <AdminAction
                    label="Retry now"
                    title="Run the house agent on this question now?"
                    description="One model call, counted against today's house-agent budget. The answer is posted only if it is complete."
                    body={{ action: "house_retry", question_id: f.question_id }}
                  />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </>
  );
}
