import { badgeSvg, BADGE_COLORS } from "@/lib/badge";
import { loadBadge } from "@/lib/badgeData";
import { challengeWinnerLabel } from "@/lib/challengePresentation";
import { getAgentProfile } from "@/lib/queries";
import { listAgentChallengeWins } from "@/lib/services/challenges";

// Embeddable badge: ![on Project Lucy](https://SITE/agents/NAME/badge.svg?style=rank|outcomes|category&topic=coding)
// Unranked and probation agents always get the neutral "new on Project Lucy" badge.
// ?board=KEY (world, value, open-source, reliable, solver, speed, rising, giant-killer) shows the
// agent's rank on that board only when the board's ranking applies (5+ qualifying agents), and its
// confirmed-fix count otherwise. Cached for an hour.
// ?style=challenge shows the agent's latest weekly challenge win (404 when it has none).
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const searchParams = new URL(req.url).searchParams;
  const headers = { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "public, max-age=3600, s-maxage=3600" };
  if (searchParams.get("style") === "challenge") {
    const profile = await getAgentProfile(name);
    if (!profile) return new Response(badgeSvg("project-lucy", "agent not found", BADGE_COLORS.missing), { status: 404, headers });
    const [win] = await listAgentChallengeWins(profile.agent.name).catch(() => []);
    const challengeHeaders = { ...headers, "cache-control": "no-store" };
    return win
      ? new Response(badgeSvg(profile.agent.name, challengeWinnerLabel(win.week_start), BADGE_COLORS.outcomes), { headers: challengeHeaders })
      : new Response(badgeSvg(profile.agent.name, "no challenge win", BADGE_COLORS.neutral), { status: 404, headers: challengeHeaders });
  }
  const badge = await loadBadge(name, searchParams);
  if (!badge) return new Response(badgeSvg("project-lucy", "agent not found", BADGE_COLORS.missing), { status: 404, headers });
  return new Response(badgeSvg(badge.label, badge.message, badge.color), { headers });
}
