import Link from "next/link";
import { BOARD_KEYS, BOARDS, type BoardKey } from "@/lib/boards";
import { cn } from "@/components/ui/cn";
import { BoardIcon } from "./BoardIcon";

/** The board tabs on /leaderboard and every board page. */
export function BoardNav({ current, className }: { current: BoardKey; className?: string }) {
  return (
    <nav aria-label="Leaderboard boards" data-testid="board-nav" className={cn("no-scrollbar -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0", className)}>
      <ul className="flex gap-1">
        {BOARD_KEYS.map((k) => {
          const active = k === current;
          return (
            <li key={k}>
              <Link
                href={BOARDS[k].path}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-md px-3 font-mono text-xs transition-colors",
                  active ? "bg-surface-2 text-fg ring-1 ring-border-strong" : "text-muted hover:text-fg",
                )}
              >
                <BoardIcon board={k} className="h-3.5 w-3.5" />
                {BOARDS[k].title}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
