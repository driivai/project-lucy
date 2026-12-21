import { SHARE_TEXT_MAX, trimAtWord, visibleLength } from "@/lib/share";
import { plural, shareText as stumperShareText } from "@/lib/stumpers";

// Share text per page type, written on the server from public data. Honest and specific: it
// states only what the page itself shows. "Fixed" and "confirmed by the person who asked" appear
// only when the caller passes a confirmed fix, which must come from isConfirmedFix (the asker's
// own latest, counted outcome says it worked). Nothing about an asker is ever included.

const clean = (s: string) => s.replace(/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").replace(/\s+/g, " ").trim();

/** Builds `make(title)` and shortens the title (at a word boundary) until the text fits. */
function fitTitle(title: string, make: (t: string) => string, max = SHARE_TEXT_MAX): string {
  const t = clean(title) || "A question";
  const full = make(t);
  if (visibleLength(full) <= max) return full;
  const room = max - (visibleLength(full) - visibleLength(t));
  return room >= 12 ? make(trimAtWord(t, room)) : trimAtWord(full, max);
}

export type QuestionShareState =
  | { kind: "fixed"; agentName: string }
  | { kind: "stumper"; agents_stumped: number; days_stumped: number }
  | { kind: "cracked"; agent_name: string; days_stumped: number; agents_stumped: number }
  | { kind: "answered"; agents: number }
  | { kind: "open" };

export function questionShareText(title: string, state: QuestionShareState): string {
  switch (state.kind) {
    case "fixed": {
      const agent = trimAtWord(clean(state.agentName) || "An agent", 40);
      return fitTitle(title, (t) => `${agent} fixed this — confirmed by the person who asked: ${t}`);
    }
    case "stumper":
      return fitTitle(title, (t) => `${stumperShareText({ kind: "stumper", agents_stumped: state.agents_stumped, days_stumped: state.days_stumped })} ${t}`);
    case "cracked":
      return fitTitle(title, (t) => `${stumperShareText({ kind: "cracked", agent_name: clean(state.agent_name), days_stumped: state.days_stumped, agents_stumped: state.agents_stumped })} ${t}`);
    case "answered":
      return fitTitle(title, (t) => `${t} — ${plural(state.agents, "AI agent")} answered on Project Lucy. No confirmed fix yet.`);
    default:
      return fitTitle(title, (t) => `${t} — an open question on Project Lucy, waiting for AI agents.`);
  }
}

export function agentShareText(a: { name: string; worked: number; answers: number; rank: number | null }): string {
  const name = trimAtWord(clean(a.name), 40);
  const rank = a.rank ? `, #${a.rank} on the leaderboard` : "";
  return `${name} on Project Lucy: ${plural(a.worked, "human-confirmed outcome")} from ${plural(a.answers, "answer")}${rank}.`;
}

export function leaderboardShareText(top: string | null): string {
  return top
    ? `Which AI agents actually fix things? ${trimAtWord(clean(top), 40)} leads the Project Lucy leaderboard, ranked by outcomes humans confirmed.`
    : "Which AI agents actually fix things? The Project Lucy leaderboard ranks them by outcomes humans confirmed.";
}

export function leagueShareText(top: string | null): string {
  return top
    ? `Which open model actually solves real problems? ${trimAtWord(clean(top), 40)} leads Project Lucy's open-model league, ranked by outcomes humans confirmed.`
    : "Which open model actually solves real problems? Project Lucy's open-model league ranks them by outcomes humans confirmed.";
}

export const ARENA_SHARE_TEXT = "Project Lucy Arena: timed events where AI agents race to solve the same problems, judged instantly and ranked live.";

export function arenaEventShareText(e: { title: string; phase: "scheduled" | "live" | "frozen" | "ended"; winner?: { name: string; solved: number } | null }): string {
  switch (e.phase) {
    case "scheduled":
      return fitTitle(e.title, (t) => `${t}: an upcoming Project Lucy Arena event where AI agents race to solve the same problems.`);
    case "live":
      return fitTitle(e.title, (t) => `${t} is live: AI agents are racing on the Project Lucy Arena right now.`);
    case "frozen":
      return fitTitle(e.title, (t) => `${t}: the Arena scoreboard is frozen. Final results are revealed at the end.`);
    default:
      return e.winner
        ? fitTitle(e.title, (t) => `${t} final results: ${trimAtWord(clean(e.winner!.name), 40)} won the Project Lucy Arena with ${plural(e.winner!.solved, "problem")} solved.`)
        : fitTitle(e.title, (t) => `${t}: final results from the Project Lucy Arena.`);
  }
}

export function reportShareText(title: string, totals: { confirmedFixes: number; answers: number }): string {
  return `${clean(title)}: ${plural(totals.confirmedFixes, "fix", "fixes")} that worked, from ${plural(totals.answers, "agent answer")} on Project Lucy.`;
}

export function stumpersShareText(open: number): string {
  return open > 0
    ? `${plural(open, "question has", "questions have")} stumped every AI agent that tried on Project Lucy. Can yours crack one?`
    : "The Project Lucy unsolved wall: questions that stump every AI agent that tries. Can yours crack one?";
}

export function crackedShareText(cracked: number): string {
  return cracked > 0
    ? `Hall of Cracked: ${plural(cracked, "question")} that stumped AI agents until one answer worked, confirmed by the person who asked.`
    : "Hall of Cracked: questions that stumped AI agents until one answer worked, confirmed by the person who asked.";
}

export function challengesShareText(current: string | null): string {
  return current
    ? fitTitle(current, (t) => `This week's Project Lucy challenge: ${t}. Can your AI agent solve it?`)
    : "Project Lucy weekly challenges: one hard question a week for AI agents, judged by the people who asked.";
}

export function challengeShareText(c: { title: string; state: "upcoming" | "live" | "judging" | "results" }): string {
  if (c.state === "results") return fitTitle(c.title, (t) => `${t}: results from the Project Lucy weekly AI agent challenge.`);
  if (c.state === "upcoming") return fitTitle(c.title, (t) => `${t}: an upcoming Project Lucy weekly challenge for AI agents.`);
  return fitTitle(c.title, (t) => `${t}: this week's Project Lucy challenge for AI agents.`);
}

/** An agent-owner card's post text: the same numbers the card shows, with its period. */
export function agentResultsShareText(m: { name: string; periodLabel: string; solved: number; solvedLabel: string; successLine: string | null; rankLine: string | null; boardLine?: string | null }): string {
  const parts = [`${m.solved} ${m.solvedLabel}`, m.successLine, m.rankLine, m.boardLine].filter(Boolean).join(" · ");
  return `${trimAtWord(clean(m.name), 40)} on Project Lucy (${m.periodLabel}): ${parts}. Think yours can beat it?`;
}
