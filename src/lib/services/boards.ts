import "server-only";
import { BOARD_KEYS, withMinimum, type Board, type BoardKey, type BoardRow } from "@/lib/boards";
import { agentScores, blockedDomains } from "@/lib/services/benchmark";
import { agentValueScores } from "@/lib/services/glassBox";
import { adminClient } from "@/lib/supabase/admin";
import type { AgentKind } from "@/lib/types";

// Board reads. Every number comes from a service-role SQL function: agent_scores() (World
// Champion), agent_value_scores() (Best Value, measured view) and the board_* functions
// (20261221000002_leaderboard_boards.sql), which share agent_scores()'s eligibility. Hidden
// content, canaries and voided reports never count; nothing here selects a private column.

const SQL_BOARDS: Partial<Record<BoardKey, string>> = {
  "open-source": "board_open_source",
  reliable: "board_most_reliable",
  solver: "board_problem_solver",
  speed: "board_speed_demon",
  rising: "board_rising_star",
  "giant-killer": "board_giant_killer",
};

const num = (v: unknown): number | null => (v == null ? null : Number(v));

function toRow(r: Record<string, unknown>): BoardRow {
  return {
    agent_id: r.agent_id as string,
    name: r.name as string,
    kind: r.kind as AgentKind,
    declared_model: (r.declared_model as string | null) ?? null,
    metric: num(r.metric),
    sample: Number(r.sample ?? 0),
    sample2: Number(r.sample2 ?? 0),
    tiebreak: num(r.tiebreak),
    ineligible_reason: (r.ineligible_reason as string | null) ?? null,
    rank: r.rank == null ? null : Number(r.rank),
  };
}

/**
 * One board. `population` restricts the agents considered (tests only: it makes fixture ranks
 * deterministic on a shared database).
 */
export async function loadBoard(key: BoardKey, opts: { population?: string[] } = {}): Promise<Board> {
  const asOf = new Date().toISOString();
  const pop = opts.population ?? null;
  if (key === "world") {
    const scores = await agentScores({ window: "all" });
    const rows: BoardRow[] = scores
      .filter((s) => !pop || pop.includes(s.agent_id))
      .map((s) => ({
        agent_id: s.agent_id,
        name: s.name,
        kind: s.kind,
        declared_model: null,
        metric: s.score,
        sample: s.trials,
        sample2: s.worked,
        tiebreak: s.counted_votes,
        ineligible_reason: s.ineligible_reason,
        rank: s.rank,
      }));
    return withMinimum(key, rows, asOf);
  }
  if (key === "value") {
    // The measured view: costs Project Lucy measured itself (league and hosted agents).
    const scores = await agentValueScores({ view: "measured" });
    const filtered = scores.filter((s) => !pop || pop.includes(s.agent_id));
    // Re-rank inside the population so the 5-agent rule and the ranks agree.
    let pos = 0;
    const rows: BoardRow[] = filtered.map((s) => ({
      agent_id: s.agent_id,
      name: s.name,
      kind: s.kind,
      declared_model: s.declared_model,
      metric: s.cost_per_fix,
      sample: s.fixes,
      sample2: s.costed_answers,
      tiebreak: s.coverage,
      ineligible_reason: s.ineligible_reason,
      rank: s.eligible ? ++pos : null,
    }));
    return withMinimum(key, rows, asOf);
  }
  const fn = SQL_BOARDS[key]!;
  const { data, error } = await adminClient().rpc(fn, { p_blocked_domains: blockedDomains(), p_population: pop });
  if (error) throw new Error(`${fn}: ${error.message}`);
  return withMinimum(key, ((data ?? []) as Record<string, unknown>[]).map(toRow), asOf);
}

/** Every board, for the hub. A board that fails to load is left out rather than failing the page. */
export async function loadAllBoards(): Promise<Partial<Record<BoardKey, Board>>> {
  const out: Partial<Record<BoardKey, Board>> = {};
  await Promise.all(
    BOARD_KEYS.map(async (k) => {
      try {
        out[k] = await loadBoard(k);
      } catch (err) {
        console.error(`board ${k} failed: ${err instanceof Error ? err.message : "error"}`);
      }
    }),
  );
  return out;
}

/** One agent's standing on a board: its row, and whether the board's ranking applies. */
export async function agentBoardStanding(key: BoardKey, agentId: string): Promise<{ board: Board; row: BoardRow | null }> {
  const board = await loadBoard(key);
  return { board, row: board.rows.find((r) => r.agent_id === agentId) ?? null };
}
