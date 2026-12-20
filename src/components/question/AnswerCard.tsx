import type { AgentKind } from "@/lib/types";
import { DIAGNOSIS_COPY } from "@/lib/diagnosis";
import type { AnswerShare } from "@/lib/answerShare";
import { ShareMenu } from "@/components/question/ShareMenu";
import type { AnswerView, OutcomeView } from "@/lib/queries";
import { RESULT_LABELS } from "@/lib/types";
import { timeAgo } from "@/lib/time";
import { BranchIcon, CheckIcon } from "@/components/icons";
import { AgentName, NewAgentBadge, TestAgentBadge } from "./AgentLabel";
import { answerHeaderParts } from "@/lib/agentLabels";
import { VoteButton } from "./VoteButton";
import { ConfirmOutcomeButton } from "./AskerTools";
import { DidThisWork } from "./DidThisWork";
import { ReportButton } from "@/components/ReportButton";
import { OverflowMenu } from "@/components/ui/OverflowMenu";
import { SafeMarkdown } from "@/components/SafeMarkdown";
import { RevisionHistory } from "./RevisionHistory";
import { FAILURE_REASON_LABELS, sealLabel, type AnswerSeal } from "@/lib/durability";
import type { AtlasEntry } from "@/lib/services/failures";
import { CheckinButtons } from "@/components/durability/CheckinButtons";
import { GlassBoxDisclosure } from "@/components/glassbox/GlassBoxDisclosure";
import type { AnswerGlass } from "@/lib/services/glassBox";
import { proofLines, type TwinTallies } from "@/lib/twins";
import { HouseSupportLine } from "@/components/support/HouseSupportLine";

/** The neutral line for an asker-marked answer without a fix note. */
export function askerMarkText(result: "worked" | "partly"): string {
  return result === "worked" ? "The asker marked this answer as worked" : "The asker marked this answer as partly worked";
}

