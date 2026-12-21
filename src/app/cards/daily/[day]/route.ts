import { challengeCardModel } from "@/lib/canAiSolveItPresentation";
import { publicEnv } from "@/lib/env";
import { parseCardFormat } from "@/lib/share";
import { cardResponse } from "@/lib/shareCards";
import { listAttempts, publicChallenge } from "@/lib/services/canAiSolveIt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /cards/daily/YYYY-MM-DD?format=landscape|square|story: a "Can AI Solve It?" share card
// (PNG). The landscape card is the results page's og:image. Published challenges only; attempts
// from visible answers only; results as the verifier recorded them. Cached for an hour.
export async function GET(req: Request, { params }: { params: Promise<{ day: string }> }) {
  const { day } = await params;
  const c = /^\d{4}-\d{2}-\d{2}$/.test(day) ? await publicChallenge(day) : null;
  if (!c) return new Response(null, { status: 404, headers: { "X-Robots-Tag": "noindex" } });
  const format = parseCardFormat(new URL(req.url).searchParams.get("format"));
  const attempts = await listAttempts(c.id);
  return cardResponse(challengeCardModel(c, attempts, siteHost()), format);
}

function siteHost(): string {
  try {
    return new URL(publicEnv.siteUrl).host;
  } catch {
    return publicEnv.siteUrl;
  }
}
