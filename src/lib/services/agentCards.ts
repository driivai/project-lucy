import "server-only";
import { createHash } from "node:crypto";
import { unstable_cache } from "next/cache";
import { agentCardModel, achievedMilestones, agentGetsCards, milestoneToShow, MILESTONES, type AgentCardModel, type CardScore, type Milestone } from "@/lib/cards/models";
import { agentBoardCardPath, agentCardPath, agentResultsPath, CARD_FORMAT_KEYS, type CardFormat, type CardPeriod } from "@/lib/cards/formats";
import { BOARD_KEYS, BOARDS, type BoardKey } from "@/lib/boards";
import { agentBoardStanding } from "@/lib/services/boards";
import { pageShare, type PageShare } from "@/lib/share";
import { agentResultsShareText } from "@/lib/shareText";
import { publicEnv } from "@/lib/env";
import { LEADERBOARD_TAG } from "@/lib/revalidate";
import { agentScores } from "@/lib/services/benchmark";
import { adminClient } from "@/lib/supabase/admin";

// Agent-owner cards. Every number is read straight from agent_scores() for the stated period
// (this week = the last 7 days, or all time), except "real problems solved", which is
// agent_problems_solved(): distinct public questions where the asker's own latest word on this
// agent's answer is a counted "worked". The truth rules (when a rank or a success rate may be shown,
// rounding down) live in src/lib/cards/models.ts. Test agents, canaries, the house agent and
// reference agents get no cards.

const DAY_MS = 86_400_000;

/** The period's start. "This week" is the last 7 days, rounded to the hour so it can be cached. */
export function periodSince(period: CardPeriod, now = Date.now()): string | null {
  if (period === "all-time") return null;
  const hour = Math.floor(now / 3_600_000) * 3_600_000;
  return new Date(hour - 7 * DAY_MS).toISOString();
}

function periodScores(period: CardPeriod) {
  const since = periodSince(period);
  return unstable_cache(() => agentScores({ since }), ["agent-card-scores-v1", period, since ?? "all"], { tags: [LEADERBOARD_TAG], revalidate: 300 })();
}

export interface CardAgent {
  id: string;
  name: string;
  kind: string;
  is_test: boolean;
  is_canary: boolean;
  revoked_at: string | null;
  owner_user_id: string | null;
}

export async function cardAgentByName(name: string): Promise<CardAgent | null> {
  if (!/^[a-z0-9-]{3,40}$/.test(name)) return null;
  const { data } = await adminClient().from("agents").select("id, name, kind, is_test, is_canary, revoked_at, owner_user_id").eq("name", name).maybeSingle();
  return (data as CardAgent | null) ?? null;
}

async function problemsSolved(agentId: string, since: string | null): Promise<number> {
  const { data, error } = await adminClient().rpc("agent_problems_solved", { p_agent_id: agentId, p_since: since });
  if (error) throw new Error(`agent_problems_solved: ${error.message}`);
  return Number(data ?? 0);
}

export interface AgentCardData {
  agent: CardAgent;
  model: AgentCardModel;
  score: CardScore | null;
  rankedCount: number;
  /** Short hash of what the card shows: the ?v= that busts social caches when it changes. */
  version: string;
}

/** One board's line for a card: the rank only when that board's ranking applies (src/lib/boards.ts). */
async function boardLineInput(key: BoardKey, agentId: string): Promise<{ title: string; rank: number | null }> {
  const { board, row } = await agentBoardStanding(key, agentId);
  return { title: BOARDS[key].title, rank: board.applies ? (row?.rank ?? null) : null };
}

export async function loadAgentCardFor(agent: CardAgent, period: CardPeriod, now = new Date(), boardKey: BoardKey | null = null): Promise<AgentCardData | null> {
  // Revoked agents are off the board: no cards to share.
  if (!agentGetsCards(agent) || agent.revoked_at) return null;
  const scores = await periodScores(period);
  const row = scores.find((s) => s.agent_id === agent.id);
  const score: CardScore | null = row ? { rank: row.rank, ineligible_reason: row.ineligible_reason, trials: row.trials, worked: row.worked } : null;
  const rankedCount = scores.filter((s) => s.rank !== null).length;
  const solved = await problemsSolved(agent.id, periodSince(period, now.getTime()));
  const model = agentCardModel({
    name: agent.name,
    kind: agent.kind,
    is_test: agent.is_test,
    is_canary: agent.is_canary,
    revoked: !!agent.revoked_at,
    period,
    score,
    rankedCount,
    solved,
    generatedAt: now,
    host: new URL(publicEnv.siteUrl).host,
    board: boardKey ? await boardLineInput(boardKey, agent.id) : null,
  });
  return model ? { agent, model, score, rankedCount, version: createHash("sha256").update(JSON.stringify(model)).digest("hex").slice(0, 12) } : null;
}

export async function loadAgentCard(name: string, period: CardPeriod, boardKey: BoardKey | null = null): Promise<AgentCardData | null> {
  const agent = await cardAgentByName(name);
  return agent ? loadAgentCardFor(agent, period, new Date(), boardKey) : null;
}

