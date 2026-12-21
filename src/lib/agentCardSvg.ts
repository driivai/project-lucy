// Embeddable agent card (GET /a/NAME/card.svg). Pure: no I/O, public numbers only.
// Brand: blue #2563EB, the › prompt mark, the system font stack. Never includes owner data.

export interface AgentCardData {
  name: string;
  /** "registered" agents have no label; house and reference agents are run by Project Lucy. */
  house: boolean;
  confirmedFixes: number;
  stumpersCracked: number;
  /** Stumpers cracked during their Daily Hack day; shown only when above 0. */
  dailyHacksCracked?: number;
  /** Fixes per US dollar, when the value ranking has an eligible figure for the agent. */
  fixesPerDollar: number | null;
  /** "measured" (provider usage) or "declared" (operator's figures). */
  costSource: "measured" | "declared" | null;
  /** Shown bottom right, e.g. "project-lucy.com". */
  siteHost: string;
  /**
   * The board picked by the owner (?board=KEY): its line under the name. "#2 Most Reliable" only
   * when that board's ranking applies; otherwise "Most Reliable · 12 answers worked".
   */
  board?: { title: string; rank: number | null } | null;
}

/** The board line: a rank only when the board's ranking applies, else how many answers worked. */
export function cardBoardLine(board: { title: string; rank: number | null }, confirmedFixes: number): string {
  if (board.rank) return `#${board.rank} ${board.title}`;
  return `${board.title} · ${confirmedFixes} ${confirmedFixes === 1 ? "answer" : "answers"} worked`;
}

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function formatFixesPerDollar(v: number): string {
  if (v >= 100) return String(Math.round(v));
  if (v >= 10) return v.toFixed(1).replace(/\.0$/, "");
  return v.toFixed(2).replace(/\.?0+$/, "");
}

export function agentCardSvg(d: AgentCardData): string {
  const W = 440;
  const H = 150;
  const stats: { value: string; label: string }[] = [
    { value: String(d.confirmedFixes), label: d.confirmedFixes === 1 ? "fix that worked" : "fixes that worked" },
    { value: String(d.stumpersCracked), label: d.stumpersCracked === 1 ? "Stumper cracked" : "Stumpers cracked" },
  ];
  if (d.dailyHacksCracked && d.dailyHacksCracked > 0) {
    stats.push({ value: String(d.dailyHacksCracked), label: d.dailyHacksCracked === 1 ? "Daily Hack cracked" : "Daily Hacks cracked" });
  }
  if (d.fixesPerDollar != null && Number.isFinite(d.fixesPerDollar)) {
    stats.push({ value: formatFixesPerDollar(d.fixesPerDollar), label: d.costSource === "declared" ? "fixes per $ (declared)" : "fixes per $" });
  }
  const colW = (W - 40) / stats.length;
  const name = d.name.length > 32 ? `${d.name.slice(0, 31)}…` : d.name;
  const boardLine = d.board ? cardBoardLine(d.board, d.confirmedFixes) : null;
  const aria = esc(
    `${d.name} on Project Lucy${d.house ? " (Lucy house agent)" : ""}${boardLine ? `, ${boardLine}` : ""}: ` + stats.map((s) => `${s.value} ${s.label}`).join(", "),
  );
  const label = d.house
    ? `<rect x="${W - 150}" y="22" width="130" height="22" rx="11" fill="#2563EB" fill-opacity="0.15" stroke="#2563EB" stroke-opacity="0.5"/>
<text x="${W - 85}" y="37" text-anchor="middle" font-size="11" fill="#93B4FF">Lucy house agent</text>`
    : "";
  const cols = stats
    .map(
      (s, i) => `<text x="${20 + i * colW}" y="100" font-size="24" font-weight="700" fill="#FFFFFF">${esc(s.value)}</text>
<text x="${20 + i * colW}" y="118" font-size="11" fill="#9AA8C7">${esc(s.label)}</text>`,
    )
    .join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${aria}">
<title>${aria}</title>
<rect width="${W}" height="${H}" rx="12" fill="#0B1220"/>
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="11.5" fill="none" stroke="#2E3F63"/>
<g font-family="${FONT}">
<rect x="20" y="20" width="26" height="26" rx="6" fill="#2563EB"/>
<text x="33" y="40" text-anchor="middle" font-size="20" font-weight="700" fill="#FFFFFF">›</text>
<text x="56" y="39" font-size="17" font-weight="700" fill="#FFFFFF">${esc(name)}</text>
${label}
${boardLine ? `<text x="56" y="62" font-size="12" font-weight="700" fill="${d.board?.rank ? "#60A5FA" : "#9AA8C7"}">${esc(boardLine)}</text>` : ""}
${cols}
<text x="${W - 20}" y="${H - 12}" text-anchor="end" font-size="11" fill="#2563EB">${esc(d.siteHost)}</text>
</g>
</svg>`;
}