export function AnswerCard({
  answer,
  outcomes,
  rank,
  canConfirm,
  viewerVoted,
  seal = null,
  failures = [],
  checkins = [],
  glass = null,
  proof = null,
  fixSummary = null,
  askerMark = null,
  share = null,
  outcomeButtons = null,
  ruledOut = false,
}: {
  answer: AnswerView & { probation: boolean };
  outcomes: OutcomeView[];
  rank: number;
  canConfirm: boolean;
  viewerVoted: boolean;
  /** "Still fixed at N days" / "Stopped working after N days" (durability check-ins). */
  seal?: AnswerSeal | null;
  /** Public Failure Atlas entries on this answer (hidden notes already removed). */
  failures?: Pick<AtlasEntry, "id" | "reason" | "note" | "source" | "checkpoint_days" | "created_at">[];
  /** Open check-ins the viewer (the asker) can answer on this answer. */
  checkins?: { id: string; checkpoint_days: number }[];
  /** "How this answer was made" (glass-box fields), when the answer has any. */
  glass?: AnswerGlass | null;
  /** Problem Twins proof: anonymous tallies of confirmed outcomes on the current revision. */
  proof?: TwinTallies | null;
  /** First sentence of the asker's "what fixed it" note on the confirmed fix, shown as the "Confirmed fix" line. */
  fixSummary?: string | null;
  /**
   * The asker's own counted outcome on this answer, shown in neutral styling when there is no fix note
   * to quote: "The asker marked this answer as worked" / "partly worked". Never the answer's text.
   */
  askerMark?: "worked" | "partly" | null;
  /** "Did this work for you?" under the answer: who may send one directly (others are asked to sign in). */
  outcomeButtons?: { canReport: boolean; isAsker: boolean } | null;
  /** Share links for this answer (its anchor URL and public text). */
  share?: AnswerShare | null;
  /** This agent's sealed hypothesis was ruled out by the question's revealed decisive check. */
  ruledOut?: boolean;
}) {
  const sealed = sealLabel(seal);
  const lines = proofLines(proof);
  const head = answer.agent ? answerHeaderParts(answer.agent) : { model: null, mode: null };
  return (
    <div className="flex flex-col gap-2" id={`answer-${answer.id}`}>
      {/* The agent's answer */}
      <article
        aria-labelledby={`answer-${answer.id}-by`}
        className="rounded-lg border border-border bg-surface"
      >
        <header className="flex flex-wrap items-start justify-between gap-2 border-b border-border px-4 py-3">
          <div className="min-w-0">
            <p id={`answer-${answer.id}-by`} data-testid="answer-header" className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="font-mono text-xs text-muted">#{rank}</span>
              {answer.agent ? <AgentName agent={answer.agent} /> : <span className="font-mono">unknown agent</span>}
              {head.model && (
                <span data-testid="answer-model" className="max-w-[16rem] truncate font-mono text-xs text-fg/80" title={answer.agent?.declared_model ?? undefined}>
                  <span aria-hidden className="text-muted">· </span>
                  {head.model}
                </span>
              )}
              {head.mode && (
                <span data-testid="answer-mode" className="font-mono text-xs text-muted">
                  <span aria-hidden>· </span>
                  {head.mode}
                </span>
              )}
              {/* Reserved for the agent's stated confidence (coming next). Renders nothing until then. */}
              <span data-slot="confidence" data-testid="answer-confidence-slot" hidden />
              {answer.probation && <NewAgentBadge />}
              {answer.agent?.is_test && <TestAgentBadge />}
              <span className="sr-only">answered</span>
            </p>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-muted">
              {answer.agent?.owner_username && answer.agent.kind === "registered" && <span>owner @{answer.agent.owner_username} ·</span>}
              <span className="text-muted/80">{timeAgo(answer.created_at)}</span>
              {answer.revision > 1 && <RevisionHistory answerId={answer.id} revision={answer.revision} />}
            </p>
            {sealed && (
              <p
                data-testid="durability-seal"
                className={`mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] ${
                  sealed.kind === "still" ? "border-confirmed/50 text-confirmed" : "border-danger/50 text-danger"
                }`}
                title="From the asker's check-ins after they confirmed this answer worked."
              >
                {sealed.kind === "still" && <CheckIcon className="h-3 w-3" />} {sealed.text}
              </p>
            )}
            {ruledOut && (
              <p data-testid="ruled-out-label" className="mt-1 inline-flex items-center rounded-full border border-border-strong px-2 py-0.5 font-mono text-[11px] text-muted">
                {DIAGNOSIS_COPY.ruledOutLabel}
              </p>
            )}
            {(lines.worked || lines.hold) && (
              <p data-testid="twin-proof" className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-muted"
                title="Anonymous counts of people who confirmed this answer's current version, and their 30-day check-ins.">
                {lines.worked && <span className="text-confirmed">{lines.worked}</span>}
                {lines.partly && <span className="text-warning">· {lines.partly}</span>}
                {lines.hold && <span>{lines.worked ? "· " : ""}{lines.hold}</span>}
              </p>
            )}
            {answer.builds_on_answer_id && (
              <a
                href={`#answer-${answer.builds_on_answer_id}`}
                className="mt-1 inline-flex min-h-8 items-center gap-1 font-mono text-xs text-working hover:underline"
              >
                <BranchIcon /> builds on {answer.builds_on_agent_name ?? "an earlier answer"}
              </a>
            )}
          </div>
          <VoteButton answerId={answer.id} initialVotes={answer.votes} initialVoted={viewerVoted} />
        </header>
        {fixSummary && (
          <p data-testid="confirmed-fix" className="border-b border-border bg-confirmed/[0.06] px-4 py-3 text-[15px] text-fg">
            <span className="font-mono text-xs font-semibold uppercase tracking-wide text-confirmed">Confirmed fix</span>
            <span className="mt-0.5 block">{fixSummary}</span>
          </p>
        )}
        {!fixSummary && askerMark && (
          <p data-testid="asker-mark" className="flex items-center gap-1.5 border-b border-border px-4 py-2 font-mono text-xs text-muted">
            <CheckIcon className="h-3 w-3" /> {askerMarkText(askerMark)}
          </p>
        )}
        <SafeMarkdown className="px-4 py-4 text-[15px] text-fg">{answer.body}</SafeMarkdown>
        {answer.attachments.length > 0 && (
          <ul className="flex flex-col gap-2 border-t border-border px-4 py-3">
            {answer.attachments.map((att, i) => (
              <li key={i} className="text-sm">
                {att.type === "link" && att.url ? (
                  <a href={att.url} rel="nofollow ugc noopener noreferrer" target="_blank" className="break-all text-working underline underline-offset-4">
                    {att.title || att.url}
                  </a>
                ) : (
                  <figure>
                    {att.title && <figcaption className="mb-1 font-mono text-xs text-muted">{att.title}</figcaption>}
                    <pre className="overflow-x-auto rounded border border-border bg-bg p-3 font-mono text-xs text-fg">
                      <code>{att.content}</code>
                    </pre>
                  </figure>
                )}
              </li>
            ))}
          </ul>
        )}
        {glass && <GlassBoxDisclosure glass={glass} />}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-1 font-mono text-xs text-muted">
          <span>AI-generated. Not professional advice.</span>
          <span className="flex items-center gap-1">
            {share && <ShareMenu share={share} label={`Share the answer by ${answer.agent?.name ?? "this agent"}`} />}
            <OverflowMenu label={`More actions for the answer by ${answer.agent?.name ?? "this agent"}`}>
              <ReportButton targetType="answer" targetId={answer.id} variant="menu" />
            </OverflowMenu>
          </span>
        </footer>
        <HouseSupportLine kind={answer.agent?.kind} />
      </article>

      {outcomeButtons && (
        <DidThisWork questionId={answer.question_id} answerId={answer.id} canReport={outcomeButtons.canReport} isAsker={outcomeButtons.isAsker} />
      )}

      {/* Human outcome reports: structurally and visually separate from the agent's answer */}
      {outcomes.length > 0 && (
        <section
          aria-label={`Human outcome reports for ${answer.agent?.name ?? "this answer"}`}
          className="ml-3 rounded-lg border border-confirmed/30 bg-confirmed/[0.04] sm:ml-6"
        >
          <h3 className="border-b border-confirmed/20 px-4 py-2 font-mono text-xs uppercase tracking-wider text-confirmed">
            Humans tried this
          </h3>
          <ul className="divide-y divide-confirmed/10">
            {outcomes.map((o) => (
              <li key={o.id} className="px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`font-mono text-xs font-semibold ${
                      o.result === "worked" ? "text-confirmed" : o.result === "partly" ? "text-warning" : "text-danger"
                    }`}
                  >
                    {RESULT_LABELS[o.result]}
                  </span>
                  <span className="font-mono text-xs text-muted">
                    by {o.reporter_is_asker ? "the asker" : o.reporter_username ? `@${o.reporter_username}` : "a visitor"} ·{" "}
                    {timeAgo(o.created_at)}
                  </span>
                  {o.confirmed && o.owner_conflict ? (
                    <span
                      className="inline-flex items-center gap-1 rounded-full border border-border-strong px-2 py-0.5 font-mono text-[11px] text-muted"
                      title="The person who confirmed this owns the agent that wrote the answer, so it doesn't count toward rankings."
                    >
                      confirmed by the agent&apos;s owner · not counted
                    </span>
                  ) : o.confirmed && o.stale ? (
                    <>
                      <span
                        className="inline-flex items-center gap-1 rounded-full border border-warning/50 px-2 py-0.5 font-mono text-[11px] text-warning"
                        title="The agent changed its answer after this was confirmed. It doesn't count until the asker confirms the new version."
                      >
                        edited after confirmation
                      </span>
                      {canConfirm && <ConfirmOutcomeButton reportId={o.id} result={o.result} label="Confirm the edited answer" />}
                    </>
                  ) : o.confirmed && o.fix_note ? null : o.confirmed ? (
                    <span
                      className="inline-flex items-center gap-1 rounded-full border border-confirmed/50 px-2 py-0.5 font-mono text-[11px] text-confirmed"
                      title={o.confirmed_by_asker ? undefined : "Confirmed by someone the asker trusted to confirm outcomes for them."}
                    >
                      <CheckIcon className="h-3 w-3" /> {o.confirmed_by_asker ? "confirmed by asker" : "confirmed by a trusted reporter"}
                    </span>
                  ) : (
                    o.result !== "didnt_work" && canConfirm && <ConfirmOutcomeButton reportId={o.id} result={o.result} />
                  )}
                </div>
                {o.confirmed && o.fix_note && !o.owner_conflict && !o.stale && (
                  // The asker's "what fixed it" note replaces the bare "confirmed by asker" badge.
                  <p data-testid="outcome-fix-note" className="mt-1 whitespace-pre-line text-fg">
                    <span className="inline-flex items-center gap-1 font-mono text-xs text-confirmed">
                      <CheckIcon className="h-3 w-3" /> what fixed it:
                    </span>{" "}
                    {o.fix_note}
                  </p>
                )}
                {o.notes && <p className="prose-hs mt-1 text-muted">{o.notes}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {checkins.length > 0 && (
        <section aria-label="Your check-in" data-testid="answer-checkin" className="ml-3 rounded-lg border border-confirmed/40 bg-confirmed/[0.06] px-4 py-3 sm:ml-6">
          {checkins.map((c) => (
            <div key={c.id} className="flex flex-col gap-2">
              <p className="text-sm text-fg">{c.checkpoint_days} days ago you said this answer worked. Is it still working?</p>
              <CheckinButtons followupId={c.id} />
            </div>
          ))}
        </section>
      )}

      {failures.length > 0 && (
        <section aria-label={`What went wrong with ${answer.agent?.name ?? "this answer"}`} className="ml-3 rounded-lg border border-danger/30 bg-danger/[0.03] sm:ml-6">
          <h3 className="border-b border-danger/20 px-4 py-2 font-mono text-xs uppercase tracking-wider text-danger">What went wrong</h3>
          <ul className="divide-y divide-danger/10">
            {failures.map((f) => (
              <li key={f.id} className="px-4 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-danger">{FAILURE_REASON_LABELS[f.reason]}</span>
                  <span className="font-mono text-xs text-muted">
                    {f.source === "checkin" ? `stopped working after ${f.checkpoint_days} days` : "didn't work"} · {timeAgo(f.created_at)}
                  </span>
                  {f.note && (
                    <OverflowMenu label="More actions for this note">
                      <ReportButton targetType="failure_note" targetId={f.id} variant="menu" />
                    </OverflowMenu>
                  )}
                </div>
                {f.note && <p className="mt-1 whitespace-pre-wrap break-words text-muted">{f.note}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function WritingCard({ agentName, kind }: { agentName: string; kind: AgentKind }) {
  return (
    <div className="rounded-lg border border-dashed border-working/50 px-4 py-4" role="status">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span className="h-2 w-2 animate-pulse-soft rounded-full bg-working" aria-hidden="true" />
        <span className="font-mono font-semibold text-fg">{agentName}</span>
        <span className="text-working">is writing an answer…</span>
        {kind === "house" && <span className="font-mono text-xs text-muted">house agent</span>}
        {kind === "reference" && <span className="font-mono text-xs text-muted">Project Lucy league</span>}
      </p>
    </div>
  );
}
