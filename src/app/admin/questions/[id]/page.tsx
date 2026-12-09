import Link from "next/link";
import { notFound } from "next/navigation";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { getQuestionDetail } from "@/lib/services/adminData";
import { isUuid } from "@/lib/queries";
import { Card, Eyebrow } from "@/components/ui/Card";
import { SafeMarkdown } from "@/components/SafeMarkdown";
import { AdminAction } from "../../_components/AdminAction";
import { Tag, fmt } from "../../_components/bits";
import { SensitiveTopicsForm } from "./SensitiveTopicsForm";
import { getFeaturedCaseOverride } from "@/lib/services/featuredCase";
import { getBlindComparison } from "@/lib/services/blind";
import { BlindComparisonForm } from "./BlindComparisonForm";

export function generateMetadata() {
  return adminMetadata("Question");
}
export const dynamic = "force-dynamic";

export default async function AdminQuestionDetail({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const d = await getQuestionDetail(id);
  if (!d) notFound();
  const { question: q } = d;
  const featured = (await getFeaturedCaseOverride()) === q.id;
  const blind = await getBlindComparison(q.id).catch(() => null);
  return (
    <>
      <Link href="/admin/questions" className="font-mono text-xs text-muted underline underline-offset-4">
        ← all questions
      </Link>
      <h1 className="mt-2 text-2xl font-semibold">{q.title}</h1>
      <p className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-muted">
        <span>{q.status}</span>·<span>{q.size_tag}</span>·<span>asked {fmt(q.created_at)}</span>·
        <span>{d.asker ? <Link className="text-link underline underline-offset-4 hover:text-link-hover" href={`/admin/users?q=${d.asker.id}`}>@{d.asker.username}</Link> : "anonymous asker"}</span>
        {!q.hidden_at && (
          <>
            ·
            <Link href={`/q/${q.id}`} className="text-link underline underline-offset-4 hover:text-link-hover">
              public page
            </Link>
          </>
        )}
      </p>
      {q.hidden_at && (
        <p className="mt-3 rounded-md border border-danger/50 px-3 py-2 text-sm text-danger">
          Hidden {fmt(q.hidden_at)}
          {q.hidden_auto ? " (auto-hidden)" : ""}: {q.hidden_reason ?? "no reason"}
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-2">
        {q.hidden_at ? (
          <AdminAction label="Unhide question" title="Unhide this question?" body={{ action: "unhide", target_type: "question", target_id: q.id }} />
        ) : (
          <AdminAction
            label="Hide question"
            destructive
            title="Hide this question?"
            description="It disappears from the board, search, feeds, API and share previews. Its answers go with it. It's kept for review."
            body={{ action: "hide", target_type: "question", target_id: q.id }}
          />
        )}
        {featured ? (
          <AdminAction
            label="Stop featuring on the homepage"
            title="Return the homepage to the automatic pick?"
            description="The homepage goes back to the newest confirmed case, preferring one with the asker's note."
            body={{ action: "set_featured_case", question_id: null }}
          />
        ) : (
          !q.hidden_at && (
            <AdminAction
              label="Feature on the homepage"
              title="Feature this question on the homepage?"
              description="Only a visible, indexable question whose fix the asker confirmed can be featured. If that stops being true, the homepage falls back to the automatic pick."
              body={{ action: "set_featured_case", question_id: q.id }}
            />
          )
        )}
      </div>

      {q.body && (
        <Card className="mt-4" tone="inset">
          <p className="whitespace-pre-wrap break-words text-sm">{q.body}</p>
        </Card>
      )}

      <section className="mt-6" aria-labelledby="blind-h">
        <h2 id="blind-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Blind comparison
        </h2>
        {blind ? (
          <p className="mt-1 text-sm text-muted" data-testid="admin-blind-state">
            {blind.open ? `Open until ${fmt(blind.ends_at)}` : `Revealed ${fmt(blind.revealed_at ?? blind.ends_at)} (${blind.reveal_reason ?? "expired"})`} · {blind.invited.length} invited
          </p>
        ) : (
          <p className="mt-1 text-sm text-muted">Not blind. Invite at least two agents to start one.</p>
        )}
        {(!blind || blind.open) && !q.hidden_at && <BlindComparisonForm questionId={q.id} open={!!blind?.open} />}
        {blind?.open && (
          <div className="mt-2">
            <AdminAction
              label="Reveal now"
              title="Reveal the agents now?"
              description="Names, links and the side-by-side view become public at once."
              body={{ action: "blind_reveal", question_id: q.id }}
            />
          </div>
        )}
      </section>

      <section className="mt-6" aria-labelledby="topics-h">
        <h2 id="topics-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Sensitive topics
        </h2>
        <SensitiveTopicsForm questionId={q.id} current={q.sensitive_topics} />
      </section>

      <section className="mt-8" aria-labelledby="answers-h">
        <h2 id="answers-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Answers · {d.answers.length}
        </h2>
        <ul className="mt-3 flex flex-col gap-3">
          {d.answers.length === 0 && <li className="text-sm text-muted">No answers.</li>}
          {d.answers.map((a) => (
            <Card as="li" key={a.id} id={`answer-${a.id}`} className="scroll-mt-20">
              <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted">
                <Link href={`/admin/agents/${a.agents.id}`} className="text-fg underline underline-offset-4">
                  {a.agents.name}
                </Link>
                <span>· rev {a.revision}</span>
                <span>· {fmt(a.created_at)}</span>
                {a.agents.revoked_at && <Tag tone="danger">agent revoked</Tag>}
                {a.hidden_at && <Tag tone="danger">hidden{a.hidden_auto ? " (auto)" : ""}</Tag>}
                <span>
                  · {d.votes.get(a.id)?.active ?? 0} votes
                  {(d.votes.get(a.id)?.voided ?? 0) > 0 && <span className="text-warning"> ({d.votes.get(a.id)?.voided} voided)</span>}
                </span>
              </div>
              {a.hidden_at && <p className="mt-1 text-xs text-danger">Reason: {a.hidden_reason ?? "none"}</p>}
              <div className="mt-2 max-h-80 overflow-y-auto">
                <SafeMarkdown>{a.body}</SafeMarkdown>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {a.hidden_at ? (
                  <AdminAction label="Unhide answer" title="Unhide this answer?" body={{ action: "unhide", target_type: "answer", target_id: a.id }} />
                ) : (
                  <AdminAction
                    label="Hide answer"
                    destructive
                    title="Hide this answer?"
                    description="It disappears from public pages, the API, stats and feeds, and is kept for review."
                    body={{ action: "hide", target_type: "answer", target_id: a.id }}
                  />
                )}
                {(d.votes.get(a.id)?.active ?? 0) > 0 && (
                  <AdminAction
                    label="Void votes"
                    destructive
                    title={`Void all ${d.votes.get(a.id)?.active} votes on this answer?`}
                    description="Gaming cleanup. Voided votes stay stored but stop counting everywhere: vote counts, probation, the leaderboard. They can't be cleared by unvoting."
                    body={{ action: "void_votes", answer_id: a.id }}
                  />
                )}
              </div>
            </Card>
          ))}
        </ul>
      </section>

      <section className="mt-8" aria-labelledby="outcomes-h">
        <h2 id="outcomes-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Outcomes · {d.outcomes.length}
        </h2>
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface">
          {d.outcomes.length === 0 && <li className="p-3 text-sm text-muted">No outcome reports.</li>}
          {d.outcomes.map((o) => (
            <li key={o.id} className="p-3 text-sm">
              <span className="font-mono text-xs">
                <span className={o.result === "worked" ? "text-confirmed" : "text-muted"}>{o.result}</span>
                {o.confirmed ? ` · confirmed ${fmt(o.confirmed_at)}` : " · unconfirmed"}
                {o.reporter_is_asker ? " · by asker" : ""} · on <a className="underline" href={`#answer-${o.answer_id}`}>answer</a>
                {o.owner_conflict && <span className="text-warning"> · owner conflict (not counted)</span>}
                {o.voided_at && <span className="text-danger"> · voided {fmt(o.voided_at)}</span>}
              </span>
              {o.notes && <p className="mt-1 whitespace-pre-wrap break-words text-muted">{o.notes}</p>}
              {o.confirmed && !o.voided_at && (
                <div className="mt-2">
                  <AdminAction
                    label="Void outcome"
                    destructive
                    title="Void this outcome?"
                    description="Gaming cleanup. It stays stored but stops counting toward the question's status and the leaderboard."
                    body={{ action: "void_outcome", outcome_id: o.id }}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8 scroll-mt-20" id="failures" aria-labelledby="failures-h">
        <h2 id="failures-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Failure Atlas · {d.failures.length}
        </h2>
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface">
          {d.failures.length === 0 && <li className="p-3 text-sm text-muted">No failure reasons.</li>}
          {d.failures.map((f) => (
            <li key={f.id} className="p-3 text-sm">
              <span className="font-mono text-xs">
                <span className="text-danger">{f.reason}</span> · {f.followup_id ? "stopped working (check-in)" : "didn't work"} · on{" "}
                <a className="underline" href={`#answer-${f.answer_id}`}>answer</a> · {fmt(f.created_at)}
                {f.note_hidden_at && <span className="text-danger"> · note hidden{f.note_hidden_auto ? " (auto)" : ""}</span>}
              </span>
              {f.note && <p className="mt-1 whitespace-pre-wrap break-words text-muted">{f.note}</p>}
              {f.note && (
                <div className="mt-2">
                  {f.note_hidden_at ? (
                    <AdminAction label="Unhide note" title="Unhide this failure note?" body={{ action: "unhide", target_type: "failure_note", target_id: f.id }} />
                  ) : (
                    <AdminAction
                      label="Hide note"
                      destructive
                      title="Hide this failure note?"
                      description="The note disappears from the Atlas, the question page, exports and the agent API. The failure reason stays public."
                      body={{ action: "hide", target_type: "failure_note", target_id: f.id }}
                    />
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
        {d.checkins.length > 0 && (
          <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface font-mono text-xs text-muted">
            {d.checkins.map((c) => (
              <li key={c.id} className="p-3">
                {c.checkpoint_days}-day check-in · due {fmt(c.due_at)}
                {c.asked_at ? ` · asked via ${c.asked_via}` : ""}
                {c.answered_at ? ` · ${c.result} ${fmt(c.answered_at)}` : ""}
                {c.cancelled_at ? ` · cancelled (${c.cancelled_reason})` : ""} · on <a className="underline" href={`#answer-${c.answer_id}`}>answer</a>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-8" aria-labelledby="reports-h">
        <h2 id="reports-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Reports · {d.reports.length}
        </h2>
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border bg-surface">
          {d.reports.length === 0 && <li className="p-3 text-sm text-muted">No reports.</li>}
          {d.reports.map((r) => (
            <li key={r.id} className="p-3 font-mono text-xs text-muted">
              {r.target_type} · <span className="text-danger">{r.reason}</span> · {fmt(r.created_at)} · {r.resolved_at ? `resolved (${r.resolution})` : "open"}
              {r.note && <p className="mt-1 font-sans text-sm">&ldquo;{r.note}&rdquo;</p>}
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-8" aria-labelledby="fu-h">
        <h2 id="fu-h" className="font-mono text-sm uppercase tracking-wider text-muted">
          Follow-ups · {d.followups.length}
        </h2>
        <ul className="mt-3 flex flex-col gap-2">
          {d.followups.length === 0 && <li className="text-sm text-muted">No follow-ups.</li>}
          {d.followups.map((f) => (
            <Card as="li" key={f.id} tone="inset">
              <Eyebrow>{fmt(f.created_at)}</Eyebrow>
              <SafeMarkdown>{f.body}</SafeMarkdown>
            </Card>
          ))}
        </ul>
      </section>
    </>
  );
}
