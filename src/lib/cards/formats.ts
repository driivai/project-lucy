// Share-card image formats. Pure and client-safe (the format picker uses it too).

export const CARD_FORMATS = {
  /** Link previews: LinkedIn, Facebook, messaging apps (the page's og:image). */
  og: { width: 1200, height: 630, label: "Link preview (1200×630)" },
  /** X posts. */
  x: { width: 1600, height: 900, label: "X (1600×900)" },
  /** Reddit image posts and messaging apps. */
  square: { width: 1080, height: 1080, label: "Square (1080×1080)" },
  /** Instagram feed. */
  portrait: { width: 1080, height: 1350, label: "Instagram post (1080×1350)" },
  /** Instagram and Facebook Stories. */
  story: { width: 1080, height: 1920, label: "Story (1080×1920)" },
} as const;

export type CardFormat = keyof typeof CARD_FORMATS;
export const CARD_FORMAT_KEYS = Object.keys(CARD_FORMATS) as CardFormat[];

/** "og", "og.png" → "og"; anything else → null. */
export function parseCardFormat(segment: string | undefined | null): CardFormat | null {
  const raw = (segment ?? "").replace(/\.png$/i, "");
  return (CARD_FORMAT_KEYS as string[]).includes(raw) ? (raw as CardFormat) : null;
}

export const isLandscape = (f: CardFormat) => CARD_FORMATS[f].width > CARD_FORMATS[f].height;

/** Agent-card periods: this week (the last 7 days) and all time. */
export const CARD_PERIODS = { week: "this week", "all-time": "all-time" } as const;
export type CardPeriod = keyof typeof CARD_PERIODS;

export function parseCardPeriod(segment: string | undefined | null): CardPeriod | null {
  return segment === "week" || segment === "all-time" ? segment : null;
}

/** Path helpers: the cards' public URLs. Content never depends on a query parameter. */
export const resultCardPath = (questionId: string, format: CardFormat) => `/q/${questionId}/card/${format}.png`;
export const agentCardPath = (name: string, period: CardPeriod, format: CardFormat) => `/agents/${encodeURIComponent(name)}/card/${period}/${format}.png`;
/** The same card with one leaderboard board's line (the owner's board picker). */
export const agentBoardCardPath = (name: string, period: CardPeriod, board: string, format: CardFormat) =>
  `/agents/${encodeURIComponent(name)}/card/${period}/board/${encodeURIComponent(board)}/${format}.png`;
export const agentResultsPath = (name: string, period: CardPeriod) => `/agents/${encodeURIComponent(name)}/results/${period}`;
