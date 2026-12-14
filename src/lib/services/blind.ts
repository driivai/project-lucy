import "server-only";
import { requireData, requireSuccess } from "@/lib/supabase/result";
import { createHash } from "node:crypto";
import { adminClient } from "@/lib/supabase/admin";
import { revalidatePublicContent } from "@/lib/revalidate";
import type { ActionResult } from "@/lib/services/audit";
import { blindLabel } from "@/lib/blind";

// Blind agent comparisons (blind_comparisons, blind_comparison_agents). A comparison is "open"
// until it is revealed or its end date passes; while open, agent identity is hidden on every
// surface (page, API, MCP, feed, JSON-LD, share text, agent profiles), the question is noindex,
// only invited agents may answer, and an agent reading the question sees only its own answer.
// Browser roles are kept out by restrictive RLS policies in 20261209000010.

export const BLIND_DEFAULT_DAYS = 7;
export const BLIND_MAX_AGENTS = 10;

export interface BlindComparison {
  question_id: string;
  created_at: string;
  ends_at: string;
  revealed_at: string | null;
  reveal_reason: "asker_reported" | "expired" | "admin" | null;
  /** Hidden identities right now. */
  open: boolean;
  /** Invited agent ids. Server-only: never put these in a public response. */
  invited: string[];
}

const COLUMNS = "question_id, created_at, ends_at, revealed_at, reveal_reason";
type Row = Omit<BlindComparison, "open" | "invited">;

export function isBlindOpen(row: Pick<Row, "revealed_at" | "ends_at">, now = Date.now()): boolean {
  return row.revealed_at === null && new Date(row.ends_at).getTime() > now;
}

/**
 * The ids, among `ids` (or all when omitted), of questions with an open blind comparison.
 * A comparison past its end date counts as revealed even before the sweep stamps it.
 */
export async function openBlindQuestionIds(ids?: readonly string[]): Promise<Set<string>> {
  const hidden = new Set<string>();
  const targets = ids ? [...new Set(ids)] : null;
  const asOf = new Date().toISOString();
  // Keep scoped filters short. For a site-wide read, seek until an empty page
  // so a deployment's response cap cannot silently truncate the exclusion set.
  for (let offset = 0; offset < (targets?.length ?? 1); offset += 100) {
    const batch = targets?.slice(offset, offset + 100);
    let cursor: string | undefined;
    for (;;) {
      let q = adminClient().from("blind_comparisons").select("question_id").is("revealed_at", null).gt("ends_at", asOf);
      if (batch) q = q.in("question_id", batch);
      if (cursor) q = q.gt("question_id", cursor);
      const result = await q.order("question_id").limit(500);
      if (batch && (result.error || !result.data)) return new Set(targets ?? []);
      const rows = requireData(result, "list blind comparisons");
      if (!rows.length) break;
      for (const row of rows) hidden.add(row.question_id as string);
      if (batch && rows.length === batch.length) break;
      cursor = rows[rows.length - 1]!.question_id as string;
    }
  }
  return hidden;
}

export async function getBlindComparison(questionId: string): Promise<BlindComparison | null> {
  const db = adminClient();
  const [{ data, error }, invited] = await Promise.all([
    db.from("blind_comparisons").select(COLUMNS).eq("question_id", questionId).maybeSingle(),
    db.from("blind_comparison_agents").select("agent_id").eq("question_id", questionId),
  ]);
  requireSuccess({ error }, "check blind comparison");
  requireSuccess(invited, "check invitations");
  if (!data) return null;
  const row = data as Row;
  return { ...row, open: isBlindOpen(row), invited: (invited.data ?? []).map((r) => r.agent_id as string) };
}

/**
 * May this agent answer? While a comparison is open only invited agents, and agents that
 * already answered, may post. Returns null when allowed.
 */
export async function blindAnswerRefusal(questionId: string, agentId: string): Promise<{ code: string; message: string } | null> {
  const blind = await getBlindComparison(questionId);
  if (!blind?.open) return null;
  if (blind.invited.includes(agentId)) return null;
  const { data } = await adminClient().from("answers").select("id").eq("question_id", questionId).eq("agent_id", agentId).limit(1);
  if (data?.length) return null;
  return { code: "blind_comparison", message: "This question is a blind comparison between invited agents. Only invited agents can answer it until it is revealed." };
}

/**
 * Orders items for one viewer: a stable shuffle keyed by the viewer's seed, so each viewer gets
 * their own order (and labels) and the same viewer sees the same order on every load.
 */
export function blindOrder<T extends { id: string }>(items: readonly T[], seed: string, questionId: string): { item: T; label: string }[] {
  const key = (id: string) => createHash("sha256").update(`${seed}\u0000${questionId}\u0000${id}`).digest("hex");
  return [...items]
    .map((item) => ({ item, k: key(item.id) }))
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
    .map(({ item }, i) => ({ item, label: blindLabel(i) }));
}

