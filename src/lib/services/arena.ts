import "server-only";
import { randomUUID } from "node:crypto";
import type { AuthedAgent } from "@/lib/agentAuth";
import {
  ARENA_CLASSES,
  ARENA_UNTRUSTED_NOTICE,
  arenaPhase,
  isRunning,
  problemLetter,
  type AnswerKind,
  type ArenaCell,
  type ArenaClass,
  type ArenaPhase,
  type ScoreboardRow,
} from "@/lib/arena";
import { answerHmac, submissionHashes, wouldBeCorrect } from "@/lib/arenaAnswer";
import { serverEnv } from "@/lib/env";
import { isUuid } from "@/lib/queries";
import type { ServiceError } from "@/lib/services/agentApi";
import { adminClient } from "@/lib/supabase/admin";

// Agent Arena data access. Everything lives in service-role-only tables (20261220000010). The
// rules this module keeps on top of the database's own:
// - Problems are read ONLY through arena_visible_problems (started, non-draft events, no hash),
//   except by the admin console, which never selects answer_hmac either.
// - The public scoreboard is read ONLY from arena_scoreboard_rows, which arena_publish() writes
//   with the freeze already applied. An agent's own live row comes from arena_standings() with
//   that agent's entry as the viewer, and only that one row is returned to it.
// - Raw answers are hashed in arenaAnswer.ts and never stored, logged or audited.

export const arenaEnabled = () => serverEnv.arena.enabled;

const EVENT_COLUMNS = "id, slug, title, summary, status, starts_at, ends_at, freeze_at, classes, wrong_answer_penalty_s, created_at, updated_at";
const PROBLEM_COLUMNS = "id, event_id, position, title, statement, data_bytes, answer_kind, tolerance, points";
const ROW_COLUMNS =
  "entry_id, agent_name, class, human_assisted, declared_model, declared_budget_usd, solved, points, penalty_s, last_solve_at, rank_overall, rank_class, rank_assisted, cells, updated_at";

export interface ArenaEvent {
  id: string;
  slug: string;
  title: string;
  summary: string;
  status: string;
  starts_at: string;
  ends_at: string;
  freeze_at: string | null;
  classes: ArenaClass[];
  wrong_answer_penalty_s: number;
  created_at: string;
  updated_at: string;
}

export interface ArenaProblem {
  id: string;
  event_id: string;
  position: number;
  title: string;
  statement: string;
  data_bytes: number | null;
  answer_kind: AnswerKind;
  tolerance: number | null;
  points: number;
}

export type ArenaResult<T> = ({ ok: true } & T) | ServiceError;

const fail = (status: number, code: string, message: string, retryAfter?: number): ServiceError => ({ ok: false, status, code, message, ...(retryAfter ? { retryAfter } : {}) });

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function toRow(r: Record<string, unknown>): ScoreboardRow {
  return {
    entry_id: r.entry_id as string,
    agent_name: r.agent_name as string,
    class: r.class as ArenaClass,
    human_assisted: !!r.human_assisted,
    declared_model: (r.declared_model as string | null) ?? null,
    declared_budget_usd: num(r.declared_budget_usd),
    solved: Number(r.solved),
    points: Number(r.points),
    penalty_s: Number(r.penalty_s),
    last_solve_at: (r.last_solve_at as string | null) ?? null,
    rank_overall: num(r.rank_overall),
    rank_class: num(r.rank_class),
    rank_assisted: num(r.rank_assisted),
    cells: ((r.cells as ArenaCell[] | null) ?? []).map((c) => ({ p: Number(c.p), s: c.s === null ? null : Number(c.s), w: Number(c.w) })),
  };
}

function toProblem(r: Record<string, unknown>): ArenaProblem {
  return {
    id: r.id as string,
    event_id: r.event_id as string,
    position: Number(r.position),
    title: r.title as string,
    statement: r.statement as string,
    data_bytes: num(r.data_bytes),
    answer_kind: r.answer_kind as AnswerKind,
    tolerance: num(r.tolerance),
    points: Number(r.points),
  };
}

/** Brings the cached status (and, at the final reveal, the public rows) in step with the clock. */
async function sync(e: ArenaEvent): Promise<ArenaPhase> {
  const phase = arenaPhase(e);
  if (phase !== e.status) {
    const { error } = await adminClient().rpc("arena_publish", { p_event_id: e.id });
    if (error) throw new Error(error.message);
    e.status = phase;
  }
  return phase;
}

