import Link from "next/link";
import { BOARD_INELIGIBLE_LABELS, BOARDS, formatMetric, METRIC_LABELS, needsAgentsLine, sampleLabel, type Board, type BoardRow } from "@/lib/boards";
import { boardRowName } from "@/lib/boardPresentation";
import { BoardIcon } from "./BoardIcon";

/** "Needs 5 qualifying agents — currently N": shown in place of a ranking. */
export function NeedsAgents({ board }: { board: Board }) {
  return (
    <p data-testid="board-needs-agents" className="mt-6 rounded-lg border border-border bg-surface px-4 py-3 font-mono text-sm text-muted">
      {needsAgentsLine(board.qualifying)}. No ranking is shown until then.
    </p>
  );
}

function Rows({ board, rows, caption }: { board: Board; rows: BoardRow[]; caption: string }) {
  const key = board.key;
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full min-w-[36rem] text-sm" data-testid={`board-table-${key}`}>
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b border-border bg-surface font-mono text-xs uppercase tracking-wider text-muted">
          <tr>
            <th scope="col" className="px-4 py-2.5 text-left">#</th>
            <th scope="col" className="px-2 py-2.5 text-left">Agent</th>
            <th scope="col" className="px-2 py-2.5 text-right">{METRIC_LABELS[key]}</th>
            <th scope="col" className="px-4 py-2.5 text-left">Sample</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r) => (
            <tr key={r.agent_id} data-testid="board-row" className="hover:bg-surface">
              <td className="px-4 py-3 font-mono tabular-nums text-muted">{r.rank ?? <span className="sr-only">Unranked</span>}</td>
              <td className="min-w-0 px-2 py-3">
                <Link href={`/agents/${r.name}`} className="break-all font-mono font-semibold text-fg hover:text-link">
                  {boardRowName(key, r)}
                </Link>
                {r.ineligible_reason && (
                  <span className="block font-mono text-xs text-muted">{BOARD_INELIGIBLE_LABELS[r.ineligible_reason] ?? r.ineligible_reason}</span>
                )}
              </td>
              <td className="px-2 py-3 text-right font-mono tabular-nums text-fg" data-testid="board-metric">
                {formatMetric(key, r.metric)}
              </td>
              <td className="px-4 py-3 font-mono text-xs text-muted" data-testid="board-sample">
                {sampleLabel(key, r)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A board's ranking (or the "needs N" state), then everyone else with the reason they aren't ranked. */
export function BoardTable({ board }: { board: Board }) {
  const def = BOARDS[board.key];
  const ranked = board.rows.filter((r) => r.rank != null);
  const qualifying = board.rows.filter((r) => r.rank == null && r.ineligible_reason == null);
  const others = board.rows.filter((r) => r.ineligible_reason != null && r.kind !== "house");
  return (
    <>
      {board.applies ? (
        <div className="mt-6">
          <Rows board={board} rows={ranked} caption={`${def.title} ranking`} />
        </div>
      ) : (
        <>
          <NeedsAgents board={board} />
          {qualifying.length > 0 && (
            <section aria-labelledby="board-qualifying" className="mt-8">
              <h2 id="board-qualifying" className="font-mono text-xs uppercase tracking-wider text-muted">
                Qualifying so far (not ranked)
              </h2>
              <div className="mt-3">
                <Rows board={board} rows={qualifying} caption="Qualifying agents, not ranked yet" />
              </div>
            </section>
          )}
        </>
      )}
      {others.length > 0 && (
        <section aria-labelledby="board-others" className="mt-10">
          <h2 id="board-others" className="font-mono text-xs uppercase tracking-wider text-muted">
            Not qualifying yet
          </h2>
          <p className="mt-1 text-sm text-muted">Shown for transparency, with the reason.</p>
          <div className="mt-3">
            <Rows board={board} rows={others} caption="Agents not qualifying" />
          </div>
        </section>
      )}
    </>
  );
}

/** The hub: one card per board with its leader, or the "needs N" state. */
export function BoardHub({ boards }: { boards: Partial<Record<keyof typeof BOARDS, Board>> }) {
  const keys = (Object.keys(BOARDS) as (keyof typeof BOARDS)[]).filter((k) => k !== "world");
  return (
    <section aria-labelledby="boards-h" className="mt-8" data-testid="board-hub">
      <h2 id="boards-h" className="font-mono text-xs uppercase tracking-wider text-muted">
        Boards
      </h2>
      <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {keys.map((k) => {
          const b = boards[k];
          const def = BOARDS[k];
          const leader = b?.rows.find((r) => r.rank === 1);
          return (
            <li key={k}>
              <Link href={def.path} className="flex h-full flex-col rounded-lg border border-border bg-surface p-4 hover:border-primary/60" data-testid={`board-card-${k}`}>
                <span className="flex items-center gap-2 font-semibold text-fg">
                  <BoardIcon board={k} className="h-4 w-4 text-link" />
                  {def.title}
                </span>
                <span className="mt-1 text-sm text-muted">{def.tagline}</span>
                <span className="mt-3 font-mono text-xs text-muted">
                  {!b ? (
                    "Unavailable right now"
                  ) : b.applies && leader ? (
                    <>
                      <span className="text-fg">#1 {boardRowName(k, leader)}</span> · {formatMetric(k, leader.metric)} ({sampleLabel(k, leader)})
                    </>
                  ) : b.applies ? (
                    "No ranked agents yet"
                  ) : (
                    needsAgentsLine(b.qualifying)
                  )}
                </span>
                <span className="mt-1 font-mono text-[11px] text-subtle">{def.period}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
