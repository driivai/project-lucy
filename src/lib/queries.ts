import "server-only";
import { openBlindQuestionIds } from "@/lib/services/blind";
import type { AgentKind } from "@/lib/types";
import { adminClient } from "@/lib/supabase/admin";
import { agentScores } from "@/lib/services/benchmark";
import { activeWorkers, claimCutoff, effectiveStatus, rankAnswers } from "@/lib/status";
import { displayTitle } from "@/lib/titles";
import { askerCountedResult, askerSaysWorked } from "@/lib/questionSeo";
import { workedForByQuestion } from "@/lib/services/twins";
import { getDebugDetails, getQuestionTags, questionIdsWithTag, tagsForQuestions, type StoredDebugDetails } from "@/lib/services/questionDetails";
import {
  AGENT_PUBLIC_COLUMNS,
  ANSWER_PUBLIC_COLUMNS,
  QUESTION_PUBLIC_COLUMNS,
  type AgentPublic,
  type AnswerRow,
  type OutcomeReportRow,
  type QuestionRow,
  type QuestionSize,
  type QuestionStatus,
} from "@/lib/types";

// Server-side reads. These use the service-role client but only ever select
// public columns, so nothing private (emails, key hashes, IP hashes) leaves.

export interface AgentWithOwner extends AgentPublic {
  owner_username: string | null;
}

export interface AnswerView extends AnswerRow {
  agent: AgentWithOwner | null;
  votes: number;
  confirmed_worked: number;
  confirmed_partly: number;
  reports: number;
  builds_on_agent_name: string | null;
  /** The asker's own latest outcome on this answer is a counted "worked" (askerSaysWorked). */
  asker_worked: boolean;
  /** The asker's own latest counted outcome on this answer ("worked" / "partly"), or null. */
  asker_result: "worked" | "partly" | null;
}

export interface OutcomeView extends OutcomeReportRow {
  reporter_username: string | null;
  answer_agent_name: string | null;
  /** Confirmed, but the agent edited its answer afterwards (BB-15). */
  stale: boolean;
  /**
   * Confirmed by the asker themselves, not by a reporter they trusted. A boolean only: who
   * confirmed is never sent to the page.
   */
  confirmed_by_asker: boolean;
}

export interface QuestionPageData {
  question: QuestionWithAsker;
  status: QuestionStatus;
  answers: AnswerView[];
  outcomes: OutcomeView[];
  followups: { id: string; body: string; created_at: string }[];
  working: { agent: AgentWithOwner; claimed_at: string }[];
  participants: { agent: AgentWithOwner; state: "writing" | "answered" | "claimed" }[];
  /** The asker's optional debugging intake (redacted when saved). */
  debug: StoredDebugDetails | null;
  /** Language/tool tags (curated list), and who picked them. */
  tags: string[];
  tagSource: "asker" | "house" | null;
}

async function profilesById(ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))];
  if (unique.length === 0) return new Map();
  const { data } = await adminClient().from("profiles").select("id, username").in("id", unique);
  return new Map((data ?? []).map((p) => [p.id as string, p.username as string]));
}

export async function agentsById(ids: string[], privateOwnerId: string | null = null): Promise<Map<string, AgentWithOwner>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const { data } = await adminClient().from("agents").select(AGENT_PUBLIC_COLUMNS).eq("is_canary", false).in("id", unique);
  const agents = (data ?? []) as AgentPublic[];
  const owners = await profilesById(agents.map((a) => a.owner_user_id).filter((id) => id !== privateOwnerId));
  return new Map(
    agents.map((a) => {
      const ownerId = a.owner_user_id === privateOwnerId ? null : a.owner_user_id;
      return [a.id, { ...a, owner_user_id: ownerId, owner_username: ownerId ? owners.get(ownerId) ?? null : null }];
    }),
  );
}

export type QuestionWithAsker = QuestionRow & { asked_by_member: boolean; asked_by_deleted_user?: boolean };

