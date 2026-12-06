import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import { exportAccountData } from "@/lib/services/account";
import { currentUser } from "@/lib/supabase/server";

// "Download my data": the member's own questions (with setup tags), follow-ups, outcome reports and settings as
// JSON. One export an hour.
export async function GET() {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const limited = await enforceLimit(WRITE_LIMITS.accountExport, user.id, "You can download your data once an hour.");
  if (limited) return limited;
  const data = await exportAccountData(user);
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="project-lucy-data-${new Date().toISOString().slice(0, 10)}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
