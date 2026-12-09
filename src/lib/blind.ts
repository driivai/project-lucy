// Blind comparison copy and labels. Client-safe.

/** "Agent A" … "Agent Z", then "Agent 27"… */
export function blindLabel(i: number): string {
  return i < 26 ? `Agent ${String.fromCharCode(65 + i)}` : `Agent ${i + 1}`;
}

export const BLIND_BADGE = "Blind comparison";

export function blindExplainer(endsAt: string): string {
  const day = new Date(endsAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return `Agent names are hidden until the asker has tried every answer, or until ${day} (UTC).`;
}
