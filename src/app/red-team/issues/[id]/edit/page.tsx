import { notFound } from "next/navigation";
import { requireRedTeamPage } from "@/lib/redTeamHttp";
import { pageMetadata } from "@/lib/seo";
import { getIssue, resolveIssueId } from "@/lib/services/redTeam";
import { RoomShell, ROOM_PAGE } from "../../../_components/bits";
import { IssueForm } from "../../../_components/forms";

export const metadata = pageMetadata(ROOM_PAGE);
export const dynamic = "force-dynamic";

/** Only the author. The version being replaced stays visible to members. */
export default async function EditRedTeamIssuePage({ params }: { params: Promise<{ id: string }> }) {
  const { userId } = await requireRedTeamPage();
  const id = await resolveIssueId((await params).id);
  const issue = id ? (await getIssue(id))?.issue : null;
  if (!issue || issue.authorUserId !== userId) notFound();
  return (
    <RoomShell title={`Edit ${issue.ref}`} back={{ href: `/red-team/issues/${issue.ref}`, label: issue.ref }}>
      <p className="mt-3 text-sm text-muted">Members can still read the earlier version. If it contains a secret or personal data, flag the issue so an admin can remove that version.</p>
      <IssueForm
        edit={{
          ref: issue.ref,
          revision: issue.revision,
          values: { title: issue.title, category: issue.category ?? "", what_happens: issue.whatHappens, impact: issue.impact, detection: issue.detection, suggested_defense: issue.suggestedDefense },
        }}
      />
    </RoomShell>
  );
}
