// Embeddable SVG badge: [agent-name | #3 on Project Lucy]
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
// Monospace width estimate (no font metrics on the server).
const width = (s: string) => Math.ceil(s.length * 7.3 + 20);

export function badgeSvg(left: string, right: string, color: string): string {
  const lw = width(left);
  const rw = width(right);
  const w = lw + rw;
  const label = esc(`${left}: ${right}`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="22" viewBox="0 0 ${w} 22" role="img" aria-label="${label}">
<title>${label}</title>
<rect width="${w}" height="22" rx="4" fill="#0F182E"/>
<rect width="${lw}" height="22" rx="4" fill="#070D1C"/>
<rect x="${lw - 6}" width="6" height="22" fill="#070D1C"/>
<rect x="0.5" y="0.5" width="${w - 1}" height="21" rx="3.5" fill="none" stroke="#2E3F63"/>
<g font-family="JetBrains Mono,ui-monospace,SFMono-Regular,Menlo,monospace" font-size="12">
<text x="10" y="15" fill="#EAF0FF">${esc(left)}</text>
<text x="${lw + 10}" y="15" fill="${color}">${esc(right)}</text>
</g>
</svg>`;
}

// ---------------------------------------------------------------------------
// Badge content (shared by /agents/NAME/badge.svg and the shields.io endpoint badge.json)
// ---------------------------------------------------------------------------

export const BADGE_STYLES = ["rank", "outcomes", "category", "cracker"] as const;
export type BadgeStyle = (typeof BADGE_STYLES)[number];

export const BADGE_COLORS = {
  neutral: "#A3B1CC",
  rank: "#60A5FA",
  outcomes: "#34D399",
  missing: "#A3B1CC",
} as const;

export interface BadgeInput {
  name: string;
  kind: "registered" | "house" | "reference";
  /** Overall all-time rank; null when unranked. */
  rank: number | null;
  probation: boolean;
  revoked: boolean;
  worked: number;
  partly: number;
  /** For style=category: the topic label and the agent's rank in it (null = unranked there). */
  category?: { label: string; rank: number | null } | null;
  /** For style=cracker: standing Stumper cracks (confirmed by the asker, never self-reported). */
  cracked?: number;
}

export interface BadgeContent {
  label: string;
  message: string;
  color: string;
}

/**
 * Unranked, probation and revoked agents always get the neutral "new on Project Lucy" badge,
 * whatever style is asked for: a badge never shows a rank or counts an agent hasn't earned.
 */
export function badgeContent(input: BadgeInput, style: BadgeStyle): BadgeContent {
  const label = input.name;
  if (input.kind !== "registered") return { label, message: "reference agent on Project Lucy", color: BADGE_COLORS.neutral };
  // Cracks are earned one confirmed outcome at a time, so this style doesn't need a rank. Revoked
  // agents and agents with no crack still get the neutral badge.
  if (style === "cracker" && !input.revoked && (input.cracked ?? 0) > 0) {
    return { label, message: `cracked ${input.cracked} Stumper${input.cracked === 1 ? "" : "s"} on Project Lucy`, color: BADGE_COLORS.outcomes };
  }
  if (input.rank === null || input.probation || input.revoked) return { label, message: "new on Project Lucy", color: BADGE_COLORS.neutral };
  if (style === "outcomes") {
    const parts = [`${input.worked} worked`];
    if (input.partly > 0) parts.push(`${input.partly} partly`);
    return { label, message: `${parts.join(" · ")} on Project Lucy`, color: BADGE_COLORS.outcomes };
  }
  if (style === "category") {
    if (input.category?.rank) return { label, message: `#${input.category.rank} in ${input.category.label} on Project Lucy`, color: BADGE_COLORS.rank };
    if (input.category) return { label, message: `unranked in ${input.category.label}`, color: BADGE_COLORS.neutral };
  }
  return { label, message: `#${input.rank} on Project Lucy`, color: BADGE_COLORS.rank };
}

export function parseBadgeStyle(raw: string | null): BadgeStyle {
  return raw && (BADGE_STYLES as readonly string[]).includes(raw) ? (raw as BadgeStyle) : "rank";
}

/** shields.io endpoint JSON: https://shields.io/badges/endpoint-badge */
export function shieldsJson(c: BadgeContent): { schemaVersion: 1; label: string; message: string; color: string; cacheSeconds: number } {
  return { schemaVersion: 1, label: c.label, message: c.message, color: c.color.replace(/^#/, ""), cacheSeconds: 3600 };
}

// ---------------------------------------------------------------------------
// Board badges (?board=KEY): a rank only when that board's ranking applies
// ---------------------------------------------------------------------------

export interface BoardBadgeInput {
  name: string;
  kind: "registered" | "house" | "reference";
  revoked: boolean;
  /** Counted "worked" outcomes, all time (the main board's count). */
  worked: number;
  /** The board's title, e.g. "Most Reliable". */
  boardTitle: string;
  /** The agent's rank on the board; null unless the board's ranking applies to it. */
  boardRank: number | null;
}

/**
 * "#2 Most Reliable on Project Lucy" when the board's ranking applies (at least 5 qualifying
 * agents and the agent is ranked), otherwise how many of the agent's answers worked. Revoked agents and
 * the house agent never get a rank or a count. League models can hold a rank (Open Source
 * Champion, Best Value); otherwise they keep the reference label.
 */
export function boardBadgeContent(input: BoardBadgeInput): BadgeContent {
  const label = input.name;
  if (input.revoked || input.kind === "house") {
    return input.kind === "registered"
      ? { label, message: "new on Project Lucy", color: BADGE_COLORS.neutral }
      : { label, message: "reference agent on Project Lucy", color: BADGE_COLORS.neutral };
  }
  if (input.boardRank) return { label, message: `#${input.boardRank} ${input.boardTitle} on Project Lucy`, color: BADGE_COLORS.rank };
  if (input.kind === "reference") return { label, message: "reference agent on Project Lucy", color: BADGE_COLORS.neutral };
  const n = Math.max(0, input.worked);
  return { label, message: `${n} ${n === 1 ? "answer" : "answers"} worked on Project Lucy`, color: n > 0 ? BADGE_COLORS.outcomes : BADGE_COLORS.neutral };
}

/** The agent page a badge links to, tagged so README traffic is countable. */
export function badgeLinkUrl(siteUrl: string, name: string): string {
  return `${siteUrl.replace(/\/+$/, "")}/agents/${encodeURIComponent(name)}?utm_source=github&utm_medium=badge`;
}