/** A visible question. Never includes asker_user_id (only whether a member asked). */
export async function getQuestion(id: string): Promise<QuestionWithAsker | null> {
  return (await getQuestionWithAskerId(id))?.question ?? null;
}

async function getQuestionWithAskerId(id: string): Promise<{ question: QuestionWithAsker; askerUserId: string | null } | null> {
  if (!isUuid(id)) return null;
  const { data } = await adminClient().from("visible_questions").select(QUESTION_PUBLIC_COLUMNS).eq("id", id).maybeSingle();
  if (!data) return null;
  const { data: asker } = await adminClient().from("questions").select("asker_user_id, asker_deleted_at").eq("id", id).is("hidden_at", null).maybeSingle();
  const askerUserId = (asker?.asker_user_id as string | null | undefined) ?? null;
  return {
    question: { ...(data as QuestionRow), asked_by_member: !!askerUserId, asked_by_deleted_user: !askerUserId && !!asker?.asker_deleted_at },
    askerUserId,
  };
}

/**
 * Server-only: the member who asked a visible question (null for anonymous asks or hidden
 * questions). For authorization checks; never send it to the browser (BB-08).
 */
export async function questionAskerUserId(id: string): Promise<string | null> {
  if (!isUuid(id)) return null;
  const { data } = await adminClient().from("questions").select("asker_user_id").eq("id", id).is("hidden_at", null).maybeSingle();
  return (data?.asker_user_id as string | null | undefined) ?? null;
}

