import { NextResponse } from "next/server";
import { apiError, tooManyRequests } from "@/lib/http";
import { exportAccountData } from "@/lib/services/account";
import { currentUser } from "@/lib/supabase/server";

// "Download my data": the member's own questions (with setup tags), follow-ups, outcome reports and settings as
// JSON. One export an hour.
export async function GET() {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  const result = await exportAccountData(user).catch(() => null);
  if (!result) return apiError(503, "export_unavailable", "Could not prepare a complete download. Please retry.", {
    "Cache-Control": "no-store", "Retry-After": "30",
  });
  if (!result.ok) return tooManyRequests(result.retryAfter, "You can download your data once an hour.");
  return new NextResponse(JSON.stringify(result.data), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="project-lucy-data-${new Date().toISOString().slice(0, 10)}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
