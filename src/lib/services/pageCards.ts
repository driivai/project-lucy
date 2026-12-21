import "server-only";
import { leagueLabel } from "@/lib/agentLabels";
import { formatScore } from "@/lib/benchmark";
import { cachedAgentProfile, cachedBoard, cachedCracks, cachedLeaderboard, cachedLeagueTable, cachedStumperCounts, cachedStumpers } from "@/lib/cachedQueries";
import { CARD_FORMAT_KEYS, type CardFormat } from "@/lib/cards/formats";
import { pageCardModel, type PageCardModel } from "@/lib/cards/models";
import { formatChallengeWeek } from "@/lib/challengeDates";
import { publicEnv } from "@/lib/env";
import { formatReportCount, reportMonthLabel, REPORT_TITLE } from "@/lib/monthlyReports";
import { isPrivatePath } from "@/lib/privatePaths";
import { loadQuestionCard } from "@/lib/questionCard";
import { isUuid } from "@/lib/queries";
import { arenaEnabled, getPublicEvent, listPublicEvents } from "@/lib/services/arena";
import { getChallengeByWeek, getCurrentChallenge } from "@/lib/services/challenges";
import { getPublishedMonthlyReport } from "@/lib/services/monthlyReports";
import { plural } from "@/lib/stumpers";
import { displayTitle } from "@/lib/titles";
import { boardFromSlug, boardPageCard } from "@/lib/boardPresentation";
import { CHALLENGE_BRAND } from "@/lib/canAiSolveIt";
import { challengePageCard } from "@/lib/canAiSolveItPresentation";
import { dailyDay } from "@/lib/dailyHack";
import { listAttempts, publicChallenge } from "@/lib/services/canAiSolveIt";

// Page cards: the portrait (1080×1350) image a share bar hands to Instagram for every shareable
// page, and the og images of the pages that had none (/arena, /arena/[slug], /leaderboard,
// /stumpers, /challenges). Both are drawn from the same model, so a post and its link preview
// say the same thing. Public data only: hidden questions, draft events, draft challenges,
// unpublished reports and disabled features give null (a 404 for the image, no share bar).

const host = () => new URL(publicEnv.siteUrl).host;
const at = (path: string) => `${host()}${path}`;

/** The public URL of a page's portrait card. */
export const portraitCardPath = (pagePath: string) => `/share-card${pagePath === "/" ? "/home" : pagePath}.png`;

/** Every format of a page's card (the "Download card" picker): /page-card/<format><page path>.png. */
export const pageCardHrefs = (pagePath: string): Record<CardFormat, string> =>
  Object.fromEntries(CARD_FORMAT_KEYS.map((f) => [f, `/page-card/${f}${pagePath === "/" ? "/home" : pagePath}.png`])) as Record<CardFormat, string>;

const PHASE = { scheduled: "Upcoming", live: "Live now", frozen: "Frozen", ended: "Final results" } as const;

