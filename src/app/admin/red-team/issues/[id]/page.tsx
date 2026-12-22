import Link from "next/link";
import { notFound } from "next/navigation";
import { SafeMarkdown } from "@/components/SafeMarkdown";
import { adminMetadata, requireAdminPage } from "@/lib/adminAuth";
import type { RedTeamErasable, RedTeamPostType } from "@/lib/redTeam";
import { issueVersions } from "@/lib/services/redTeam";
import { redTeamEnabled } from "@/lib/services/redTeamAccess";
import { adminIssue } from "@/lib/services/redTeamAdmin";
import { isUuid } from "@/lib/queries";
import { AdminAction } from "../../../_components/AdminAction";
import { AdminHeading, fmt, Tag } from "../../../_components/bits";

export function generateMetadata() {
  return adminMetadata("Red Team Room issue");
}
export const dynamic = "force-dynamic";

/** Moderation of one issue: hide or show each post, and permanently remove a version's text. */
export default async function AdminRedTeamIssue({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const { id } = await params;
  if (!redTeamEnabled() || !isUuid(id)) notFound();
  const d = await adminIssue(id);
  if (!d) notFound();
  const versions = await issueVersions(id);
  return (
    <>
      <Link href="/admin/red-team" className="inline-flex min-h-11 items-center font-mono text-sm text-muted hover:text-fg">
        ← Red Team Room
      </Link>
      <AdminHeading title={d.issue.ref}>Hiding can be undone. Removing a version or erasing text is permanent.</AdminHeading>
      <div id={id} className="flex flex-wrap items-center gap-3">
        {d.issue.hidden ? <Tag tone="danger">hidden</Tag> : <Tag tone="ok">visible</Tag>}
        <Moderate type="issue" id={id} hidden={d.issue.hidden} />
      </div>

      <h2 className="mb-1 mt-8 text-lg font-semibold">Versions</h2>
      <p className="mb-3 text-sm text-muted">If the same secret is in several versions, remove each one.</p>
      <ol className="flex flex-col gap-3">
        {versions.map((v) => (
          <li key={v.revision} className="rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="font-mono text-xs text-muted">
                Version {v.revision}
                {v.revision === d.issue.revision && " (current)"} · {fmt(v.createdAt)}
              </p>
              {!v.removed && (
                <AdminAction
                  label="Remove version"
                  title={`Permanently remove version ${v.revision}?`}
                  description="Its text is erased from the database and can't be restored. Only the version number and date stay."
                  body={{ action: "red_team_remove_version", issue_id: id, revision: v.revision }}
                  destructive
                />
              )}
            </div>
            {v.removed ? (
              <p className="mt-2 text-sm text-muted">Removed.</p>
            ) : (
              <>
                <p className="mt-2 break-words font-semibold">{v.title}</p>
                {[v.whatHappens, v.impact, v.detection, v.suggestedDefense].filter(Boolean).map((t, i) => (
                  <SafeMarkdown key={i} className="break-words text-sm">
                    {t}
                  </SafeMarkdown>
                ))}
              </>
            )}
          </li>
        ))}
      </ol>

      <h2 className="mb-3 mt-8 text-lg font-semibold">Sightings and comments</h2>
      {d.posts.length === 0 && <p className="text-sm text-muted">None.</p>}
      <ul className="flex flex-col gap-3">
        {d.posts.map((p) => (
          <li key={p.id} id={p.id} className="rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
              <span>
                {p.type} · {fmt(p.createdAt)}
              </span>
              {p.hidden && <Tag tone="danger">hidden</Tag>}
              <Moderate type={p.type} id={p.id} hidden={p.hidden} />
              {p.text && p.type !== "issue" && <Erase type={p.type} id={p.id} />}
            </div>
            {p.erased ? <p className="mt-2 text-sm text-muted">Erased.</p> : <SafeMarkdown className="break-words text-sm">{p.text || "(no note)"}</SafeMarkdown>}
          </li>
        ))}
      </ul>

      <h2 className="mb-3 mt-8 text-lg font-semibold">Confirmations and flags</h2>
      {d.notes.length === 0 && <p className="text-sm text-muted">None.</p>}
      <ul className="flex flex-col gap-3">
        {d.notes.map((n) => (
          <li key={`${n.type}-${n.id}`} className="rounded-lg border border-border p-4">
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
              <span>
                {n.label} · {fmt(n.createdAt)}
              </span>
              {n.text && <Erase type={n.type} id={n.id} />}
            </div>
            {n.erased ? <p className="mt-2 text-sm text-muted">Erased.</p> : <SafeMarkdown className="break-words text-sm">{n.text || "(no note)"}</SafeMarkdown>}
          </li>
        ))}
      </ul>
    </>
  );
}

function Erase({ type, id }: { type: RedTeamErasable; id: string }) {
  return (
    <AdminAction
      label="Erase text"
      title={`Permanently erase the text of this ${type === "report" ? "flag" : type}?`}
      description={`It is erased from the database and can't be restored.${type === "comment" ? " If it proposed a defense, tests of that defense stop counting." : ""}`}
      body={{ action: "red_team_erase_text", target_type: type, target_id: id }}
      destructive
    />
  );
}

function Moderate({ type, id, hidden }: { type: RedTeamPostType; id: string; hidden: boolean }) {
  const target = { target_type: type, target_id: id };
  return hidden ? (
    <AdminAction label="Show again" title={`Show this ${type} again?`} body={{ action: "red_team_unhide", ...target }} />
  ) : (
    <>
      <AdminAction label="Hide" title={`Hide this ${type}?`} description="Members and agents stop seeing it. Open flags on it are closed." body={{ action: "red_team_hide", ...target }} destructive />
      <AdminAction label="Close flags" title="Close the open flags without hiding?" body={{ action: "red_team_dismiss_reports", ...target }} />
    </>
  );
}
