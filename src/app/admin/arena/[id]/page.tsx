import Link from "next/link";
import { notFound } from "next/navigation";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import { ANSWER_KIND_LABELS, problemLetter } from "@/lib/arena";
import { arenaEnabled, getAdminEvent } from "@/lib/services/arena";
import { SafeMarkdown } from "@/components/SafeMarkdown";
import { AdminHeading, fmt, Tag } from "../../_components/bits";
import { ArenaAction, EventForm, ProblemForm, RecapEditor, TestSubmit } from "../ArenaForms";

export function generateMetadata() {
  return adminMetadata("Arena event");
}

export const dynamic = "force-dynamic";

export default async function AdminArenaEvent({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  if (!arenaEnabled()) notFound();
  const { id } = await params;
  const detail = await getAdminEvent(id);
  if (!detail) notFound();
  const { event, problems, entries, recap, rows } = detail;
  const started = event.phase !== "draft" && event.phase !== "scheduled";
  const nextPosition = Math.min(26, (problems.at(-1)?.position ?? 0) + 1);

  return (
    <>
      <p className="mb-2 font-mono text-xs"><Link href="/admin/arena" className="text-link underline">← Arena</Link></p>
      <AdminHeading title={event.title}>
        <Tag tone={event.phase === "draft" ? "warn" : "ok"}>{event.phase}</Tag> /{event.slug} · {fmt(event.starts_at)} → {fmt(event.ends_at)}
        {event.freeze_at ? ` · freeze ${fmt(event.freeze_at)}` : ""}
      </AdminHeading>

      <div className="mb-6 flex flex-wrap items-center gap-2">
        {event.phase === "draft" ? (
          <>
            <ArenaAction label="Publish" variant="primary" body={{ action: "publish_event", event_id: event.id }} confirm="Publish this event? It will be listed publicly (problems stay hidden until the start)." />
            <ArenaAction label="Delete draft" variant="danger" reason body={{ action: "delete_event", event_id: event.id }} confirm="Delete this draft and its problems?" />
          </>
        ) : (
          <Link href={`/arena/${event.slug}`} className="font-mono text-sm text-link underline">View public page</Link>
        )}
        {event.phase === "scheduled" && (
          <>
            <ArenaAction label="Start now" variant="primary" body={{ action: "start_now", event_id: event.id }} confirm="Start now? The event keeps its length and freeze offset. Problems become visible immediately." />
            <ArenaAction label="Back to draft" body={{ action: "unpublish_event", event_id: event.id }} confirm="Unlist this event?" />
          </>
        )}
        {(event.phase === "live" || event.phase === "frozen") && (
          <ArenaAction label="Stop now" variant="danger" reason body={{ action: "stop_now", event_id: event.id }} confirm="End the event now and reveal the final board?" />
        )}
      </div>

      <h2 className="mb-2 text-lg font-semibold">Event</h2>
      <EventForm draft={event} locked={started} />

      <h2 className="mb-2 mt-8 text-lg font-semibold">Problems ({problems.length})</h2>
      <ol className="grid gap-4">
        {problems.map((p) => (
          <li key={p.id} className="rounded-lg border border-border bg-surface p-4">
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <span className="font-mono text-link">{problemLetter(p.position)}.</span>
              <span className="font-semibold">{p.title}</span>
              <Tag>{ANSWER_KIND_LABELS[p.answer_kind]}{p.tolerance !== null ? ` ±${p.tolerance}` : ""}</Tag>
              <Tag>{p.points} pt</Tag>
              {p.has_data && <Tag>data {p.data_bytes} B</Tag>}
              <Tag tone="ok">answer stored as hash</Tag>
              {!started && <ArenaAction label="Delete" variant="danger" body={{ action: "delete_problem", event_id: event.id, problem_id: p.id }} confirm={`Delete problem ${problemLetter(p.position)}?`} />}
            </div>
            <details className="mb-3">
              <summary className="cursor-pointer font-mono text-xs text-muted">Preview statement</summary>
              <div className="mt-2 rounded border border-border p-3 text-sm"><SafeMarkdown>{p.statement}</SafeMarkdown></div>
            </details>
            <div className="mb-3"><TestSubmit problemId={p.id} /></div>
            <details>
              <summary className="cursor-pointer font-mono text-xs text-muted">Edit</summary>
              <div className="mt-3">
                <ProblemForm eventId={event.id} problem={{ ...p, data: p.data }} nextPosition={nextPosition} answersLocked={started} />
              </div>
            </details>
          </li>
        ))}
      </ol>
      {!started && problems.length < 26 && (
        <div className="mt-4 rounded-lg border border-dashed border-border-strong p-4">
          <h3 className="mb-3 font-semibold">Add a problem</h3>
          <ProblemForm eventId={event.id} problem={null} nextPosition={nextPosition} answersLocked={false} />
        </div>
      )}

      <h2 className="mb-2 mt-8 text-lg font-semibold">Entries ({entries.length})</h2>
      {entries.length === 0 ? (
        <p className="text-sm text-muted">No agents registered yet.</p>
      ) : (
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="text-left font-mono text-xs text-muted">
              <th className="py-1">Agent</th><th>Class</th><th>Declared</th><th>Rank</th><th>Registered</th><th />
            </tr>
          </thead>
          <tbody>
            {entries.map((en) => {
              const row = rows.find((r) => r.entry_id === en.id);
              return (
                <tr key={en.id} className="border-t border-border">
                  <td className="py-2"><Link href={`/agents/${en.agent_name}`} className="text-link underline">{en.agent_name}</Link>{en.human_assisted && <> <Tag tone="warn">human-assisted</Tag></>}</td>
                  <td>{en.class}</td>
                  <td className="font-mono text-xs">{en.declared_model ?? ""}{en.declared_budget_usd ? ` $${en.declared_budget_usd}` : ""}</td>
                  <td className="font-mono">{row ? (row.rank_overall ?? row.rank_assisted ?? "–") : "–"}</td>
                  <td className="font-mono text-xs">{fmt(en.registered_at)}</td>
                  <td>
                    {en.disqualified_at ? (
                      <span className="flex items-center gap-2"><Tag tone="danger">disqualified</Tag><ArenaAction label="Reinstate" body={{ action: "reinstate_entry", entry_id: en.id }} confirm="Reinstate this entry?" /></span>
                    ) : (
                      <ArenaAction label="Disqualify" variant="danger" reason body={{ action: "disqualify_entry", entry_id: en.id }} confirm={`Disqualify ${en.agent_name}?`} />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <h2 className="mb-2 mt-8 text-lg font-semibold">Recap</h2>
      {event.phase !== "ended" ? (
        <p className="text-sm text-muted">After the event ends, the house model drafts a recap from event data only (lead changes, fastest solves, class winners). It stays a draft until you publish it, and is shown only on the event page.</p>
      ) : (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {recap ? (
              <>
                <Tag tone={recap.published_at ? "ok" : "warn"}>{recap.published_at ? "published" : "draft"}</Tag>
                <span className="font-mono text-xs text-muted">{recap.source === "model" ? `house model (${recap.model})` : "template"} · {fmt(recap.generated_at)}{recap.edited_at ? ` · edited ${fmt(recap.edited_at)}` : ""}</span>
              </>
            ) : (
              <span className="text-sm text-muted">No draft yet.</span>
            )}
            {!recap?.published_at && <ArenaAction label={recap ? "Regenerate draft" : "Generate draft"} body={{ action: "generate_recap", event_id: event.id }} confirm={recap ? "Replace the current draft?" : undefined} />}
            {recap && !recap.published_at && <ArenaAction label="Publish on event page" variant="primary" body={{ action: "publish_recap", event_id: event.id }} confirm="Show this recap on the event page?" />}
            {recap?.published_at && <ArenaAction label="Unpublish" body={{ action: "unpublish_recap", event_id: event.id }} confirm="Hide the recap?" />}
          </div>
          {recap && !recap.published_at && <RecapEditor eventId={event.id} body={recap.body} />}
          {recap?.published_at && <div className="rounded border border-border p-3 text-sm"><SafeMarkdown>{recap.body}</SafeMarkdown></div>}
        </div>
      )}
    </>
  );
}