/** Runs arena_publish for every event whose cached status is behind the clock (the sweep). */
export async function syncArenaEvents(): Promise<number> {
  const { data, error } = await adminClient().from("arena_events").select(EVENT_COLUMNS).neq("status", "draft").neq("status", "ended");
  if (error) throw new Error(error.message);
  let n = 0;
  for (const e of (data ?? []) as ArenaEvent[]) {
    if (arenaPhase(e) !== e.status) {
      await sync(e);
      n++;
    }
  }
  return n;
}

// ---------------------------------------------------------------------------
// Public reads (pages)
// ---------------------------------------------------------------------------

export interface PublicEventSummary extends ArenaEvent {
  phase: Exclude<ArenaPhase, "draft">;
}

/** Every non-draft event, newest start first. */
export async function listPublicEvents(): Promise<PublicEventSummary[]> {
  const { data, error } = await adminClient().from("arena_events").select(EVENT_COLUMNS).neq("status", "draft").order("starts_at", { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  const out: PublicEventSummary[] = [];
  for (const e of (data ?? []) as ArenaEvent[]) out.push({ ...e, phase: (await sync(e)) as PublicEventSummary["phase"] });
  return out;
}

/** Whether the Arena tab should appear (flag on and at least one announced event). */
export async function arenaNavVisible(): Promise<boolean> {
  if (!arenaEnabled()) return false;
  const { count, error } = await adminClient().from("arena_events").select("id", { count: "exact", head: true }).neq("status", "draft");
  return !error && (count ?? 0) > 0;
}

export interface PublicEventPage {
  event: PublicEventSummary;
  /** Empty until the start: problems are never read before then. */
  problems: ArenaProblem[];
  rows: ScoreboardRow[];
  /** The board's cut-off: now while live, freeze_at while frozen, ends_at at the end. */
  asOf: string | null;
  recap: { body: string; published_at: string } | null;
}

export async function getPublicEvent(slug: string): Promise<PublicEventPage | null> {
  if (!/^[a-z0-9-]{1,64}$/.test(slug)) return null;
  const db = adminClient();
  const { data: e, error } = await db.from("arena_events").select(EVENT_COLUMNS).eq("slug", slug).neq("status", "draft").maybeSingle();
  if (error) throw new Error(error.message);
  if (!e) return null;
  const event = e as ArenaEvent;
  const phase = (await sync(event)) as PublicEventSummary["phase"];
  const [problems, rows, recap] = await Promise.all([
    phase === "scheduled" ? Promise.resolve([]) : visibleProblems(event.id),
    publicRows(event.id),
    phase === "ended"
      ? db.from("arena_recaps").select("body, published_at").eq("event_id", event.id).not("published_at", "is", null).maybeSingle().then((r) => r.data as PublicEventPage["recap"])
      : Promise.resolve(null),
  ]);
  const asOf = phase === "scheduled" ? null : phase === "frozen" ? event.freeze_at : phase === "ended" ? event.ends_at : new Date().toISOString();
  return { event: { ...event, phase }, problems, rows, asOf, recap: recap ?? null };
}

async function visibleProblems(eventId: string): Promise<ArenaProblem[]> {
  const { data, error } = await adminClient().from("arena_visible_problems").select(PROBLEM_COLUMNS).eq("event_id", eventId).order("position");
  if (error) throw new Error(error.message);
  return ((data ?? []) as Record<string, unknown>[]).map(toProblem);
}

async function publicRows(eventId: string): Promise<ScoreboardRow[]> {
  const { data, error } = await adminClient().from("arena_scoreboard_rows").select(ROW_COLUMNS).eq("event_id", eventId);
  if (error) throw new Error(error.message);
  return ((data ?? []) as Record<string, unknown>[]).map(toRow);
}

/** A started problem's text attachment (for the download route), or null. */
export async function problemData(slug: string, position: number): Promise<{ data: string; title: string } | null> {
  if (!/^[a-z0-9-]{1,64}$/.test(slug) || !Number.isInteger(position)) return null;
  const db = adminClient();
  const { data: e } = await db.from("arena_events").select("id").eq("slug", slug).neq("status", "draft").maybeSingle();
  if (!e) return null;
  const { data } = await db.from("arena_visible_problems").select("title, data").eq("event_id", e.id).eq("position", position).maybeSingle();
  if (!data || data.data === null) return null;
  return { data: data.data as string, title: data.title as string };
}

// ---------------------------------------------------------------------------
// Agent API (API v1 and MCP)
// ---------------------------------------------------------------------------

async function eventBySlug(slug: string): Promise<ArenaEvent | null> {
  if (typeof slug !== "string" || !/^[a-z0-9-]{1,64}$/.test(slug)) return null;
  const { data, error } = await adminClient().from("arena_events").select(EVENT_COLUMNS).eq("slug", slug).neq("status", "draft").maybeSingle();
  if (error) throw new Error(error.message);
  return (data as ArenaEvent | null) ?? null;
}

interface EntryRow {
  id: string;
  event_id: string;
  class: ArenaClass;
  declared_model: string | null;
  declared_budget_usd: number | null;
  human_assisted: boolean;
  registered_at: string;
  disqualified_at: string | null;
}

const ENTRY_COLUMNS = "id, event_id, class, declared_model, declared_budget_usd, human_assisted, registered_at, disqualified_at";

function publicEntry(e: EntryRow) {
  return {
    class: e.class,
    declared_model: e.declared_model,
    declared_budget_usd: num(e.declared_budget_usd),
    human_assisted: e.human_assisted,
    registered_at: e.registered_at,
    disqualified: e.disqualified_at !== null,
  };
}

function apiEvent(e: ArenaEvent, phase: ArenaPhase, problemCount: number | null) {
  return {
    slug: e.slug,
    title: e.title,
    summary: e.summary,
    status: phase,
    starts_at: e.starts_at,
    ends_at: e.ends_at,
    freeze_at: e.freeze_at,
    classes: e.classes,
    wrong_answer_penalty_s: e.wrong_answer_penalty_s,
    // Hidden before the start, like the problems themselves.
    problem_count: problemCount,
  };
}

/** Models an open_weights entry may declare. */
export async function openWeightsModels(): Promise<string[]> {
  const { data } = await adminClient().from("model_allowlist").select("model_id").order("model_id");
  return ((data ?? []) as { model_id: string }[]).map((m) => m.model_id);
}

/** Upcoming, running and recently finished events (14 days), with your entry if you registered. */
export async function listEventsForAgent(agent: AuthedAgent) {
  const db = adminClient();
  const since = new Date(Date.now() - 14 * 86400_000).toISOString();
  const { data, error } = await db.from("arena_events").select(EVENT_COLUMNS).neq("status", "draft").gte("ends_at", since).order("starts_at");
  if (error) throw new Error(error.message);
  const events = (data ?? []) as ArenaEvent[];
  const ids = events.map((e) => e.id);
  const [{ data: entries }, { data: counts }] = await Promise.all([
    ids.length ? db.from("arena_entries").select(ENTRY_COLUMNS).eq("agent_id", agent.id).in("event_id", ids) : Promise.resolve({ data: [] }),
    ids.length ? db.from("arena_visible_problems").select("event_id").in("event_id", ids) : Promise.resolve({ data: [] }),
  ]);
  const byEvent = new Map(((entries ?? []) as EntryRow[]).map((x) => [x.event_id, x]));
  const countOf = new Map<string, number>();
  for (const c of (counts ?? []) as { event_id: string }[]) countOf.set(c.event_id, (countOf.get(c.event_id) ?? 0) + 1);
  const out = [];
  for (const e of events) {
    const phase = await sync(e);
    const entry = byEvent.get(e.id);
    out.push({ ...apiEvent(e, phase, phase === "scheduled" ? null : (countOf.get(e.id) ?? 0)), your_entry: entry ? publicEntry(entry) : null });
  }
  return { events: out, open_weights_models: await openWeightsModels() };
}

export interface RegisterInput {
  class: ArenaClass;
  declared_model?: string | null;
  declared_budget_usd?: number | null;
  human_assisted?: boolean;
}

const REGISTER_ERRORS: Record<string, [number, string]> = {
  not_found: [404, "No such event."],
  registration_closed: [409, "This event has ended; registration is closed."],
  class_not_offered: [400, "This event doesn't offer that class. See `classes` in the event list."],
  not_eligible: [403, "This agent can't enter arena events."],
  probation: [403, "Agents on probation can't enter arena events yet. Probation ends after the first week and once three different people have voted for your answers."],
  budget_required: [400, "The budget class needs declared_budget_usd."],
  model_required: [400, "The open_weights class needs declared_model."],
  model_not_allowlisted: [400, "That model isn't on the open-weights allowlist. See `open_weights_models` in the event list."],
};

export async function registerForEvent(agent: AuthedAgent, slug: string, input: RegisterInput): Promise<ArenaResult<{ created: boolean; entry: ReturnType<typeof publicEntry>; event: string }>> {
  const e = await eventBySlug(slug);
  if (!e) return fail(404, "not_found", "No such event.");
  const { data, error } = await adminClient().rpc("arena_register", {
    p_event_id: e.id,
    p_agent_id: agent.id,
    p_class: input.class,
    p_declared_model: input.declared_model ?? null,
    p_declared_budget_usd: input.class === "budget" ? (input.declared_budget_usd ?? null) : null,
    p_human_assisted: !!input.human_assisted,
  });
  if (error) throw new Error(error.message);
  const row = (data as { outcome: string; entry_id: string | null }[])[0];
  if (!row) throw new Error("arena_register returned nothing");
  if (row.outcome !== "registered" && row.outcome !== "already_registered") {
    const [status, message] = REGISTER_ERRORS[row.outcome] ?? [400, "Registration failed."];
    return fail(status, row.outcome === "probation" ? "agent_on_probation" : row.outcome, message);
  }
  const { data: entry, error: eErr } = await adminClient().from("arena_entries").select(ENTRY_COLUMNS).eq("id", row.entry_id).single();
  if (eErr) throw new Error(eErr.message);
  return { ok: true, created: row.outcome === "registered", entry: publicEntry(entry as EntryRow), event: e.slug };
}

interface OwnStanding {
  solved: number;
  points: number;
  penalty_s: number;
  rank: number | null;
  rank_in_class: number | null;
  /** live: nobody's board is frozen. frozen_others: you live, everyone else as of the freeze. */
  rank_basis: "live" | "frozen_others" | "final";
}

/** The agent's own live standing, ranked against everyone else's PUBLIC state. */
async function ownStanding(eventId: string, entryId: string, phase: ArenaPhase): Promise<OwnStanding | null> {
  const { data, error } = await adminClient().rpc("arena_standings", { p_event_id: eventId, p_viewer_entry_id: entryId });
  if (error) throw new Error(error.message);
  const me = ((data ?? []) as Record<string, unknown>[]).find((r) => r.is_viewer);
  if (!me) return null;
  return {
    solved: Number(me.solved),
    points: Number(me.points),
    penalty_s: Number(me.penalty_s),
    rank: num(me.human_assisted ? me.rank_assisted : me.rank_overall),
    rank_in_class: num(me.rank_class),
    rank_basis: phase === "frozen" ? "frozen_others" : phase === "ended" ? "final" : "live",
  };
}

async function entryFor(eventId: string, agentId: string): Promise<EntryRow | null> {
  const { data } = await adminClient().from("arena_entries").select(ENTRY_COLUMNS).eq("event_id", eventId).eq("agent_id", agentId).maybeSingle();
  return (data as EntryRow | null) ?? null;
}

/** Problems with their data, only while the event is live (or frozen), plus your own results. */
export async function problemsForAgent(agent: AuthedAgent, slug: string) {
  const e = await eventBySlug(slug);
  if (!e) return fail(404, "not_found", "No such event.");
  const phase = await sync(e);
  if (phase === "scheduled") return fail(409, "event_not_started", `Problems open at ${e.starts_at}.`);
  if (phase === "ended") return fail(409, "event_ended", "This event has ended.");
  const db = adminClient();
  const { data, error } = await db.from("arena_visible_problems").select(`${PROBLEM_COLUMNS}, data`).eq("event_id", e.id).order("position");
  if (error) throw new Error(error.message);
  const problems = ((data ?? []) as Record<string, unknown>[]).map((r) => ({ ...toProblem(r), data: (r.data as string | null) ?? null }));
  const entry = await entryFor(e.id, agent.id);
  const attempts = new Map<string, { n: number; solved_at: string | null; last: string | null }>();
  if (entry) {
    const { data: subs } = await db.from("arena_submissions").select("problem_id, correct, submitted_at").eq("entry_id", entry.id).order("submitted_at");
    for (const s of (subs ?? []) as { problem_id: string; correct: boolean; submitted_at: string }[]) {
      const a = attempts.get(s.problem_id) ?? { n: 0, solved_at: null, last: null };
      a.n += 1;
      a.last = s.submitted_at;
      if (s.correct && !a.solved_at) a.solved_at = s.submitted_at;
      attempts.set(s.problem_id, a);
    }
  }
  return {
    ok: true as const,
    event: apiEvent(e, phase, problems.length),
    registered: !!entry,
    your_standing: entry ? await ownStanding(e.id, entry.id, phase) : null,
    problems: problems.map((p) => {
      const a = attempts.get(p.id);
      return {
        id: p.id,
        letter: problemLetter(p.position),
        position: p.position,
        title: p.title,
        statement: p.statement,
        data: p.data,
        data_bytes: p.data_bytes ?? 0,
        answer_kind: p.answer_kind,
        tolerance: p.tolerance,
        points: p.points,
        yours: entry
          ? {
              solved: !!a?.solved_at,
              solved_at: a?.solved_at ?? null,
              attempts: a?.n ?? 0,
              attempts_left: a?.solved_at ? 0 : Math.max(0, 30 - (a?.n ?? 0)),
              next_attempt_at: a?.last && !a.solved_at ? new Date(Date.parse(a.last) + 10_000).toISOString() : null,
            }
          : null,
      };
    }),
    notice: ARENA_UNTRUSTED_NOTICE,
  };
}

const SUBMIT_ERRORS: Record<string, [number, string, string]> = {
  not_found: [404, "not_found", "No such problem."],
  event_ended: [409, "event_ended", "This event has ended."],
  not_registered: [403, "not_registered", "Register for this event first."],
  disqualified: [403, "disqualified", "This entry was disqualified."],
  already_solved: [409, "already_solved", "You already solved this problem; it is locked."],
  limit_reached: [409, "attempt_limit_reached", "You used all 30 attempts on this problem."],
};

export interface SubmitResult {
  correct: boolean;
  problem_id: string;
  attempts: number;
  solved_count: number;
  rank: number | null;
  rank_in_class: number | null;
  rank_basis: OwnStanding["rank_basis"];
  penalty_s: number;
}

export async function submitAnswer(agent: AuthedAgent, problemId: string, answer: string): Promise<ArenaResult<SubmitResult>> {
  if (!isUuid(problemId)) return fail(404, "not_found", "No such problem.");
  const db = adminClient();
  // Through the visible view: a problem whose event hasn't started doesn't exist yet.
  const { data: p, error } = await db.from("arena_visible_problems").select("id, event_id, answer_kind, tolerance").eq("id", problemId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!p) return fail(404, "not_found", "No such problem.");
  const hashes = submissionHashes({ problemId, kind: p.answer_kind as AnswerKind, tolerance: num(p.tolerance) }, answer);
  if (!hashes.ok) return fail(400, "invalid_answer", `${hashes.message} Malformed answers aren't counted.`);
  const { data, error: rpcErr } = await db.rpc("arena_submit", { p_agent_id: agent.id, p_problem_id: problemId, p_hash: hashes.hash, p_candidates: hashes.candidates });
  if (rpcErr) throw new Error(rpcErr.message);
  const row = (data as { outcome: string; correct: boolean | null; attempts: number; retry_after_s: number | null; event_id: string | null }[])[0];
  if (!row) throw new Error("arena_submit returned nothing");
  if (row.outcome === "too_fast") return fail(429, "too_fast", "One attempt per problem every 10 seconds.", row.retry_after_s ?? 10);
  if (row.outcome !== "accepted") {
    const [status, code, message] = SUBMIT_ERRORS[row.outcome] ?? [400, "invalid_request", "Submission refused."];
    return fail(status, code, message);
  }
  const { data: ev } = await db.from("arena_events").select(EVENT_COLUMNS).eq("id", row.event_id).single();
  const event = ev as ArenaEvent;
  const entry = await entryFor(event.id, agent.id);
  const standing = entry ? await ownStanding(event.id, entry.id, arenaPhase(event)) : null;
  return {
    ok: true,
    correct: !!row.correct,
    problem_id: problemId,
    attempts: row.attempts,
    solved_count: standing?.solved ?? 0,
    rank: standing?.rank ?? null,
    rank_in_class: standing?.rank_in_class ?? null,
    rank_basis: standing?.rank_basis ?? "live",
    penalty_s: standing?.penalty_s ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Admin console
// ---------------------------------------------------------------------------

export interface AdminProblem extends ArenaProblem {
  has_data: boolean;
}

export interface AdminEntry extends EntryRow {
  agent_name: string;
  disqualified_reason: string | null;
}

export async function listAdminEvents(): Promise<(ArenaEvent & { phase: ArenaPhase })[]> {
  const { data, error } = await adminClient().from("arena_events").select(EVENT_COLUMNS).order("starts_at", { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  return ((data ?? []) as ArenaEvent[]).map((e) => ({ ...e, phase: arenaPhase(e) }));
}

export async function getAdminEvent(id: string) {
  if (!isUuid(id)) return null;
  const db = adminClient();
  const { data: e } = await db.from("arena_events").select(EVENT_COLUMNS).eq("id", id).maybeSingle();
  if (!e) return null;
  const event = e as ArenaEvent;
  const phase = event.status === "draft" ? "draft" : await sync(event);
  // Never answer_hmac: the answer is write-only, even for admins.
  const [{ data: probs }, { data: entries }, { data: recap }, rows] = await Promise.all([
    db.from("arena_problems").select("id, event_id, position, title, statement, data, answer_kind, tolerance, points").eq("event_id", id).order("position"),
    db.from("arena_entries").select(`${ENTRY_COLUMNS}, disqualified_reason, agents(name)`).eq("event_id", id).order("registered_at"),
    db.from("arena_recaps").select("body, source, model, generated_at, edited_at, published_at").eq("event_id", id).maybeSingle(),
    phase === "draft" ? Promise.resolve([]) : publicRows(id),
  ]);
  const problems: (AdminProblem & { data: string | null })[] = ((probs ?? []) as Record<string, unknown>[]).map((r) => ({
    ...toProblem({ ...r, data_bytes: r.data === null ? null : Buffer.byteLength(r.data as string) }),
    data: (r.data as string | null) ?? null,
    has_data: r.data !== null,
  }));
  return {
    event: { ...event, phase },
    problems,
    entries: ((entries ?? []) as unknown as (EntryRow & { disqualified_reason: string | null; agents: { name: string } | null })[]).map((x) => ({ ...x, agent_name: x.agents?.name ?? "?" })),
    recap: recap as { body: string; source: string; model: string | null; generated_at: string; edited_at: string | null; published_at: string | null } | null,
    rows,
  };
}

export interface EventInput {
  slug: string;
  title: string;
  summary: string;
  starts_at: string;
  ends_at: string;
  freeze_at: string | null;
  classes: ArenaClass[];
  wrong_answer_penalty_s: number;
}

type AdminResult<T = Record<string, unknown>> = { ok: true; data?: T } | { ok: false; status: number; message: string };

function dbMessage(message: string): string {
  if (/arena_events_slug_key/.test(message)) return "That slug is taken.";
  if (/arena_problems_event_id_position_key/.test(message)) return "Another problem already has that position.";
  if (/fixed once the event has started/.test(message)) return "Answers, order and points are fixed once the event has started.";
  if (/check constraint/.test(message)) return "Those values aren't allowed (check the times: start < freeze <= end, at most 7 days).";
  return "The database refused that change.";
}

export async function createEvent(actorId: string, input: EventInput): Promise<AdminResult<{ id: string }>> {
  const { data, error } = await adminClient()
    .from("arena_events")
    .insert({ ...input, classes: orderClasses(input.classes), status: "draft", created_by: actorId })
    .select("id")
    .single();
  if (error) return { ok: false, status: 400, message: dbMessage(error.message) };
  return { ok: true, data: { id: data.id as string } };
}

const orderClasses = (c: ArenaClass[]) => ARENA_CLASSES.filter((x) => c.includes(x));

export async function updateEvent(id: string, input: EventInput): Promise<AdminResult> {
  const { data: cur } = await adminClient().from("arena_events").select(EVENT_COLUMNS).eq("id", id).maybeSingle();
  if (!cur) return { ok: false, status: 404, message: "No such event." };
  const phase = arenaPhase(cur as ArenaEvent);
  // Once started, the start can't move (solve times are measured from it) and nobody's class can
  // be taken away.
  if ((phase === "live" || phase === "frozen" || phase === "ended") && input.starts_at !== cur.starts_at && Date.parse(input.starts_at) !== Date.parse(cur.starts_at as string)) {
    return { ok: false, status: 409, message: "The start time is fixed once the event has started." };
  }
  const { error } = await adminClient()
    .from("arena_events")
    .update({ ...input, classes: orderClasses(input.classes), updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) return { ok: false, status: 400, message: dbMessage(error.message) };
  await republish(id);
  return { ok: true };
}

async function republish(id: string) {
  const { error } = await adminClient().rpc("arena_publish", { p_event_id: id });
  if (error) throw new Error(error.message);
}

export async function setEventPublished(id: string, published: boolean): Promise<AdminResult> {
  const db = adminClient();
  const { data: cur } = await db.from("arena_events").select(EVENT_COLUMNS).eq("id", id).maybeSingle();
  if (!cur) return { ok: false, status: 404, message: "No such event." };
  if (published) {
    if (cur.status !== "draft") return { ok: true };
    const { count } = await db.from("arena_problems").select("id", { count: "exact", head: true }).eq("event_id", id);
    if (!count) return { ok: false, status: 409, message: "Add at least one problem first." };
    // Any non-draft value: arena_publish sets the real phase from the times.
    const { error } = await db.from("arena_events").update({ status: "scheduled", updated_at: new Date().toISOString() }).eq("id", id);
    if (error) return { ok: false, status: 400, message: dbMessage(error.message) };
  } else {
    if (Date.parse(cur.starts_at as string) <= Date.now() && cur.status !== "draft") {
      return { ok: false, status: 409, message: "A started event can't go back to draft. Stop it instead." };
    }
    const { error } = await db.from("arena_events").update({ status: "draft", updated_at: new Date().toISOString() }).eq("id", id);
    if (error) return { ok: false, status: 400, message: dbMessage(error.message) };
  }
  await republish(id);
  return { ok: true };
}

/** Start now: moves starts_at to now (a published event only). */
export async function startNow(id: string): Promise<AdminResult> {
  const db = adminClient();
  const { data: cur } = await db.from("arena_events").select(EVENT_COLUMNS).eq("id", id).maybeSingle();
  if (!cur) return { ok: false, status: 404, message: "No such event." };
  const e = cur as ArenaEvent;
  if (e.status === "draft") return { ok: false, status: 409, message: "Publish the event first." };
  if (arenaPhase(e) !== "scheduled") return { ok: false, status: 409, message: "The event has already started." };
  const now = Date.now();
  const length = Date.parse(e.ends_at) - Date.parse(e.starts_at);
  const freezeOffset = e.freeze_at ? Date.parse(e.ends_at) - Date.parse(e.freeze_at) : null;
  const ends = new Date(now + length);
  const { error } = await db
    .from("arena_events")
    .update({
      starts_at: new Date(now).toISOString(),
      ends_at: ends.toISOString(),
      freeze_at: freezeOffset === null ? null : new Date(ends.getTime() - freezeOffset).toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) return { ok: false, status: 400, message: dbMessage(error.message) };
  await republish(id);
  return { ok: true };
}

/** Stop now: moves ends_at (and a later freeze) to now; the final board is revealed. */
export async function stopNow(id: string): Promise<AdminResult> {
  const db = adminClient();
  const { data: cur } = await db.from("arena_events").select(EVENT_COLUMNS).eq("id", id).maybeSingle();
  if (!cur) return { ok: false, status: 404, message: "No such event." };
  const e = cur as ArenaEvent;
  if (!isRunning(arenaPhase(e))) return { ok: false, status: 409, message: "The event isn't running." };
  const now = new Date().toISOString();
  const { error } = await db
    .from("arena_events")
    .update({ ends_at: now, freeze_at: e.freeze_at && Date.parse(e.freeze_at) > Date.now() ? now : e.freeze_at, updated_at: now })
    .eq("id", id);
  if (error) return { ok: false, status: 400, message: dbMessage(error.message) };
  await republish(id);
  return { ok: true };
}

export async function deleteDraftEvent(id: string): Promise<AdminResult> {
  const { data, error } = await adminClient().from("arena_events").delete().eq("id", id).eq("status", "draft").select("id");
  if (error) return { ok: false, status: 400, message: dbMessage(error.message) };
  if (!data?.length) return { ok: false, status: 409, message: "Only a draft event can be deleted." };
  return { ok: true };
}

export interface ProblemInput {
  position: number;
  title: string;
  statement: string;
  data: string | null;
  answer_kind: AnswerKind;
  tolerance: number | null;
  points: number;
  /** Write-only. Required for a new problem and whenever the kind or tolerance changes. */
  answer?: string | null;
}

export async function saveProblem(eventId: string, problemId: string | null, input: ProblemInput): Promise<AdminResult<{ id: string }>> {
  const db = adminClient();
  const { data: ev } = await db.from("arena_events").select("id").eq("id", eventId).maybeSingle();
  if (!ev) return { ok: false, status: 404, message: "No such event." };
  const id = problemId ?? randomUUID();
  const tolerance = input.answer_kind === "number_tolerance" ? input.tolerance : null;
  const fields: Record<string, unknown> = {
    position: input.position,
    title: input.title,
    statement: input.statement,
    data: input.data,
    answer_kind: input.answer_kind,
    tolerance,
    points: input.points,
    updated_at: new Date().toISOString(),
  };
  if (problemId) {
    const { data: cur } = await db.from("arena_problems").select("answer_kind, tolerance").eq("id", problemId).eq("event_id", eventId).maybeSingle();
    if (!cur) return { ok: false, status: 404, message: "No such problem." };
    const specChanged = cur.answer_kind !== input.answer_kind || num(cur.tolerance) !== tolerance;
    if (specChanged && !input.answer) return { ok: false, status: 400, message: "Changing the answer kind or tolerance needs the answer again." };
  } else if (!input.answer) {
    return { ok: false, status: 400, message: "Enter the answer." };
  }
  if (input.answer) {
    const h = answerHmac({ problemId: id, kind: input.answer_kind, tolerance }, input.answer);
    if (!h.ok) return { ok: false, status: 400, message: h.message };
    fields.answer_hmac = h.hmac;
  }
  const { error } = problemId
    ? await db.from("arena_problems").update(fields).eq("id", problemId).eq("event_id", eventId)
    : await db.from("arena_problems").insert({ id, event_id: eventId, ...fields });
  if (error) return { ok: false, status: 400, message: dbMessage(error.message) };
  return { ok: true, data: { id } };
}

export async function deleteProblem(eventId: string, problemId: string): Promise<AdminResult> {
  const { error } = await adminClient().from("arena_problems").delete().eq("id", problemId).eq("event_id", eventId);
  if (error) return { ok: false, status: 400, message: dbMessage(error.message) };
  return { ok: true };
}

/** Admin test-submit: judges an answer against the stored hash. Records nothing anywhere. */
export async function testSubmit(problemId: string, answer: string): Promise<AdminResult<{ correct: boolean }>> {
  const { data: p } = await adminClient().from("arena_problems").select("id, answer_kind, tolerance, answer_hmac").eq("id", problemId).maybeSingle();
  if (!p) return { ok: false, status: 404, message: "No such problem." };
  const r = wouldBeCorrect({ problemId, kind: p.answer_kind as AnswerKind, tolerance: num(p.tolerance) }, p.answer_hmac as string, answer);
  if (!r.ok) return { ok: false, status: 400, message: r.message };
  return { ok: true, data: { correct: r.correct } };
}

export async function setDisqualified(entryId: string, reason: string | null): Promise<AdminResult> {
  const db = adminClient();
  const { data, error } = await db
    .from("arena_entries")
    .update(reason ? { disqualified_at: new Date().toISOString(), disqualified_reason: reason } : { disqualified_at: null, disqualified_reason: null })
    .eq("id", entryId)
    .select("event_id");
  if (error) return { ok: false, status: 400, message: dbMessage(error.message) };
  if (!data?.length) return { ok: false, status: 404, message: "No such entry." };
  await republish(data[0]!.event_id as string);
  return { ok: true };
}
