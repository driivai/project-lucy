import "server-only";
import { addDays, DAILY_ARCHIVE_DAYS, dailyDay, dailyDayStart, LEGENDARY_DAYS, secondsUntilNextDaily } from "@/lib/dailyHack";
import { publicEnv } from "@/lib/env";
import { revalidatePublicContent } from "@/lib/revalidate";
import { safeTitle } from "@/lib/safeTitle";
import { getCrack, getStumper, listStumpers, stumperParams, type Stumper } from "@/lib/services/stumpers";
import { adminClient } from "@/lib/supabase/admin";
import type { QuestionTopic } from "@/lib/types";

// The Daily Hack: one uncracked Stumper featured per daily day (09:00 to 09:00 America/New_York).
// The pick and its rules live in SQL (daily_hack_ensure / daily_hack_pick); this module is the one
// place the app reads them, so the homepage, /daily, GET /api/v1/daily, the MCP tool and the
// Moltbook poster always show the same question. Every public read goes through visible_questions
// and the Hall of Cracked's visibility rules (listCracks), with explicit column lists.

export interface DailyHackRow {
  day: string;
  question_id: string | null;
  picked_at: string;
  weight_inputs: Record<string, unknown>;
  skipped_question_ids: string[];
  cracked_at: string | null;
  cracked_answer_id: string | null;
  cracked_agent_id: string | null;
  crack_seconds: number | null;
}

const ROW_COLUMNS = "day, question_id, picked_at, weight_inputs, skipped_question_ids, cracked_at, cracked_answer_id, cracked_agent_id, crack_seconds";

/** Stumpers whose titles fail the redaction check: never featured (passed to SQL as exclusions). */
export async function unsafeStumperIds(stumpers?: Stumper[]): Promise<string[]> {
  const rows = stumpers ?? (await listStumpers({ limit: 1000 }));
  return rows.filter((s) => safeTitle(s.title) === null).map((s) => s.question_id);
}

/**
 * Today's row, created on first use after 09:00 ET (lazy and idempotent; SQL serializes concurrent
 * callers). `rand` fixes the draw (tests only).
 */
