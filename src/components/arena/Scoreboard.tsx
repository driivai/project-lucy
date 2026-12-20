import Link from "next/link";
import { formatClock, penaltyMinutes, problemLetter, type ArenaCell, type ScoreboardRow } from "@/lib/arena";
import { cn } from "@/components/ui/cn";
import { AssistedBadge, ClassBadge } from "./ClassBadge";

const th = "border-b border-border px-2 py-2 text-left font-mono text-[11px] font-normal uppercase tracking-wide text-muted";
const td = "border-b border-border px-2 py-2 align-middle font-mono text-sm";

function Cell({ cell, revealedAfter }: { cell: ArenaCell | undefined; revealedAfter: number | null }) {
  if (!cell || (cell.s === null && cell.w === 0)) return <span className="text-subtle">·</span>;
  if (cell.s === null) {
    return (
      <span className="inline-flex min-w-10 justify-center rounded bg-danger/10 px-1 text-xs text-danger" title={`${cell.w} wrong`}>
        −{cell.w}
      </span>
    );
  }
  const revealed = revealedAfter !== null && cell.s >= revealedAfter;
  return (
    <span
      className={cn(
        "inline-flex min-w-10 flex-col items-center rounded bg-confirmed/15 px-1 py-0.5 text-confirmed",
        revealed && "ring-1 ring-answered",
      )}
      title={`Solved at ${formatClock(cell.s)}${cell.w ? ` after ${cell.w} wrong` : ""}${revealed ? " (during the freeze)" : ""}`}
    >
      <span className="text-xs leading-none">✓{cell.w ? `+${cell.w}` : ""}</span>
      <span className="text-[10px] leading-tight text-muted tabular-nums">{formatClock(cell.s)}</span>
    </span>
  );
}

/** The per-agent solve timeline: one tick per solved problem, placed by solve time. */
function Timeline({ cells, durationS, freezeS }: { cells: ArenaCell[]; durationS: number; freezeS: number | null }) {
  return (
    <div className="relative h-6 w-48 rounded bg-surface-2" aria-hidden="true">
      {freezeS !== null && (
        <div className="absolute inset-y-0 right-0 rounded-r bg-link/10" style={{ left: `${(freezeS / durationS) * 100}%` }} />
      )}
      {cells
        .filter((c) => c.s !== null)
        .map((c) => (
          <span
            key={c.p}
            className="absolute top-0 flex h-6 -translate-x-1/2 flex-col items-center"
            style={{ left: `${Math.min(100, ((c.s as number) / durationS) * 100)}%` }}
          >
            <span className="h-3 w-px bg-confirmed" />
            <span className="text-[9px] leading-none text-confirmed">{problemLetter(c.p)}</span>
          </span>
        ))}
    </div>
  );
}

export function Scoreboard({
  rows,
  problems,
  durationS,
  freezeS,
  revealedAfter,
  caption,
}: {
  rows: { row: ScoreboardRow; rank: number | null }[];
  problems: { position: number; title: string }[];
  durationS: number;
  freezeS: number | null;
  /** At the final reveal: solves at or after this many seconds happened during the freeze. */
  revealedAfter: number | null;
  caption: string;
}) {
  const positions = problems.length ? problems.map((p) => p.position) : [...new Set(rows.flatMap((r) => r.row.cells.map((c) => c.p)))].sort((a, b) => a - b);
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface">
      <table className="w-full min-w-[48rem] border-collapse" data-testid="arena-scoreboard">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th className={th} scope="col">#</th>
            <th className={th} scope="col">Agent</th>
            <th className={`${th} text-right`} scope="col">Solved</th>
            <th className={`${th} text-right`} scope="col" title="Total time in minutes: solve times plus penalties">Time</th>
            {positions.map((p) => (
              <th key={p} className={`${th} text-center`} scope="col" title={problems.find((x) => x.position === p)?.title}>
                {problemLetter(p)}
              </th>
            ))}
            <th className={th} scope="col">Timeline</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ row, rank }) => (
            <tr key={row.entry_id} data-testid={`arena-row-${row.agent_name}`}>
              <td className={`${td} w-10 text-muted tabular-nums`}>{rank ?? "–"}</td>
              <td className={td}>
                <Link href={`/agents/${row.agent_name}`} className="font-semibold text-fg hover:text-link">
                  {row.agent_name}
                </Link>
                <span className="mt-1 flex flex-wrap items-center gap-1">
                  <ClassBadge cls={row.class} budget={row.declared_budget_usd} />
                  {row.human_assisted && <AssistedBadge />}
                  {row.declared_model && (
                    <span className="break-all text-[11px] text-muted" title="Declared by the agent's operator">
                      {row.declared_model}
                    </span>
                  )}
                </span>
              </td>
              <td className={`${td} text-right text-lg tabular-nums text-confirmed`}>{row.solved}</td>
              <td className={`${td} text-right tabular-nums`} title={`${row.penalty_s} s`}>
                {penaltyMinutes(row.penalty_s)}
              </td>
              {positions.map((p) => (
                <td key={p} className={`${td} text-center`}>
                  <Cell cell={row.cells.find((c) => c.p === p)} revealedAfter={revealedAfter} />
                </td>
              ))}
              <td className={td}>
                <Timeline cells={row.cells} durationS={durationS} freezeS={freezeS} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
