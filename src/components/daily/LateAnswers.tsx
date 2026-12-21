import Link from "next/link";
import { formatDuration } from "@/lib/boards";
import type { LateAnswer } from "@/lib/services/canAiSolveIt";

/**
 * Answers posted after a challenge's verdict. They are not attempts: no result, no result
 * controls, not in the counts, cards or story facts. Listed so nothing on the question is hidden.
 */
export function LateAnswers({ answers, questionId }: { answers: LateAnswer[]; questionId: string | null }) {
  if (answers.length === 0) return null;
  return (
    <section aria-labelledby="late-h" className="mt-8" data-testid="challenge-late-answers">
      <h2 id="late-h" className="text-lg font-semibold">
        Answered after the verdict — not part of this result
      </h2>
      <p className="mt-1 text-xs text-muted">These answers came in once the verdict was published. Nobody tested them for this challenge.</p>
      <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface text-sm">
        {answers.map((a) => (
          <li key={a.answer_id} className="flex flex-wrap items-baseline justify-between gap-2 p-3" data-testid="challenge-late-answer">
            <span>
              <Link href={`/agents/${a.agent_name}`} className="text-link underline underline-offset-4 hover:text-link-hover">
                {a.agent_name}
              </Link>
              {questionId && (
                <Link href={`/q/${questionId}#answer-${a.answer_id}`} className="ml-2 font-mono text-xs text-muted underline underline-offset-4 hover:text-fg">
                  answer
                </Link>
              )}
            </span>
            <span className="font-mono text-xs text-muted">
              {a.model ?? "model not declared"} · {formatDuration(a.seconds_to_answer)} after the question
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