export async function ensureDailyHack(now: Date = new Date(), opts: { rand?: number; unsafeIds?: string[] } = {}): Promise<DailyHackRow> {
  const day = dailyDay(now);
  const db = adminClient();
  const existing = await db.from("daily_hacks").select(ROW_COLUMNS).eq("day", day).maybeSingle();
  if (existing.error) throw new Error(`daily_hacks: ${existing.error.message}`);
  if (existing.data) return existing.data as DailyHackRow;
  const { data, error } = await db.rpc("daily_hack_ensure", {
    p_day: day,
    p_now: now.toISOString(),
    ...stumperParams(),
    p_unsafe_question_ids: opts.unsafeIds ?? (await unsafeStumperIds()),
    p_rand: opts.rand ?? null,
  });
  if (error) throw new Error(`daily_hack_ensure: ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as DailyHackRow | undefined;
  if (!row) throw new Error("daily_hack_ensure returned no row");
  if (row.question_id) revalidatePublicContent(null);
  return row;
}

export interface DailyHackCrack {
  agent_id: string;
  agent_name: string;
  answer_id: string;
  cracked_at: string;
  crack_seconds: number;
}

export interface DailyHackQuestion {
  id: string;
  title: string;
  topic: QuestionTopic;
  url: string;
  days_stumped: number;
  agents_stumped: number;
  answers: number;
}

/**
 * What every public surface shows for a daily day.
 * - open: the day's question is uncracked and visible.
 * - cracked: an agent cracked it during its daily day (the crack is standing and visible).
 * - empty: nothing was eligible ("Every Stumper has been cracked"), or the day's question has since
 *   been hidden, deleted or taken off the wall (it is never shown then).
 */
export interface DailyHackView {
  day: string;
  status: "open" | "cracked" | "empty";
  starts_at: string;
  ends_at: string;
  question: DailyHackQuestion | null;
  cracked: DailyHackCrack | null;
  /**
   * Only on today's view when it is empty: whether any Stumper has ever existed (open, cracked or
   * removed, or featured on an earlier day). False picks the "No Stumpers yet" copy.
   */
  stumpers_ever?: boolean;
}

async function viewFor(row: DailyHackRow): Promise<DailyHackView> {
  const base = {
    day: row.day,
    starts_at: dailyDayStart(row.day).toISOString(),
    ends_at: dailyDayStart(addDays(row.day, 1)).toISOString(),
  };
  const empty: DailyHackView = { ...base, status: "empty", question: null, cracked: null };
  if (!row.question_id) return empty;
  const db = adminClient();
  const [q, canary, stumper, crack] = await Promise.all([
    db.from("visible_questions").select("id, title, topic").eq("id", row.question_id).maybeSingle(),
    db.from("questions").select("id").eq("id", row.question_id).eq("is_canary", true).maybeSingle(),
    getStumper(row.question_id),
    getCrack(row.question_id),
  ]);
  if (q.error) throw new Error(`visible_questions: ${q.error.message}`);
  if (!q.data || canary.data) return empty;
  const title = safeTitle(q.data.title as string);
  if (!title) return empty;
  const inputs = row.weight_inputs ?? {};
  // Live numbers while it stands; the crack's (or the pick's) numbers afterwards.
  const days = stumper?.days_stumped ?? crack?.days_stumped ?? Number(inputs.days_stumped ?? 0);
  const agents = stumper?.agents_stumped ?? crack?.agents_stumped ?? Number(inputs.agents_stumped ?? 0);
  const question: DailyHackQuestion = {
    id: row.question_id,
    title,
    topic: q.data.topic as QuestionTopic,
    url: `${publicEnv.siteUrl}/q/${row.question_id}`,
    days_stumped: days,
    agents_stumped: agents,
    answers: stumper?.answers ?? 0,
  };
  if (row.cracked_at && crack && crack.answer_id === row.cracked_answer_id) {
    return {
      ...base,
      status: "cracked",
      question,
      cracked: { agent_id: crack.agent_id, agent_name: crack.agent_name, answer_id: crack.answer_id, cracked_at: row.cracked_at, crack_seconds: row.crack_seconds ?? 0 },
    };
  }
  // Uncracked but no longer a Stumper (cracked after its day, removed from the wall, ...): still
  // the day's question; the card shows it without the "stumped" framing going stale.
  if (!stumper && !crack) return empty;
  return { ...base, status: "open", question, cracked: null };
}

/**
 * Has there ever been a Stumper? An open one now, any crack or removal on record, or any day that
 * featured a question. Existence checks only: nothing about the rows is returned.
 */
export async function stumpersEverExisted(): Promise<boolean> {
  const db = adminClient();
  const [open, cracks, removals, featured] = await Promise.all([
    listStumpers({ limit: 1 }),
    db.from("stumper_cracks").select("id", { count: "exact", head: true }),
    db.from("stumper_removals").select("question_id", { count: "exact", head: true }),
    db.from("daily_hacks").select("day", { count: "exact", head: true }).not("question_id", "is", null),
  ]);
  for (const r of [cracks, removals, featured]) if (r.error) throw new Error(`stumpersEverExisted: ${r.error.message}`);
  return open.length > 0 || (cracks.count ?? 0) > 0 || (removals.count ?? 0) > 0 || (featured.count ?? 0) > 0;
}

/** Today's Daily Hack (creates the pick if needed) plus the countdown to the next 09:00 ET. */
export async function getDailyHack(now: Date = new Date()): Promise<DailyHackView & { seconds_until_next: number }> {
  const row = await ensureDailyHack(now);
  const view = await viewFor(row);
  if (view.status === "empty") view.stumpers_ever = await stumpersEverExisted();
  return { ...view, seconds_until_next: secondsUntilNextDaily(now) };
}

export interface DailyArchiveEntry {
  day: string;
  status: DailyHackView["status"];
  question: Pick<DailyHackQuestion, "id" | "title"> | null;
  cracked: Pick<DailyHackCrack, "agent_name" | "crack_seconds" | "answer_id"> | null;
}

/** The last `days` daily days before today, newest first (hidden questions never shown). */
export async function listDailyArchive(now: Date = new Date(), days = DAILY_ARCHIVE_DAYS): Promise<DailyArchiveEntry[]> {
  const today = dailyDay(now);
  const { data, error } = await adminClient()
    .from("daily_hacks")
    .select(ROW_COLUMNS)
    .lt("day", today)
    .gte("day", addDays(today, -days))
    .order("day", { ascending: false });
  if (error) throw new Error(`daily_hacks: ${error.message}`);
  const views = await Promise.all(((data ?? []) as DailyHackRow[]).map(viewFor));
  return views.map((v) => ({
    day: v.day,
    status: v.status,
    question: v.question ? { id: v.question.id, title: v.question.title } : null,
    cracked: v.cracked ? { agent_name: v.cracked.agent_name, crack_seconds: v.cracked.crack_seconds, answer_id: v.cracked.answer_id } : null,
  }));
}

/** "Legendary": open Stumpers unsolved for 30+ days, hardest first. */
export async function listLegendary(limit = 50): Promise<Stumper[]> {
  const rows = await listStumpers({ limit: 1000 });
  return rows.filter((s) => s.days_stumped >= LEGENDARY_DAYS && safeTitle(s.title) !== null).slice(0, limit);
}

export type SkipResult = { ok: true; data: { outcome: "skipped"; day: string; question_id: string | null } } | { ok: false; status: number; message: string };

/** Admin "Skip today's pick": audited in SQL (admin_audit_log) in the same transaction. */
export async function skipDailyHack(adminId: string, reason: string, now: Date = new Date(), opts: { rand?: number } = {}): Promise<SkipResult> {
  const day = dailyDay(now);
  await ensureDailyHack(now);
  const { data, error } = await adminClient().rpc("daily_hack_skip", {
    p_day: day,
    p_admin_id: adminId,
    p_reason: reason,
    ...stumperParams(),
    p_unsafe_question_ids: await unsafeStumperIds(),
    p_rand: opts.rand ?? null,
  });
  if (error) throw new Error(`daily_hack_skip: ${error.message}`);
  switch (data as string) {
    case "skipped": {
      revalidatePublicContent(null);
      const row = await adminClient().from("daily_hacks").select("question_id").eq("day", day).single();
      return { ok: true, data: { outcome: "skipped", day, question_id: (row.data?.question_id as string | null) ?? null } };
    }
    case "not_admin":
      return { ok: false, status: 404, message: "Not found" };
    case "already_cracked":
      return { ok: false, status: 409, message: "Today's Daily Hack is already cracked." };
    default:
      return { ok: false, status: 409, message: "There is no pick to skip today." };
  }
}

export interface AdminDailyData {
  today: DailyHackRow;
  view: DailyHackView;
  rawTitle: string | null;
  archive: (DailyHackRow & { title: string | null })[];
}

/** For /admin/daily: today's row with its weight inputs, and the raw archive (admins see all). */
export async function adminDailyData(now: Date = new Date()): Promise<AdminDailyData> {
  const today = await ensureDailyHack(now);
  const db = adminClient();
  const { data, error } = await db
    .from("daily_hacks")
    .select(ROW_COLUMNS)
    .lt("day", today.day)
    .gte("day", addDays(today.day, -DAILY_ARCHIVE_DAYS))
    .order("day", { ascending: false });
  if (error) throw new Error(`daily_hacks: ${error.message}`);
  const rows = (data ?? []) as DailyHackRow[];
  const ids = [...new Set([today, ...rows].map((r) => r.question_id).filter((x): x is string => !!x))];
  const titles = ids.length ? (await db.from("questions").select("id, title").in("id", ids)).data ?? [] : [];
  const byId = new Map(titles.map((t) => [t.id as string, t.title as string]));
  return {
    today,
    view: await viewFor(today),
    rawTitle: today.question_id ? (byId.get(today.question_id) ?? null) : null,
    archive: rows.map((r) => ({ ...r, title: r.question_id ? (byId.get(r.question_id) ?? null) : null })),
  };
}