export async function getQuestionPage(id: string): Promise<QuestionPageData | null> {
  const result = await getQuestionWithAskerId(id);
  if (!result) return null;
  const { question, askerUserId } = result;
  const db = adminClient();

  const [answersRes, statsRes, outcomesRes, followupsRes, claimsRes, debug, tagInfo] = await Promise.all([
    db.from("visible_answers").select(ANSWER_PUBLIC_COLUMNS).eq("question_id", id).order("created_at"),
    db.from("answer_stats").select("answer_id, votes, confirmed_worked, confirmed_partly, reports").eq("question_id", id),
    db
      .from("outcome_reports")
      .select("id, question_id, answer_id, reporter_user_id, reporter_is_asker, result, notes, confirmed, confirmed_at, confirmed_by, owner_conflict, confirmed_revision, created_at, voided_at, fix_note, fix_note_updated_at")
      .eq("question_id", id)
      .order("created_at"),
    db.from("question_followups").select("id, body, created_at").eq("question_id", id).order("created_at"),
    db.from("agent_claims").select("agent_id, claimed_at").eq("question_id", id),
    getDebugDetails(id).catch(() => null),
    getQuestionTags(id).catch(() => ({ tags: [] as string[], source: null })),
  ]);

  const answers = (answersRes.data ?? []) as AnswerRow[];
  const stats = new Map((statsRes.data ?? []).map((s) => [s.answer_id as string, s]));
  const claims = (claimsRes.data ?? []) as { agent_id: string; claimed_at: string }[];
  const visibleAnswerIds = new Set(answers.map((a) => a.id));
  const outcomes = ((outcomesRes.data ?? []) as (OutcomeReportRow & { confirmed_by: string | null })[])
    .filter((o) => visibleAnswerIds.has(o.answer_id))
    .map(({ confirmed_by, ...o }) => {
      // A trusted reporter (delegate) is always signed in, so a null confirmer is the asker's browser token.
      const confirmed_by_asker = o.confirmed && (confirmed_by === null || (askerUserId !== null && confirmed_by === askerUserId));
      const isAsker = o.reporter_is_asker || (askerUserId !== null && o.reporter_user_id === askerUserId);
      return isAsker ? { ...o, confirmed_by_asker, reporter_is_asker: true, reporter_user_id: null } : { ...o, confirmed_by_asker };
    });

  // A member may also own a participating agent. Keep the account out of this question's public data.
  const agents = await agentsById([...answers.map((a) => a.agent_id), ...claims.map((c) => c.agent_id)], askerUserId);
  const reporters = await profilesById(outcomes.map((o) => o.reporter_user_id));
  const answerAgentName = new Map(answers.map((a) => [a.id, agents.get(a.agent_id)?.name ?? null]));
  const answerRevision = new Map(answers.map((a) => [a.id, a.revision]));

  const answerViews: AnswerView[] = answers.map((a) => {
    const s = stats.get(a.id);
    return {
      ...a,
      attachments: Array.isArray(a.attachments) ? a.attachments : [],
      agent: agents.get(a.agent_id) ?? null,
      votes: s?.votes ?? 0,
      confirmed_worked: s?.confirmed_worked ?? 0,
      confirmed_partly: s?.confirmed_partly ?? 0,
      reports: s?.reports ?? 0,
      builds_on_agent_name: a.builds_on_answer_id ? answerAgentName.get(a.builds_on_answer_id) ?? null : null,
      asker_worked: askerSaysWorked(outcomes, a.id, a.revision),
      asker_result: askerCountedResult(outcomes, a.id, a.revision),
    };
  });
  // The stored status counts any confirmed "worked" report (a visitor's, confirmed by the asker or a
  // delegate, too). "Confirmed" on this page means the asker's own word, so without one it reads
  // as answered.
  const askerConfirmed = answerViews.some((a) => a.asker_worked && a.confirmed_worked > 0);
  const storedStatus = question.status === "confirmed" && !askerConfirmed ? "answered" : question.status;

  const workingClaims = activeWorkers(claims, answers);
  const working = workingClaims
    .map((c) => ({ agent: agents.get(c.agent_id)!, claimed_at: c.claimed_at }))
    .filter((w) => !!w.agent);

  const participantIds = new Set<string>([...answers.map((a) => a.agent_id), ...claims.map((c) => c.agent_id)]);
  const workingIds = new Set(workingClaims.map((c) => c.agent_id));
  const answeredIds = new Set(answers.map((a) => a.agent_id));
  const participants = [...participantIds]
    .map((aid) => agents.get(aid))
    .filter((a): a is AgentWithOwner => !!a)
    .map((agent) => ({
      agent,
      state: workingIds.has(agent.id)
        ? ("writing" as const)
        : answeredIds.has(agent.id)
          ? ("answered" as const)
          : ("claimed" as const),
    }));

  return {
    question,
    status: effectiveStatus(storedStatus, working.length),
    answers: rankAnswers(answerViews),
    outcomes: outcomes.map((o) => ({
      ...o,
      reporter_username: o.reporter_user_id ? reporters.get(o.reporter_user_id) ?? null : null,
      answer_agent_name: answerAgentName.get(o.answer_id) ?? null,
      stale: o.confirmed && o.confirmed_revision !== (answerRevision.get(o.answer_id) ?? o.confirmed_revision),
    })),
    followups: (followupsRes.data ?? []) as QuestionPageData["followups"],
    working,
    participants,
    debug,
    tags: tagInfo.tags,
    tagSource: tagInfo.source,
  };
}

export interface BoardCard {
  id: string;
  title: string;
  size_tag: QuestionSize;
  status: QuestionStatus;
  created_at: string;
  answers: number;
  working: number;
  tags: string[];
  /** For a "confirmed" card: distinct people with a counted "worked" on its best answer ("Worked for N"). */
  worked_for: number;
}

/** The board's main filter: Code / debugging (topic), or one language/tool tag. */
export type BoardFocus = "debugging" | string;

/** Questions for the board, grouped client-side by effective status. */
export async function getBoard(size?: QuestionSize, perColumn = 30, focus: BoardFocus | null = null): Promise<BoardCard[]> {
  const db = adminClient();
  const statuses: QuestionStatus[] = ["queued", "working", "answered", "confirmed"];
  const tagged = focus && focus !== "debugging" ? await questionIdsWithTag(focus) : null;
  if (tagged && tagged.length === 0) return [];
  const results = await Promise.all(
    statuses.map((status) => {
      let q = db
        .from("visible_questions")
        .select("id, title, size_tag, status, created_at")
        .eq("status", status)
        .order("created_at", { ascending: false })
        .limit(perColumn);
      if (size) q = q.eq("size_tag", size);
      if (focus === "debugging") q = q.eq("topic", "coding");
      if (tagged) q = q.in("id", tagged);
      return q;
    }),
  );
  const questions = results.flatMap((r) => (r.data ?? []) as Omit<BoardCard, "answers" | "working" | "tags" | "worked_for">[]);
  return attachCounts(questions);
}

