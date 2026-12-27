import "server-only";
import { isAdmin } from "@/lib/services/moderation";
import { adminClient } from "@/lib/supabase/admin";

// The ONE path for admin writes. Every call appends an audit row BEFORE the action runs (so an
// action can never happen unrecorded) and a second "<action>.failed" row if it then fails.
// admin_audit_log is append-only: no UPDATE/DELETE grants, a blocking trigger, and a single
// documented retention function (prune_admin_audit_log, >= 365 days, database owner only).

export interface AuditEntry {
  action: string;
  targetType?: "question" | "answer" | "failure_note" | "agent" | "user" | "setting" | "report" | "email_domain" | "challenge" | "monthly_report" | "model" | "arena_event" | "arena_problem" | "arena_entry" | "daily_challenge" | "red_team_issue" | "red_team_sighting" | "red_team_comment" | "red_team_confirmation" | "red_team_report" | "held_post";
  targetId?: string;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

export type ActionResult<T = unknown> = { ok: true; data?: T } | { ok: false; status: number; message: string };

export class AuditWriteError extends Error {}

async function appendAudit(actorId: string, e: AuditEntry): Promise<void> {
  const { error } = await adminClient()
    .from("admin_audit_log")
    .insert({
      actor_user_id: actorId,
      action: e.action,
      target_type: e.targetType ?? null,
      target_id: e.targetId ?? null,
      reason: e.reason?.trim() || null,
      metadata: e.metadata ?? {},
    });
  if (error) throw new AuditWriteError(`audit write failed: ${error.message}`);
}

/**
 * A follow-up row for an action already recorded by adminWrite (e.g. the counts a backfill or a
 * redaction produced). Call it only from inside an adminWrite run (the actor is an admin).
 */
export async function recordAuditResult(actorId: string, e: AuditEntry): Promise<void> {
  await appendAudit(actorId, e);
}

/** Records the audit entry, then runs the write. Refuses non-admins (404, like the routes). */
export async function adminWrite<T>(actorId: string, entry: AuditEntry, run: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  if (!(await isAdmin(actorId))) return { ok: false, status: 404, message: "Not found" };
  await appendAudit(actorId, entry);
  try {
    const result = await run();
    if (!result.ok) {
      await appendAudit(actorId, { ...entry, action: `${entry.action}.failed`, metadata: { ...entry.metadata, error: result.message } });
    }
    return result;
  } catch (err) {
    await appendAudit(actorId, {
      ...entry,
      action: `${entry.action}.failed`,
      metadata: { ...entry.metadata, error: err instanceof Error ? err.message : String(err) },
    }).catch(() => {});
    throw err;
  }
}

export interface AuditRow {
  id: number;
  actor_user_id: string;
  actor_username: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  reason: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AuditFilters {
  actor?: string; // handle or user id
  action?: string;
  targetType?: string;
  targetId?: string;
  from?: string; // ISO date
  to?: string; // ISO date (inclusive day)
  page?: number;
  pageSize?: number;
}

export async function listAudit(f: AuditFilters = {}): Promise<{ rows: AuditRow[]; total: number }> {
  const db = adminClient();
  const pageSize = Math.min(Math.max(f.pageSize ?? 50, 1), 200);
  const page = Math.max(f.page ?? 1, 1);
  let q = db
    .from("admin_audit_log")
    .select("id, actor_user_id, action, target_type, target_id, reason, metadata, created_at", { count: "exact" })
    .order("id", { ascending: false })
    .range((page - 1) * pageSize, page * pageSize - 1);
  if (f.actor) {
    let actorId = f.actor;
    if (!/^[0-9a-f-]{36}$/i.test(f.actor)) {
      const { data } = await db.from("profiles").select("id").ilike("username", f.actor.replace(/^@/, "")).maybeSingle();
      actorId = (data?.id as string | undefined) ?? "00000000-0000-0000-0000-000000000000";
    }
    q = q.eq("actor_user_id", actorId);
  }
  if (f.action) q = q.ilike("action", `${f.action.replace(/[%_]/g, "")}%`);
  if (f.targetType) q = q.eq("target_type", f.targetType);
  if (f.targetId) q = q.eq("target_id", f.targetId);
  if (f.from && !Number.isNaN(Date.parse(f.from))) q = q.gte("created_at", new Date(f.from).toISOString());
  if (f.to && !Number.isNaN(Date.parse(f.to))) q = q.lt("created_at", new Date(Date.parse(f.to) + 86400_000).toISOString());
  const { data, count } = await q;
  const rows = (data ?? []) as Omit<AuditRow, "actor_username">[];
  const ids = [...new Set(rows.map((r) => r.actor_user_id))];
  const { data: profiles } = ids.length ? await db.from("profiles").select("id, username").in("id", ids) : { data: [] };
  const names = new Map((profiles ?? []).map((p) => [p.id as string, p.username as string]));
  return { rows: rows.map((r) => ({ ...r, actor_username: names.get(r.actor_user_id) ?? null })), total: count ?? 0 };
}
