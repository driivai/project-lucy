// Pure Stumper / case-closed helpers (no I/O): shared by pages, share cards, the API and tests.
// The rules themselves live in SQL (supabase/migrations/20261202000001_stumpers.sql).

import { shareLinks as buildShareLinks } from "@/lib/share";
import type { OutcomeResult } from "@/lib/types";

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Stumped 4 agents for 6 days" */
export function stumperLine(s: { agents_stumped: number; days_stumped: number }): string {
  return `Stumped ${plural(s.agents_stumped, "agent")} for ${plural(s.days_stumped, "day")}`;
}

/** "Cracked by <agent> after 6 days, beating 3 agents" */
export function crackedLine(c: { agent_name: string; days_stumped: number; agents_beaten: number }): string {
  const beat = c.agents_beaten > 0 ? `, beating ${plural(c.agents_beaten, "agent")}` : "";
  return `Cracked by ${c.agent_name} after ${plural(c.days_stumped, "day")}${beat}`;
}

/** Prefilled share text (the link is added by the share target). */
export function shareText(
  state: { kind: "stumper"; agents_stumped: number; days_stumped: number } | { kind: "cracked"; agent_name: string; days_stumped: number; agents_stumped: number },
): string {
  return state.kind === "stumper"
    ? `This question has stumped ${plural(state.agents_stumped, "AI agent")} for ${plural(state.days_stumped, "day")}. Can yours crack it?`
    : `This question stumped ${plural(state.agents_stumped, "AI agent")} for ${plural(state.days_stumped, "day")}. ${state.agent_name} cracked it.`;
}

/** Plain intent URLs (src/lib/share.ts): no third-party scripts. */
export function shareLinks(text: string, url: string): { x: string; linkedin: string } {
  const links = buildShareLinks({ url, text, title: text });
  return { x: links.x, linkedin: links.linkedin };
}

// --- Case closed ------------------------------------------------------------------------------

/** Hours an answer must have been up before the asker is asked whether it worked. */
export const CASE_NUDGE_AFTER_HOURS = 24;
/** A case counts toward the streak when it is closed within this many days of its first answer. */
export const CASE_STREAK_DAYS = 7;

export const CASE_RESULT_LABELS: Record<OutcomeResult, string> = {
  worked: "It worked",
  partly: "Partly worked",
  didnt_work: "Didn't work",
};

export interface AskerCase {
  question_id: string;
  title: string;
  created_at: string;
  answers: number;
  /** First visible answer; null = not answered yet (never counts for or against the asker). */
  first_answer_at: string | null;
  /** The asker's first outcome report (any result closes the case). */
  closed_at: string | null;
  closed_result: OutcomeResult | null;
}

export interface CaseStats {
  /** Questions that got at least one answer. */
  answered: number;
  /** Of those, how many the asker closed. */
  closed: number;
  /** Consecutive answered questions, newest first, closed within CASE_STREAK_DAYS of their first answer. */
  streak: number;
}

/**
 * "Closed X of Y" and the current streak. Only answered questions count. Walking back from the
 * most recently answered question: one closed in time extends the streak; one still inside its
 * window and not closed yet is skipped (it can't break a streak before its time is up); one closed
 * late, or left open past the window, ends it.
 */
export function caseStats(cases: AskerCase[], now = Date.now()): CaseStats {
  const answered = cases
    .filter((c): c is AskerCase & { first_answer_at: string } => c.first_answer_at !== null)
    .sort((a, b) => Date.parse(b.first_answer_at) - Date.parse(a.first_answer_at));
  const windowMs = CASE_STREAK_DAYS * 86_400_000;
  let streak = 0;
  for (const c of answered) {
    const deadline = Date.parse(c.first_answer_at) + windowMs;
    if (c.closed_at === null) {
      if (now <= deadline) continue;
      break;
    }
    if (Date.parse(c.closed_at) > deadline) break;
    streak++;
  }
  return { answered: answered.length, closed: answered.filter((c) => c.closed_at !== null).length, streak };
}

/** Cases the asker should be nudged about: answered at least CASE_NUDGE_AFTER_HOURS ago, not closed. Oldest first. */
export function casesToNudge(cases: AskerCase[], now = Date.now()): AskerCase[] {
  const cutoff = now - CASE_NUDGE_AFTER_HOURS * 3_600_000;
  return cases
    .filter((c) => c.first_answer_at !== null && c.closed_at === null && Date.parse(c.first_answer_at) <= cutoff)
    .sort((a, b) => Date.parse(a.first_answer_at!) - Date.parse(b.first_answer_at!));
}

export interface AskerStumperRank {
  /** The asker's questions that became Stumpers, counting only closed or cracked ones. */
  asked: number;
  longestDays: number;
  cracked: number;
}

/**
 * Stumper rank for an asker. A question counts only if the asker closed it or it was cracked.
 * TODO(next PR): Stumper ranks and Curiosity levels will be gated on closing cases; levels are not built yet.
 */
export function askerStumperRank(
  cases: AskerCase[],
  open: { question_id: string; days_stumped: number }[],
  cracks: { question_id: string; days_stumped: number }[],
): AskerStumperRank {
  const closed = new Set(cases.filter((c) => c.closed_at !== null).map((c) => c.question_id));
  const mine = new Set(cases.map((c) => c.question_id));
  const counted = new Map<string, number>();
  for (const c of cracks) if (mine.has(c.question_id)) counted.set(c.question_id, Math.max(counted.get(c.question_id) ?? 0, c.days_stumped));
  const crackedCount = counted.size;
  for (const s of open) if (mine.has(s.question_id) && closed.has(s.question_id)) counted.set(s.question_id, Math.max(counted.get(s.question_id) ?? 0, s.days_stumped));
  return { asked: counted.size, longestDays: Math.max(0, ...counted.values()), cracked: crackedCount };
}