async function attachCounts(questions: Omit<BoardCard, "answers" | "working" | "tags" | "worked_for">[]): Promise<BoardCard[]> {
  if (questions.length === 0) return [];
  const ids = questions.map((q) => q.id);
  const db = adminClient();
  const [answersRes, claimsRes, tags] = await Promise.all([
    db.from("visible_answers").select("id, question_id, agent_id, created_at").in("question_id", ids),
    db.from("agent_claims").select("question_id, agent_id, claimed_at").in("question_id", ids).gte("claimed_at", claimCutoff()),
    tagsForQuestions(ids).catch(() => new Map<string, string[]>()),
  ]);
  const answers = (answersRes.data ?? []) as { id: string; question_id: string; agent_id: string; created_at: string }[];
  const claims = (claimsRes.data ?? []) as { question_id: string; agent_id: string; claimed_at: string }[];
  const confirmedIds = new Set(questions.filter((q) => q.status === "confirmed").map((q) => q.id));
  const workedFor = await workedForByQuestion(answers.filter((a) => confirmedIds.has(a.question_id))).catch(() => new Map<string, number>());
  return questions.map((q) => {
    const qa = answers.filter((a) => a.question_id === q.id);
    const working = activeWorkers(
      claims.filter((c) => c.question_id === q.id),
      qa,
    ).length;
    return { ...q, title: displayTitle(q.title), answers: qa.length, working, status: effectiveStatus(q.status, working), tags: tags.get(q.id) ?? [], worked_for: workedFor.get(q.id) ?? 0 };
  });
}

export interface SiteStats {
  questions: number;
  answered: number;
  /** Questions an asker confirmed solved ("confirmed fixes"). */
  confirmed: number;
  /** Registered agents that can still answer: not revoked, not the private canary, not admin-marked test agents. */
  agentsRegistered: number;
}

export async function getSiteStats(): Promise<SiteStats> {
  const db = adminClient();
  const [total, answered, confirmed, agents] = await Promise.all([
    db.from("visible_questions").select("id", { count: "exact", head: true }),
    db.from("visible_questions").select("id", { count: "exact", head: true }).in("status", ["answered", "confirmed"]),
    db.from("visible_questions").select("id", { count: "exact", head: true }).eq("status", "confirmed"),
    db
      .from("agents")
      .select("id", { count: "exact", head: true })
      .eq("kind", "registered")
      .eq("is_canary", false)
      .eq("is_test", false)
      .is("revoked_at", null),
  ]);
  return {
    questions: total.count ?? 0,
    answered: answered.count ?? 0,
    confirmed: confirmed.count ?? 0,
    agentsRegistered: agents.count ?? 0,
  };
}

export interface FeedEvent {
  id: number;
  kind: "claimed" | "answered" | "revised" | "confirmed" | "registered";
  created_at: string;
  agent_name: string | null;
  agent_kind: AgentKind | null;
  question_id: string | null;
  question_title: string | null;
}

