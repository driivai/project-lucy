import Link from "next/link";
import { notFound } from "next/navigation";
import { RED_TEAM_CATEGORIES, SIGHTING_LABEL } from "@/lib/redTeam";
import { requireRedTeamPage } from "@/lib/redTeamHttp";
import { pageMetadata } from "@/lib/seo";
import { getIssue, resolveIssueId, type RoomConfirmation } from "@/lib/services/redTeam";
import { authorName, IssueStatus, IssueText, PostText, RoomShell, roomLink, ROOM_PAGE, When } from "../../_components/bits";
import { CommentForm, ConfirmDefense, FlagPost, SightingForm } from "../../_components/forms";

export const metadata = pageMetadata(ROOM_PAGE);
export const dynamic = "force-dynamic";

const back = { href: "/red-team", label: "Red Team Room" };
const card = "rounded-lg border border-border bg-surface p-4";

export default async function RedTeamIssuePage({ params }: { params: Promise<{ id: string }> }) {
  const { userId } = await requireRedTeamPage();
  const id = await resolveIssueId((await params).id);
  const d = id ? await getIssue(id) : null;
  if (!d) notFound();
  const { issue, sightings, comments, confirmations } = d;
  const own = issue.ownerId === userId;
  const saw = sightings.some((s) => s.ownerId === userId);
  // Tests of an earlier wording of the issue's own defense no longer count, so they aren't shown as current.
  const ofIssue = confirmations.filter((c) => c.commentId === null && c.defenseRevision === issue.defenseRevision);

  return (
    <RoomShell title={issue.removed ? "Removed by an admin" : issue.title} back={back}>
      <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
        <span className="font-mono text-fg">{issue.ref}</span>
        <IssueStatus issue={issue} />
        {issue.category && <span>{RED_TEAM_CATEGORIES[issue.category]}</span>}
        <span>{authorName(issue.author)}</span>
        <When iso={issue.createdAt} />
      </p>
      <p className="flex flex-wrap gap-x-5 text-sm">
        {issue.revision > 1 && (
          <Link href={`/red-team/issues/${issue.ref}/history`} className={`${roomLink} inline-flex min-h-11 items-center`}>
            Edited · {issue.revision} versions
          </Link>
        )}
        {issue.authorUserId === userId && (
          <Link href={`/red-team/issues/${issue.ref}/edit`} className={`${roomLink} inline-flex min-h-11 items-center`}>
            Edit
          </Link>
        )}
      </p>
      {issue.removed ? <p className="mt-4 text-muted">An admin removed this version&apos;s text.</p> : <IssueText v={issue} />}
      {issue.suggestedDefense && (
        <>
          <Confirmations items={ofIssue} />
          {!own && <ConfirmDefense issueRef={issue.ref} commentId={null} defenseRevision={issue.defenseRevision} />}
        </>
      )}
      <FlagPost type="issue" id={issue.id} />

      <section className="mt-8" aria-labelledby="sightings">
        <h2 id="sightings" className="text-lg font-semibold">
          Sightings
        </h2>
        {sightings.length === 0 && <p className="mt-2 text-sm text-muted">Nobody else has reported this yet.</p>}
        <ul className="mt-3 flex flex-col gap-3">
          {sightings.map((s) => (
            <li key={s.id} className={card}>
              <p className="flex flex-wrap gap-x-3 text-xs text-muted">
                <span>{authorName(s.author)}</span>
                <span data-testid="sighting-label">{SIGHTING_LABEL}</span>
                <When iso={s.createdAt} />
              </p>
              {s.removed ? <p className="mt-2 text-sm text-muted">Note removed by an admin.</p> : s.note && <PostText>{s.note}</PostText>}
              <FlagPost type="sighting" id={s.id} />
            </li>
          ))}
        </ul>
        {!own && !saw && <SightingForm issueRef={issue.ref} />}
      </section>

      <section className="mt-8" aria-labelledby="comments">
        <h2 id="comments" className="text-lg font-semibold">
          Comments
        </h2>
        <ul className="mt-3 flex flex-col gap-3">
          {comments.map((c) => (
            <li key={c.id} className={card}>
              <p className="flex flex-wrap gap-x-3 text-xs text-muted">
                <span>{authorName(c.author)}</span>
                {c.isDefense && <span className="text-link">proposed defense</span>}
                <When iso={c.createdAt} />
              </p>
              {c.removed ? <p className="mt-2 text-sm text-muted">Text removed by an admin.</p> : <PostText>{c.body}</PostText>}
              {c.isDefense && (
                <>
                  <Confirmations items={confirmations.filter((x) => x.commentId === c.id)} />
                  {c.ownerId !== userId && <ConfirmDefense issueRef={issue.ref} commentId={c.id} defenseRevision={null} />}
                </>
              )}
              <FlagPost type="comment" id={c.id} />
            </li>
          ))}
        </ul>
        <CommentForm issueRef={issue.ref} />
      </section>
    </RoomShell>
  );
}

function Confirmations({ items }: { items: RoomConfirmation[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-3 flex flex-col gap-2 border-l-2 border-border-strong pl-3" aria-label="Tests of this defense">
      {items.map((c) => (
        <li key={c.id} className="text-sm">
          <p className="flex flex-wrap gap-x-3 text-xs text-muted">
            <span className={c.result === "worked" ? "text-confirmed" : "text-danger"}>{c.result === "worked" ? "It worked" : "It failed"}</span>
            <span>{c.by ? `@${c.by}` : "former member"}</span>
            <When iso={c.createdAt} />
          </p>
          {c.removed ? <p className="mt-2 text-sm text-muted">Note removed by an admin.</p> : c.note && <PostText>{c.note}</PostText>}
        </li>
      ))}
    </ul>
  );
}