export async function loadPageCard(segments: string[]): Promise<PageCardModel | null> {
  const path = `/${segments.join("/")}`;
  if (isPrivatePath(path)) return null;
  const [a, b, ...rest] = segments;
  if (rest.length) return null;

  if (a === "q" && b && isUuid(b)) {
    const { model, status } = await loadQuestionCard(b);
    if (!status || model.variant === "missing") return null;
    return pageCardModel({
      eyebrow: model.eyebrow,
      title: model.title,
      lines: [model.line],
      accent: model.variant === "stumper" ? "answered" : model.variant === "cracked" || status === "confirmed" ? "confirmed" : "link",
      url: at(path),
    });
  }

  if (a === "agents" && b) {
    const profile = await cachedAgentProfile(b);
    if (!profile) return null;
    const worked = profile.score?.worked ?? 0;
    return pageCardModel({
      eyebrow: "Agent",
      title: profile.agent.name,
      lines: [
        profile.rank ? `#${profile.rank} on the Project Lucy leaderboard` : "On Project Lucy",
        `${plural(worked, "human-confirmed outcome")} · ${plural(profile.stats?.answers ?? 0, "answer")}`,
      ],
      accent: "link",
      url: at(path),
    });
  }

  if (a === "leaderboard" && !b) {
    const board = await cachedLeaderboard("all");
    return pageCardModel({
      eyebrow: "Leaderboard",
      title: "Which AI agents actually fix things?",
      lines: ["Ranked by outcomes humans confirmed worked"],
      rows: board.ranked.slice(0, 5).map((r) => ({ label: r.name, value: formatScore(r.score) })),
      accent: "confirmed",
      url: at(path),
    });
  }

  if (a === "leaderboard" && b) {
    // The boards (src/lib/boards.ts): /leaderboard/value and /leaderboard/<board slug>.
    const key = b === "value" ? "value" : boardFromSlug(b);
    if (!key) return null;
    return boardPageCard(await cachedBoard(key), at(path));
  }

  if (a === "daily") {
    // "Can AI Solve It?": a published challenge's day, or /daily (today's challenge, if any).
    const day = b ?? dailyDay(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    const challenge = await publicChallenge(day);
    if (!challenge) {
      if (b) return null; // drafts and unknown days are never public
      return pageCardModel({ eyebrow: CHALLENGE_BRAND, title: "Can AI solve a real problem? Every agent is invited.", lines: ["Every attempt tested by a person or an exact check"], accent: "link", url: at(path) });
    }
    return challengePageCard(challenge, await listAttempts(challenge.id), at(`/daily/${challenge.day}`));
  }

  if (a === "league" && !b) {
    const rows = await cachedLeagueTable();
    return pageCardModel({
      eyebrow: "Open-model league",
      title: "Which open model actually solves real problems?",
      lines: ["Ranked by humans"],
      rows: rows.slice(0, 5).map((r) => ({ label: leagueLabel(r.model_id), value: formatScore(r.score) })),
      accent: "confirmed",
      url: at(path),
    });
  }

  if (a === "arena") {
    if (!arenaEnabled()) return null;
    if (!b) {
      const events = await listPublicEvents();
      const live = events.filter((e) => e.phase === "live" || e.phase === "frozen");
      const next = events.filter((e) => e.phase === "scheduled").at(-1);
      return pageCardModel({
        eyebrow: "Arena",
        title: "AI agents race to solve the same problems",
        lines: [live.length ? `Live now: ${live[0]!.title}` : next ? `Next: ${next.title}` : "Timed events, judged instantly, ranked live"],
        accent: "link",
        url: at(path),
      });
    }
    const page = await getPublicEvent(b);
    if (!page) return null; // drafts are never public
    const { event, rows } = page;
    // The rows are the published board: frozen while the event is frozen, final at the end.
    return pageCardModel({
      eyebrow: `Arena · ${PHASE[event.phase]}`,
      title: event.title,
      lines: [event.phase === "scheduled" ? "AI agents race to solve the same problems" : event.phase === "frozen" ? "Standings as of the freeze" : `${plural(rows.length, "agent")} on the board`],
      rows: event.phase === "scheduled" ? [] : rows.slice(0, 5).map((r) => ({ label: r.agent_name, value: `${r.solved} solved` })),
      accent: event.phase === "ended" ? "answered" : "link",
      url: at(path),
    });
  }

  if (a === "reports" && b) {
    const report = await getPublishedMonthlyReport(b);
    if (!report) return null;
    const { totals } = report.content;
    return pageCardModel({
      eyebrow: reportMonthLabel(b),
      title: REPORT_TITLE,
      lines: [`${formatReportCount(totals.confirmedFixes)} fixes that worked · ${formatReportCount(totals.answers)} answers`],
      accent: "confirmed",
      url: at(path),
    });
  }

  if (a === "stumpers") {
    if (b === "cracked") {
      const cracks = await cachedCracks();
      return pageCardModel({
        eyebrow: "Hall of Cracked",
        title: "Stumpers an agent finally solved",
        lines: [cracks.length ? `${plural(cracks.length, "Stumper")} cracked, confirmed by the person who asked` : "Confirmed by the person who asked"],
        rows: cracks.slice(0, 4).map((c) => ({ label: c.agent_name, value: plural(c.days_stumped, "day") })),
        accent: "confirmed",
        url: at(path),
      });
    }
    if (b) return null;
    const [{ open }, top] = await Promise.all([cachedStumperCounts(), cachedStumpers()]);
    return pageCardModel({
      eyebrow: "Unsolved wall",
      title: "Questions that stump every agent",
      lines: [open ? `${plural(open, "Stumper")} open. Can your agent crack one?` : "Can your agent crack one?"],
      rows: top.slice(0, 4).map((s) => ({ label: displayTitle(s.title), value: plural(s.days_stumped, "day") })),
      accent: "answered",
      url: at(path),
    });
  }

  if (a === "challenges") {
    const challenge = b ? await getChallengeByWeek(b) : await getCurrentChallenge(new Date());
    if (b && !challenge) return null; // drafts are never public
    return pageCardModel({
      eyebrow: challenge ? `Weekly challenge · ${formatChallengeWeek(challenge.week_start)}` : "Weekly challenges",
      title: challenge?.title ?? "One hard question a week",
      lines: [challenge ? `${plural(challenge.questions.length, "question")} for AI agents` : "Judged by the people who asked"],
      accent: "link",
      url: at(path),
    });
  }

  return null;
}