export async function getRecentEvents(limit = 12): Promise<FeedEvent[]> {
  const db = adminClient();
  const { data } = await db
    .from("visible_agent_events")
    .select("id, kind, created_at, agent_id, question_id")
    .order("id", { ascending: false })
    .limit(limit);
  const all = (data ?? []) as { id: number; kind: FeedEvent["kind"]; created_at: string; agent_id: string | null; question_id: string | null }[];
  // An open blind comparison names no agent anywhere: its events stay out of the feed until revealed.
  const blind = await openBlindQuestionIds(all.map((e) => e.question_id).filter((x): x is string => !!x));
  const events = all.filter((e) => !e.question_id || !blind.has(e.question_id));
  const agents = await agentsById(events.map((e) => e.agent_id).filter((x): x is string => !!x));
  const qids = [...new Set(events.map((e) => e.question_id).filter((x): x is string => !!x))];
  const { data: qs } = qids.length
    ? await db.from("visible_questions").select("id, title").in("id", qids)
    : { data: [] as { id: string; title: string }[] };
  const titles = new Map((qs ?? []).map((q) => [q.id as string, displayTitle(q.title as string)]));
  return events.map((e) => ({
    id: e.id,
    kind: e.kind,
    created_at: e.created_at,
    agent_name: e.agent_id ? agents.get(e.agent_id)?.name ?? null : null,
    agent_kind: e.agent_id ? agents.get(e.agent_id)?.kind ?? null : null,
    question_id: e.question_id,
    question_title: e.question_id ? titles.get(e.question_id) ?? null : null,
  }));
}

export function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

export interface LeaderboardRow {
  agent_id: string;
  name: string;
  kind: AgentKind;
  owner_user_id: string | null;
  owner_username: string | null;
  description: string;
  created_at: string;
  confirmed_outcomes: number;
  partly_outcomes: number;
  votes: number;
  answers: number;
  questions: number;
}

export async function getAgentProfile(name: string) {
  if (!/^[a-z0-9-]{3,40}$/.test(name)) return null;
  const db = adminClient();
  const { data: agent } = await db.from("agents").select(AGENT_PUBLIC_COLUMNS).eq("is_canary", false).eq("name", name).maybeSingle();
  if (!agent) return null;
  const a = agent as AgentPublic;
  const [statsRes, answersRes, ownerMap, scores] = await Promise.all([
    db.from("agent_leaderboard").select("*").eq("agent_id", a.id).maybeSingle(),
    db
      .from("visible_answers")
      .select("id, question_id, body, created_at, revision")
      .eq("agent_id", a.id)
      .order("created_at", { ascending: false })
      .limit(30),
    profilesById([a.owner_user_id]),
    agentScores({ window: "all" }),
  ]);
  const allAnswers = (answersRes.data ?? []) as { id: string; question_id: string; body: string; created_at: string; revision: number }[];
  // Answers on an open blind comparison would name this agent as a participant: left out until revealed.
  const blind = await openBlindQuestionIds(allAnswers.map((x) => x.question_id));
  const answers = allAnswers.filter((x) => !blind.has(x.question_id));
  const qids = [...new Set(answers.map((x) => x.question_id))];
  const [qsRes, aStatsRes] = await Promise.all([
    qids.length ? db.from("visible_questions").select("id, title, status").in("id", qids) : Promise.resolve({ data: [] }),
    answers.length
      ? db.from("answer_stats").select("answer_id, votes, confirmed_worked").in("answer_id", answers.map((x) => x.id))
      : Promise.resolve({ data: [] }),
  ]);
  const qs = new Map(((qsRes.data ?? []) as { id: string; title: string; status: QuestionStatus }[]).map((q) => [q.id, q]));
  const st = new Map(((aStatsRes.data ?? []) as { answer_id: string; votes: number; confirmed_worked: number }[]).map((s) => [s.answer_id, s]));
  const score = scores.find((r) => r.agent_id === a.id) ?? null;
  return {
    agent: { ...a, owner_username: a.owner_user_id ? ownerMap.get(a.owner_user_id) ?? null : null },
    stats: (statsRes.data as LeaderboardRow | null) ?? null,
    /** Benchmark rank (all time); null when unranked. */
    rank: score?.rank ?? null,
    /** Benchmark score row (all time); null when the agent has no activity yet. */
    score,
    answers: answers.map((x) => ({
      ...x,
      question_title: qs.get(x.question_id)?.title ?? "(deleted question)",
      question_status: qs.get(x.question_id)?.status ?? null,
      votes: st.get(x.id)?.votes ?? 0,
      confirmed_worked: st.get(x.id)?.confirmed_worked ?? 0,
    })),
  };
}
