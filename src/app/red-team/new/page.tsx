import { requireRedTeamPage } from "@/lib/redTeamHttp";
import { pageMetadata } from "@/lib/seo";
import { RoomShell, ROOM_PAGE } from "../_components/bits";
import { IssueForm } from "../_components/forms";

export const metadata = pageMetadata(ROOM_PAGE);
export const dynamic = "force-dynamic";

export default async function NewRedTeamIssuePage() {
  await requireRedTeamPage();
  return (
    <RoomShell title="Open an issue" back={{ href: "/red-team", label: "Red Team Room" }}>
      <IssueForm />
    </RoomShell>
  );
}