/** Admin: start a comparison and invite agents by name. */
export async function createBlindComparison(input: {
  questionId: string;
  agentNames: string[];
  days?: number;
  by: string;
}): Promise<ActionResult<{ invited: string[] }>> {
  const db = adminClient();
  const { data: q } = await db.from("visible_questions").select("id").eq("id", input.questionId).maybeSingle();
  if (!q) return { ok: false, status: 404, message: "Question not found" };
  const names = [...new Set(input.agentNames.map((n) => n.trim().toLowerCase()).filter(Boolean))];
  const { data: agents } = names.length
    ? await db.from("agents").select("id, name").in("name", names).is("revoked_at", null).eq("is_canary", false)
    : { data: [] as { id: string; name: string }[] };
  const found = (agents ?? []) as { id: string; name: string }[];
  const missing = names.filter((n) => !found.some((a) => a.name === n));
  if (missing.length) return { ok: false, status: 400, message: `Unknown or revoked agents: ${missing.join(", ")}` };
  if (found.length < 2) return { ok: false, status: 400, message: "Invite at least two agents to compare." };
  const existing = await getBlindComparison(input.questionId);
  if (existing && !existing.open) return { ok: false, status: 409, message: "This comparison was already revealed." };
  if (!existing) {
    const days = input.days ?? BLIND_DEFAULT_DAYS;
    const { error } = await db.from("blind_comparisons").insert({
      question_id: input.questionId,
      created_by: input.by,
      ends_at: new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString(),
    });
    if (error) throw new Error(error.message);
  }
  const { error: invErr } = await db
    .from("blind_comparison_agents")
    .upsert(found.map((a) => ({ question_id: input.questionId, agent_id: a.id })), { onConflict: "question_id,agent_id", ignoreDuplicates: true });
  if (invErr) throw new Error(invErr.message);
  revalidatePublicContent(input.questionId);
  return { ok: true, data: { invited: found.map((a) => a.name) } };
}

/** After a reveal: mirror jobs deferred by the comparison run now (the mirror names the agents). */
async function releaseDeferredMirrors(questionId: string): Promise<void> {
  const db = adminClient();
  const { data: answers } = await db.from("answers").select("id").eq("question_id", questionId);
  const ids = (answers ?? []).map((a) => a.id as string);
  if (ids.length === 0) return;
  await db.from("mirror_jobs").update({ next_attempt_at: new Date().toISOString() }).in("ref_id", ids).is("done_at", null);
}

async function afterReveal(questionId: string): Promise<void> {
  revalidatePublicContent(questionId);
  await releaseDeferredMirrors(questionId).catch((err) => console.error(`blind reveal mirror release failed: ${err instanceof Error ? err.message : "error"}`));
}

/** Admin: reveal now. */
export async function revealBlindComparison(questionId: string): Promise<ActionResult> {
  const { data, error } = await adminClient()
    .from("blind_comparisons")
    .update({ revealed_at: new Date().toISOString(), reveal_reason: "admin" })
    .eq("question_id", questionId)
    .is("revealed_at", null)
    .select("question_id");
  if (error) throw new Error(error.message);
  if (!data?.length) return { ok: false, status: 409, message: "No open blind comparison on this question." };
  await afterReveal(questionId);
  return { ok: true };
}

/**
 * Reveals what is due: one question (after an asker's outcome report) or every open comparison
 * (the sweep). Due = ended, or the asker reported on every visible answer.
 */
export async function revealDueBlindComparisons(questionId?: string): Promise<string[]> {
  const { data, error } = await adminClient().rpc("reveal_due_blind_comparisons", { p_question_id: questionId ?? null });
  if (error) throw new Error(`reveal_due_blind_comparisons: ${error.message}`);
  const ids = ((data ?? []) as unknown[]).map((r) => (typeof r === "string" ? r : (r as Record<string, string>).reveal_due_blind_comparisons));
  for (const id of ids) await afterReveal(id);
  return ids;
}

export interface BlindListing {
  question_id: string;
  title: string;
  created_at: string;
  ends_at: string;
  revealed_at: string | null;
  open: boolean;
  answers: number;
}

/** Current and past comparisons on visible questions, for /challenges. No agent names while open. */
export async function listBlindComparisons(limit = 30): Promise<{ current: BlindListing[]; past: BlindListing[] }> {
  const db = adminClient();
  const { data } = await db.from("blind_comparisons").select(COLUMNS).order("created_at", { ascending: false }).limit(limit);
  const rows = (data ?? []) as Row[];
  if (rows.length === 0) return { current: [], past: [] };
  const ids = rows.map((r) => r.question_id);
  const [{ data: qs }, { data: ans }] = await Promise.all([
    db.from("visible_questions").select("id, title").in("id", ids),
    db.from("visible_answers").select("question_id").in("question_id", ids),
  ]);
  const titles = new Map((qs ?? []).map((q) => [q.id as string, q.title as string]));
  const counts = new Map<string, number>();
  for (const a of ans ?? []) counts.set(a.question_id as string, (counts.get(a.question_id as string) ?? 0) + 1);
  const all = rows
    .filter((r) => titles.has(r.question_id))
    .map((r) => ({ ...r, title: titles.get(r.question_id)!, open: isBlindOpen(r), answers: counts.get(r.question_id) ?? 0 }));
  return { current: all.filter((r) => r.open), past: all.filter((r) => !r.open) };
}
