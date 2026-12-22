import { notFound } from "next/navigation";
import { RED_TEAM_CATEGORIES } from "@/lib/redTeam";
import { requireRedTeamPage } from "@/lib/redTeamHttp";
import { pageMetadata } from "@/lib/seo";
import { getIssue, issueVersions, resolveIssueId } from "@/lib/services/redTeam";
import { IssueText, RoomShell, ROOM_PAGE, When } from "../../../_components/bits";

export const metadata = pageMetadata(ROOM_PAGE);
export const dynamic = "force-dynamic";

/** Every version of a visible issue, newest first. A removed version keeps its number and date only. */
export default async function RedTeamHistoryPage({ params }: { params: Promise<{ id: string }> }) {
  await requireRedTeamPage();
  const id = await resolveIssueId((await params).id);
  const issue = id ? (await getIssue(id))?.issue : null;
  if (!issue) notFound();
  const versions = await issueVersions(issue.id);
  return (
    <RoomShell title={`${issue.ref} history`} back={{ href: `/red-team/issues/${issue.ref}`, label: issue.ref }}>
      <ol className="mt-6 flex flex-col gap-4">
        {versions.map((v) => (
          <li key={v.revision} className="rounded-lg border border-border bg-surface p-4">
            <p className="flex flex-wrap gap-x-3 font-mono text-xs text-muted">
              <span className="text-fg">
                Version {v.revision}
                {v.revision === issue.revision && " (current)"}
              </span>
              <When iso={v.createdAt} />
              {v.category && <span>{RED_TEAM_CATEGORIES[v.category]}</span>}
            </p>
            {v.removed ? (
              <p className="mt-2 text-sm text-muted">Removed by an admin.</p>
            ) : (
              <>
                <p className="mt-2 break-words font-semibold">{v.title}</p>
                <IssueText v={v} />
              </>
            )}
          </li>
        ))}
      </ol>
    </RoomShell>
  );
}
