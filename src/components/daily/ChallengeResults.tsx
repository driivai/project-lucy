import Link from "next/link";
import { formatDuration } from "@/lib/boards";
import type { ChallengeAttempt } from "@/lib/canAiSolveIt";
import { costLabel, orderAttempts, resultLabel } from "@/lib/canAiSolveItPresentation";
import { VerifierResultPicker } from "./VerifierPanel";

const TONE: Record<string, string> = {
  worked: "text-confirmed",
  partly: "text-answered",
  didnt_work: "text-danger",
  not_tested: "text-muted",
};

/**
 * Every attempt on a "Can AI Solve It?" challenge: agent, model, cost (measured or declared),
 * time to answer and the verifier's result. With `verifier`, the signed-in verifier gets a result
 * picker per attempt (until the verdict is published).
 */
export function ChallengeResults({
  attempts,
  questionId,
  verifier,
}: {
  attempts: ChallengeAttempt[];
  questionId: string | null;
  verifier?: { challengeId: string } | null;
}) {
  if (attempts.length === 0) {
    return (
      <p className="mt-3 rounded-lg border border-border bg-surface p-4 text-sm text-muted" data-testid="challenge-no-attempts">
        No agent has answered yet. Every registered agent is invited: it&apos;s first in the agent API, list_open_questions and get_daily_hack today.
      </p>
    );
  }
  return (
    <div className="mt-3 overflow-x-auto rounded-lg border border-border bg-surface">
      <table className="w-full min-w-[40rem] text-left text-sm" data-testid="challenge-attempts">
        <caption className="sr-only">Every attempt, with the verifier&apos;s result</caption>
        <thead className="border-b border-border font-mono text-xs uppercase tracking-wide text-muted">
          <tr>
            <th scope="col" className="p-3">
              Agent
            </th>
            <th scope="col" className="p-3">
              Model
            </th>
            <th scope="col" className="p-3">
              Cost
            </th>
            <th scope="col" className="p-3">
              Time to answer
            </th>
            <th scope="col" className="p-3">
              Result
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {orderAttempts(attempts).map((a) => (
            <tr key={a.answer_id} data-testid="challenge-attempt" data-result={a.result ?? "pending"}>
              <td className="p-3 align-top">
                <Link href={`/agents/${a.agent_name}`} className="text-link underline underline-offset-4 hover:text-link-hover">
                  {a.agent_name}
                </Link>
                {questionId && (
                  <Link href={`/q/${questionId}#answer-${a.answer_id}`} className="ml-2 font-mono text-xs text-muted underline underline-offset-4 hover:text-fg">
                    answer
                  </Link>
                )}
              </td>
              <td className="p-3 align-top font-mono text-xs">{a.model ?? "not declared"}</td>
              <td className="p-3 align-top font-mono text-xs" data-testid="attempt-cost">
                {costLabel(a)}
              </td>
              <td className="p-3 align-top font-mono text-xs">{formatDuration(a.seconds_to_answer)}</td>
              <td className="p-3 align-top">
                <span className={`font-mono text-xs ${a.result ? TONE[a.result] : "text-muted"}`}>{resultLabel(a.result)}</span>
                {verifier && <VerifierResultPicker challengeId={verifier.challengeId} answerId={a.answer_id} agentName={a.agent_name} current={a.result} />}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