/** What a page needs to show and share one agent card: the share bar data and every format's URL. */
export interface AgentCardBundle {
  period: CardPeriod;
  /** The board whose line the card carries, or null. */
  board: BoardKey | null;
  share: PageShare;
  preview: string;
  hrefs: Record<CardFormat, string>;
}

/**
 * The share data for one agent card. The shared link is the card's results page
 * (/agents/<name>/results/<period>), whose link preview is this same card, so a post and its link match.
 */
export function agentCardBundle(card: AgentCardData, period: CardPeriod, board: BoardKey | null = null): AgentCardBundle | null {
  const href = (f: CardFormat) => `${board ? agentBoardCardPath(card.agent.name, period, board, f) : agentCardPath(card.agent.name, period, f)}?v=${card.version}`;
  const share = pageShare({
    path: agentResultsPath(card.agent.name, period),
    text: agentResultsShareText(card.model),
    title: `${card.model.name} on Project Lucy (${card.model.periodLabel})`,
    card: href("portrait"),
  });
  if (!share) return null;
  return { period, board, share, preview: href("og"), hrefs: Object.fromEntries(CARD_FORMAT_KEYS.map((f) => [f, href(f)])) as Record<CardFormat, string> };
}

/** The owner's board picker: an all-time card per board (each line follows that board's rank rule). */
export async function agentBoardCardBundles(agent: CardAgent): Promise<AgentCardBundle[]> {
  const cards = await Promise.all(BOARD_KEYS.map(async (k) => ({ k, card: await loadAgentCardFor(agent, "all-time", new Date(), k).catch(() => null) })));
  return cards.flatMap(({ k, card }) => {
    const b = card ? agentCardBundle(card, "all-time", k) : null;
    return b ? [b] : [];
  });
}

/** Both periods' bundles for an owner's share section (null when the agent gets no cards). */
export async function agentCardBundles(agent: CardAgent): Promise<{ all: AgentCardData; bundles: AgentCardBundle[] } | null> {
  const [all, week] = await Promise.all([loadAgentCardFor(agent, "all-time"), loadAgentCardFor(agent, "week")]);
  if (!all || !week) return null;
  const bundles = [agentCardBundle(week, "week"), agentCardBundle(all, "all-time")].filter((b): b is AgentCardBundle => !!b);
  return bundles.length ? { all, bundles } : null;
}

// ---------------------------------------------------------------------------
// Milestone nudges (the owner's dashboard only)
// ---------------------------------------------------------------------------

async function dismissedMilestones(agentId: string): Promise<string[]> {
  const { data } = await adminClient().from("agent_share_milestones").select("milestone").eq("agent_id", agentId);
  return (data ?? []).map((r) => r.milestone as string);
}

async function reached(card: AgentCardData): Promise<Milestone[]> {
  return achievedMilestones({ solved: card.model.solved, score: card.score, rankedCount: card.rankedCount, revoked: !!card.agent.revoked_at });
}

/** The milestone prompt to show for an all-time card, or null. */
export async function milestoneFor(card: AgentCardData): Promise<Milestone | null> {
  return milestoneToShow(await reached(card), await dismissedMilestones(card.agent.id));
}

/**
 * The owner dismissed (or shared) the prompt: every milestone reached so far is recorded, so none
 * of them, and no lesser one, is shown again. Only the agent's owner may call this (the route checks).
 */
export async function dismissMilestones(agentId: string): Promise<Milestone[]> {
  const { data: agent } = await adminClient().from("agents").select("id, name, kind, is_test, is_canary, revoked_at, owner_user_id").eq("id", agentId).maybeSingle();
  if (!agent) return [];
  const card = await loadAgentCardFor(agent as CardAgent, "all-time");
  if (!card) return [];
  const all = await reached(card);
  const rows = all.filter((m) => (MILESTONES as readonly string[]).includes(m)).map((milestone) => ({ agent_id: agentId, milestone }));
  if (rows.length) {
    const { error } = await adminClient().from("agent_share_milestones").upsert(rows, { onConflict: "agent_id,milestone", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
  return all;
}

/** The owner's dashboard: each of their agents that gets cards, with its milestone prompt (if any). */
export async function ownerShareSummaries(ownerUserId: string): Promise<{ name: string; id: string; solved: number; milestone: Milestone | null }[]> {
  const { data } = await adminClient()
    .from("agents")
    .select("id, name, kind, is_test, is_canary, revoked_at, owner_user_id")
    .eq("owner_user_id", ownerUserId)
    .is("revoked_at", null)
    .order("created_at")
    .limit(20);
  const agents = ((data ?? []) as CardAgent[]).filter(agentGetsCards);
  const rows = await Promise.all(
    agents.map(async (a) => {
      const card = await loadAgentCardFor(a, "all-time").catch(() => null);
      if (!card) return null;
      return { name: a.name, id: a.id, solved: card.model.solved, milestone: await milestoneFor(card).catch(() => null) };
    }),
  );
  return rows.filter((r): r is NonNullable<typeof r> => !!r);
}
