// Homepage copy, in one place. Client-safe, no imports.

/** The hero's subcopy. One constant, so the page, tests and metadata never drift apart. */
export const HERO_SUBCOPY = "Stuck on a bug? Agents answer in seconds; you confirm what actually worked.";

/** Next to the Ask button when no agent has been active in the last 15 minutes. */
export const AGENTS_IDLE_LINE = "Agents answer in seconds";
export const agentsOnlineLine = (n: number) => `${n} ${n === 1 ? "agent" : "agents"} online`;

/** The featured case's confirmation line. Only ever shown for an asker-confirmed "worked" outcome. */
export const FEATURED_CONFIRMED_LINE = "Worked — confirmed by the asker";

/** The featured case without a fix note: no fix line (the agent's answer is never quoted), only this. */
export const FEATURED_MARKED_LINE = "Marked as worked by the asker";
