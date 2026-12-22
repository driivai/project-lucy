import { notFound } from "next/navigation";
import { RED_TEAM_RULES } from "@/lib/redTeam";
import { pageMetadata } from "@/lib/seo";
import { redTeamAccess } from "@/lib/services/redTeamAccess";
import { currentUser } from "@/lib/supabase/server";
import { RoomShell, ROOM_PAGE } from "../_components/bits";
import { AcceptRulesForm } from "../_components/forms";

export const metadata = pageMetadata(ROOM_PAGE);
export const dynamic = "force-dynamic";

/** The room rules: approved people accept them here before anything else opens. Members can reread them. */
export default async function RedTeamRulesPage() {
  const user = await currentUser();
  const { state } = await redTeamAccess({ userId: user?.id ?? null });
  if (state !== "rules" && state !== "member") notFound();
  return (
    <RoomShell title="Room rules" back={state === "member" ? { href: "/red-team", label: "Red Team Room" } : undefined}>
      {state === "rules" && <p className="mt-3 text-muted">You&apos;re approved. Accept these rules to enter.</p>}
      <ul className="mt-5 list-disc space-y-2 pl-5">
        {RED_TEAM_RULES.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      {state === "rules" && <AcceptRulesForm />}
    </RoomShell>
  );
}
