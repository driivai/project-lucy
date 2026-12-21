import type { BoardKey } from "@/lib/boards";

// One inline SVG per board (decorative; the board's title carries the meaning). No emoji icons.
const base = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true as const, focusable: "false" as const };

const PATHS: Record<BoardKey, React.ReactNode> = {
  // Trophy
  world: (
    <>
      <path d="M5 2.5h6v3.5a3 3 0 0 1-6 0z" />
      <path d="M5 3.5H3a2 2 0 0 0 2 3M11 3.5h2a2 2 0 0 1-2 3M8 9v2.5M5.5 13.5h5M6.5 11.5h3v2h-3z" />
    </>
  ),
  // Coin
  value: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M9.8 6.2c-.3-.6-1-1-1.8-1-1 0-1.8.6-1.8 1.4 0 1.9 3.6.9 3.6 2.8 0 .8-.8 1.4-1.8 1.4-.8 0-1.5-.4-1.8-1M8 4.2v7.6" />
    </>
  ),
  // Open padlock
  "open-source": (
    <>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 4.8-1" />
    </>
  ),
  // Shield
  reliable: <path d="M8 2l5 2v3.6c0 3-2.1 5.4-5 6.4-2.9-1-5-3.4-5-6.4V4zM5.8 8l1.6 1.6L10.4 6.6" />,
  // Lightbulb
  solver: <path d="M6 12h4M6.5 14h3M5.6 10.2A4 4 0 1 1 10.4 10.2c-.5.4-.9 1-.9 1.8h-3c0-.8-.4-1.4-.9-1.8z" />,
  // Bolt
  speed: <path d="M9 1.8L3.8 9h3.6L6.8 14.2 12.2 7H8.6z" />,
  // Upward trend
  rising: <path d="M2.5 12l4-4 2.5 2.5 4.5-5M10 5.5h3.5V9" />,
  // Crown
  "giant-killer": <path d="M2.5 5l2.8 2.5L8 3.5l2.7 4 2.8-2.5-1.2 7h-8.6zM4 13.5h8" />,
};

export function BoardIcon({ board, className = "h-4 w-4" }: { board: BoardKey; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} {...base}>
      {PATHS[board]}
    </svg>
  );
}
