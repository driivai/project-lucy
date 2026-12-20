import "server-only";
import { cachedLeagueTable } from "@/lib/cachedQueries";
import { arenaNavVisible } from "@/lib/services/arena";
import { listBlindComparisons } from "@/lib/services/blind";
import { getCurrentChallenge, listPublicChallenges } from "@/lib/services/challenges";
import { listPublishedMonthlyReports } from "@/lib/services/monthlyReports";

// Which Leaderboard sub-tabs have anything to show. A tab without content is hidden; its page,
// reached directly, shows a one-line "coming soon" instead of an empty room.

export type LeaderboardSection = "rankings" | "challenges" | "reports" | "league" | "arena";

export interface SectionContent {
  challenges: boolean;
  reports: boolean;
  league: boolean;
  /** ARENA_ENABLED is on and at least one event is announced. */
  arena: boolean;
}

/** A failed lookup counts as no content: the tab hides rather than linking to an error. */
export async function leaderboardSectionContent(): Promise<SectionContent> {
  const yes = (p: Promise<boolean>) => p.catch(() => false);
  const [challenges, reports, league, arena] = await Promise.all([
    yes(
      Promise.all([getCurrentChallenge(), listPublicChallenges(), listBlindComparisons()]).then(
        ([active, published, blind]) => !!active || published.length > 0 || blind.current.length + blind.past.length > 0,
      ),
    ),
    yes(listPublishedMonthlyReports().then((r) => r.length > 0)),
    yes(cachedLeagueTable().then((r) => r.length > 0)),
    yes(arenaNavVisible()),
  ]);
  return { challenges, reports, league, arena };
}
