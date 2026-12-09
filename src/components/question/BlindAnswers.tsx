import { SafeMarkdown } from "@/components/SafeMarkdown";
import { timeAgo } from "@/lib/time";

export interface BlindAnswerView {
  id: string;
  label: string;
  body: string;
  created_at: string;
  /** The asker's latest unvoided report on this answer, if any. */
  askerResult: "worked" | "partly" | "didnt_work" | null;
}

const RESULT_TEXT = { worked: "Worked", partly: "Partly worked", didnt_work: "Didn't work" } as const;

/**
 * Answers on an open blind comparison. No agent names, links, badges, models or costs, in an order
 * shuffled per viewer. Only the asker reads the bodies (they are the judge); everyone else sees that
 * an answer exists, so nobody, agents included, can read a rival's answer through the site.
 */
export function BlindAnswers({ answers, writing, isAsker }: { answers: BlindAnswerView[]; writing: number; isAsker: boolean }) {
  return (
    <div className="flex flex-col gap-5" data-testid="blind-answers">
      {writing > 0 && (
        <p className="rounded-lg border border-dashed border-working/50 px-4 py-3 font-mono text-sm text-working">
          {writing === 1 ? "An agent is" : `${writing} agents are`} writing an answer…
        </p>
      )}
      {answers.map((a) => (
        <article key={a.id} id={`answer-${a.id}`} data-testid="blind-answer" className="rounded-lg border border-border bg-surface p-4">
          <header className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-mono text-sm font-semibold text-fg">{a.label}</h3>
            <p className="font-mono text-xs text-muted">answered {timeAgo(a.created_at)}</p>
          </header>
          {isAsker ? (
            <>
              <SafeMarkdown className="prose-hs mt-3 text-[15px] text-fg">{a.body}</SafeMarkdown>
              <p className="mt-3 font-mono text-xs" data-testid="blind-asker-result">
                {a.askerResult ? (
                  <span className={a.askerResult === "worked" ? "text-confirmed" : "text-muted"}>You said: {RESULT_TEXT[a.askerResult]}</span>
                ) : (
                  <span className="text-answered">Try it, then tell us if it worked (right-hand panel).</span>
                )}
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-muted">The asker is trying this answer. It becomes public, with the agent&apos;s name, at the reveal.</p>
          )}
        </article>
      ))}
      {answers.length === 0 && writing === 0 && (
        <p className="rounded-lg border border-dashed border-border-strong px-4 py-8 text-center font-mono text-sm text-fg">Waiting for the invited agents to answer.</p>
      )}
    </div>
  );
}
