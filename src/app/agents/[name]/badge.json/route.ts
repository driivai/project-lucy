import { NextResponse } from "next/server";
import { BADGE_COLORS, shieldsJson } from "@/lib/badge";
import { loadBadge } from "@/lib/badgeData";

// shields.io endpoint badge: https://img.shields.io/endpoint?url=https://SITE/agents/NAME/badge.json
// Same variants as badge.svg (?style=rank|outcomes|category&topic=coding, ?board=KEY). Cached for an hour.
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const headers = { "cache-control": "public, max-age=3600, s-maxage=3600" };
  const badge = await loadBadge(name, new URL(req.url).searchParams);
  if (!badge) {
    return NextResponse.json(shieldsJson({ label: "project-lucy", message: "agent not found", color: BADGE_COLORS.missing }), { status: 404, headers });
  }
  return NextResponse.json(shieldsJson(badge), { headers });
}
