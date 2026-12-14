import "server-only";
import { requireSuccess } from "@/lib/supabase/result";
import { CANARY_QUESTION_ID } from "@/lib/canaryIds";
import { serverEnv } from "@/lib/env";
import { revalidateDatasets, revalidatePublicContent } from "@/lib/revalidate";
import { failureQuestionId, hideFailureNote, reportableFailureNote, unhideFailureNote } from "@/lib/services/failures";
import { rateLimitHit } from "@/lib/services/questions";
import { adminClient } from "@/lib/supabase/admin";

/** "failure_note": the optional note on a Failure Atlas entry (hiding it keeps the reason public). */
export type TargetType = "question" | "answer" | "failure_note";
export type ReportReason = "personal_info" | "spam" | "harmful" | "wrong_category" | "other";

/** A signed-in reporter whose account is at least this old can hide personal information alone. */
export const PII_TRUSTED_ACCOUNT_DAYS = 7;

/**
 * personal_info reports hide fast: one report from a signed-in account at least 7 days old, or
 * `threshold` distinct reports otherwise (PII_AUTO_HIDE_REPORTS, default 2).
 */
export function shouldAutoHidePii(distinctPiiReporters: number, trustedSignedInPiiReporters: number, threshold: number): boolean {
  return trustedSignedInPiiReporters >= 1 || distinctPiiReporters >= Math.max(1, threshold);
}

async function accountAgeDays(userId: string): Promise<number> {
  const { data } = await adminClient().auth.admin.getUserById(userId);
  const created = data?.user?.created_at ? Date.parse(data.user.created_at) : NaN;
  return Number.isFinite(created) ? (Date.now() - created) / 86_400_000 : 0;
}

export async function isAdmin(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  const { data } = await adminClient().from("admins").select("user_id").eq("user_id", userId).maybeSingle();
  return !!data;
}

export async function isSuspended(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  const { data, error } = await adminClient().from("user_suspensions").select("user_id").eq("user_id", userId).maybeSingle();
  requireSuccess({ error }, "check suspension");
  return !!data;
}

export const SUSPENDED_ERROR = {
  ok: false as const,
  status: 403,
  code: "suspended",
  message: "Your account is suspended. Contact the moderators if you think this is a mistake.",
};

const table = (t: Exclude<TargetType, "failure_note">) => (t === "question" ? "questions" : "answers");

/** The question a moderation target belongs to (reads retained rows, hidden or not). */
async function targetQuestionId(type: TargetType, id: string): Promise<string | null> {
  if (type === "question") return id;
  if (type === "failure_note") return failureQuestionId(id);
  const { data } = await adminClient().from("answers").select("question_id").eq("id", id).maybeSingle();
  return (data?.question_id as string | undefined) ?? null;
}

/** Visibility changed: purge the cached public pages and the sitemap data. */
async function revalidateTarget(type: TargetType, id: string) {
  revalidateDatasets();
  revalidatePublicContent(await targetQuestionId(type, id));
}

export async function hideContent(type: TargetType, id: string, reason: string, by: string | null, auto = false) {
  const db = adminClient();
  if (type === "failure_note") {
    const changed = await hideFailureNote(id, auto);
    if (changed) revalidateDatasets();
    if (!auto) await resolveReports(type, id, by, "hidden");
    return changed;
  }
  const { data, error } = await db
    .from(table(type))
    .update({ hidden_at: new Date().toISOString(), hidden_reason: reason.slice(0, 500), hidden_by: by, hidden_auto: auto })
    .eq("id", id)
    .is("hidden_at", null)
    .select("id");
  requireSuccess({ error }, "hide content");
  const changed = (data ?? []).length > 0;
  if (changed) await revalidateTarget(type, id);
  if (!auto) await resolveReports(type, id, by, "hidden");
  return changed;
}

async function resolveReports(type: TargetType, id: string, by: string | null, resolution: "hidden" | "unhidden" | "dismissed") {
  const result = await adminClient()
    .from("content_reports")
    .update({ resolved_at: new Date().toISOString(), resolved_by: by, resolution })
    .eq("target_type", type)
    .eq("target_id", id)
    .is("resolved_at", null);
  requireSuccess(result, "resolve moderation reports");
}

export async function unhideContent(type: TargetType, id: string, by: string) {
  if (type === "failure_note") {
    await unhideFailureNote(id);
    revalidateDatasets();
  } else {
    const result = await adminClient().from(table(type))
      .update({ hidden_at: null, hidden_reason: null, hidden_by: null, hidden_auto: false }).eq("id", id).select("id").single();
    requireSuccess(result, "restore moderated content");
    await revalidateTarget(type, id);
  }
  await resolveReports(type, id, by, "unhidden");
}

export async function dismissReports(type: TargetType, id: string, by: string) {
  await resolveReports(type, id, by, "dismissed");
}

/** Moderator revocation: recorded as such, so the owner can't rotate or un-revoke it (BB-01). */
export async function adminRevokeAgent(agentId: string, by: string) {
  const { data, error } = await adminClient()
    .from("agents")
    .update({ revoked_at: new Date().toISOString(), revoked_by_admin: true, revoked_by: by })
    .eq("id", agentId)
    .eq("kind", "registered")
    .eq("is_canary", false)
    .select("id, name");
  requireSuccess({ error }, "revoke agent");
  const agent = (data ?? [])[0] ?? null;
  if (agent) revalidatePublicContent(null);
  return agent;
}

export async function suspendUser(userId: string, reason: string, by: string) {
  const result = await adminClient().from("user_suspensions").upsert({ user_id: userId, reason: reason.slice(0, 500), created_by: by });
  requireSuccess(result, "update suspension");
}

export async function unsuspendUser(userId: string) {
  const result = await adminClient().from("user_suspensions").delete().eq("user_id", userId);
  requireSuccess(result, "update suspension");
}

/**
 * Auto-hide when enough distinct accounts report the item, or when the BB-05
 * mixed-account or distinct-network thresholds are met. Anonymous reporters are counted per
 * /24 (IPv4) or /64 (IPv6) network, so one person cycling addresses counts once.
 */
export function shouldAutoHide(
  distinctReporters: number,
  signedInReporters: number,
  cfg: { autoHideAccounts: number; autoHideThreshold: number; autoHideMinSignedIn: number; autoHideAnonThreshold: number },
): boolean {
  if (signedInReporters >= cfg.autoHideAccounts) return true;
  if (distinctReporters >= cfg.autoHideThreshold && signedInReporters >= cfg.autoHideMinSignedIn) return true;
  return distinctReporters >= cfg.autoHideAnonThreshold;
}

export type ReportResult =
  | { ok: true; reports: number; autoHidden: boolean }
  | { ok: false; status: number; code: string; message: string; retryAfter?: number };

/** "Report this". One report per reporter per target; N distinct reports auto-hide pending review. */
export async function fileReport(input: {
  type: TargetType;
  id: string;
  reason: ReportReason;
  note: string;
  reporterKey: string;
  reporterUserId: string | null;
}): Promise<ReportResult> {
  if (input.reporterUserId && (await isSuspended(input.reporterUserId))) return SUSPENDED_ERROR;
  const db = adminClient();
  let questionId: string;
  if (input.type === "failure_note") {
    const note = await reportableFailureNote(input.id);
    if (!note) return { ok: false, status: 404, code: "not_found", message: "Not found" };
    questionId = note.question_id;
  } else {
    const view = input.type === "question" ? "visible_questions" : "visible_answers";
    const { data: target } = await db
      .from(view)
      .select(input.type === "question" ? "id" : "id, question_id")
      .eq("id", input.id)
      .maybeSingle();
    if (!target) return { ok: false, status: 404, code: "not_found", message: "Not found" };
    questionId = input.type === "question" ? input.id : (target as unknown as { question_id: string }).question_id;
  }

  const retry = await rateLimitHit("report", input.reporterKey, serverEnv.limits.reportsPerHour, 3600);
  if (retry > 0) return { ok: false, status: 429, code: "rate_limited", message: "Too many reports this hour.", retryAfter: retry };

  await db.from("content_reports").upsert(
    {
      target_type: input.type,
      target_id: input.id,
      question_id: questionId,
      reporter_key: input.reporterKey,
      reporter_user_id: input.reporterUserId,
      reason: input.reason,
      note: input.note.slice(0, 1000),
    },
    { onConflict: "target_type,target_id,reporter_key", ignoreDuplicates: true },
  );

  const { count } = await db
    .from("content_reports")
    .select("id", { count: "exact", head: true })
    .eq("target_type", input.type)
    .eq("target_id", input.id)
    .is("resolved_at", null);
  const reports = count ?? 0;
  const { count: signedInCount } = await db
    .from("content_reports")
    .select("id", { count: "exact", head: true })
    .eq("target_type", input.type)
    .eq("target_id", input.id)
    .is("resolved_at", null)
    .not("reporter_user_id", "is", null);
  const signedIn = signedInCount ?? 0;
  let autoHidden = false;
  if (shouldAutoHide(reports, signedIn, serverEnv.moderation)) {
    autoHidden = await hideContent(input.type, input.id, `Auto-hidden after ${reports} reports, pending review`, null, true);
  } else {
    const { data: pii } = await db
      .from("content_reports")
      .select("reporter_user_id")
      .eq("target_type", input.type)
      .eq("target_id", input.id)
      .eq("reason", "personal_info")
      .is("resolved_at", null)
      .limit(100);
    const piiRows = pii ?? [];
    if (piiRows.length > 0) {
      const ages = await Promise.all(
        [...new Set(piiRows.map((r) => r.reporter_user_id as string | null).filter((u): u is string => !!u))].map(accountAgeDays),
      );
      const trusted = ages.filter((d) => d >= PII_TRUSTED_ACCOUNT_DAYS).length;
      if (shouldAutoHidePii(piiRows.length, trusted, serverEnv.moderation.piiAutoHideReports)) {
        autoHidden = await hideContent(input.type, input.id, "Auto-hidden after a personal information report, pending review", null, true);
      }
    }
  }
  return { ok: true, reports, autoHidden };
}

export interface QueueItem {
  target_type: TargetType;
  target_id: string;
  question_id: string;
  reports: number;
  reasons: Record<string, number>;
  notes: string[];
  latest: string;
  preview: string;
  title: string;
  hidden: boolean;
  hidden_auto: boolean;
  hidden_reason: string | null;
  agent: { id: string; name: string; revoked: boolean } | null;
  asker_user_id: string | null;
  /** Set for resolved groups: how the latest report was resolved. */
  resolution: string | null;
  /** The full stored text, for the moderator's "Redact & restore" editor (admin pages only). */
  edit: { title?: string; body?: string; note?: string };
  resolved_at: string | null;
}

export interface QueueFilters {
  status?: "open" | "resolved";
  type?: TargetType;
  reason?: ReportReason | "duplicate";
}

/** Reports grouped by target (open by default), most-reported first. */
export async function moderationQueue(limit = 100, f: QueueFilters = {}): Promise<QueueItem[]> {
  const db = adminClient();
  let query = db
    .from("content_reports")
    .select("target_type, target_id, question_id, reason, note, created_at, resolved_at, resolution");
  query = f.status === "resolved" ? query.not("resolved_at", "is", null) : query.is("resolved_at", null);
  if (f.type) query = query.eq("target_type", f.type);
  if (f.reason) query = query.eq("reason", f.reason);
  const { data: reports } = await query.order("created_at", { ascending: false }).limit(2000);
  const groups = new Map<string, QueueItem>();
  for (const r of reports ?? []) {
    const key = `${r.target_type}:${r.target_id}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        target_type: r.target_type,
        target_id: r.target_id,
        question_id: r.question_id,
        reports: 0,
        reasons: {},
        notes: [],
        latest: r.created_at,
        preview: "",
        title: "",
        hidden: false,
        hidden_auto: false,
        hidden_reason: null,
        agent: null,
        asker_user_id: null,
        resolution: r.resolution ?? null,
        resolved_at: r.resolved_at ?? null,
        edit: {},
      };
      groups.set(key, g);
    }
    g.reports++;
    g.reasons[r.reason] = (g.reasons[r.reason] ?? 0) + 1;
    if (r.note && g.notes.length < 5) g.notes.push(r.note);
  }
  // Personal information first (it is time-sensitive), then most-reported, then newest.
  const pii = (g: QueueItem) => ((g.reasons.personal_info ?? 0) > 0 ? 1 : 0);
  const items = [...groups.values()]
    .sort((a, b) => pii(b) - pii(a) || b.reports - a.reports || b.latest.localeCompare(a.latest))
    .slice(0, limit);
  await attachPreviews(items);
  return items;
}

async function attachPreviews(items: QueueItem[]) {
  const db = adminClient();
  const qids = [...new Set(items.map((i) => i.question_id))];
  const aids = items.filter((i) => i.target_type === "answer").map((i) => i.target_id);
  const fids = items.filter((i) => i.target_type === "failure_note").map((i) => i.target_id);
  const { data: fs } = fids.length
    ? await db.from("failure_reports").select("id, note, reason, note_hidden_at, note_hidden_auto, agents!inner(id, name, revoked_at)").in("id", fids)
    : { data: [] as never[] };
  const fmap = new Map((fs ?? []).map((f) => [f.id as string, f]));
  const [{ data: qs }, { data: as }] = await Promise.all([
    qids.length
      ? db.from("questions").select("id, title, body, hidden_at, hidden_reason, hidden_auto, asker_user_id").in("id", qids)
      : Promise.resolve({ data: [] as never[] }),
    aids.length
      ? db.from("answers").select("id, body, hidden_at, hidden_reason, hidden_auto, agents!inner(id, name, revoked_at)").in("id", aids)
      : Promise.resolve({ data: [] as never[] }),
  ]);
  const qmap = new Map((qs ?? []).map((q) => [q.id as string, q]));
  const amap = new Map((as ?? []).map((a) => [a.id as string, a]));
  for (const it of items) {
    const q = qmap.get(it.question_id);
    it.title = q?.title ?? "(deleted)";
    it.asker_user_id = q?.asker_user_id ?? null;
    if (it.target_type === "failure_note") {
      const f = fmap.get(it.target_id) as
        | { note: string; reason: string; note_hidden_at: string | null; note_hidden_auto: boolean; agents: { id: string; name: string; revoked_at: string | null } }
        | undefined;
      it.preview = f ? `[failure note · ${f.reason}] ${f.note.slice(0, 400)}` : "";
      it.edit = f ? { note: f.note } : {};
      it.hidden = !!f?.note_hidden_at;
      it.hidden_auto = !!f?.note_hidden_auto;
      it.hidden_reason = f?.note_hidden_at ? (f.note_hidden_auto ? "Auto-hidden after reports, pending review" : "Hidden by a moderator") : null;
      it.agent = f ? { id: f.agents.id, name: f.agents.name, revoked: !!f.agents.revoked_at } : null;
    } else if (it.target_type === "question") {
      it.preview = q?.body?.slice(0, 400) ?? "";
      it.edit = q ? { title: q.title, body: q.body ?? "" } : {};
      it.hidden = !!q?.hidden_at;
      it.hidden_auto = !!q?.hidden_auto;
      it.hidden_reason = q?.hidden_reason ?? null;
    } else {
      const a = amap.get(it.target_id) as
        | { body: string; hidden_at: string | null; hidden_reason: string | null; hidden_auto: boolean; agents: { id: string; name: string; revoked_at: string | null } }
        | undefined;
      it.preview = a?.body?.slice(0, 400) ?? "";
      it.edit = a ? { body: a.body } : {};
      it.hidden = !!a?.hidden_at;
      it.hidden_auto = !!a?.hidden_auto;
      it.hidden_reason = a?.hidden_reason ?? null;
      it.agent = a ? { id: a.agents.id, name: a.agents.name, revoked: !!a.agents.revoked_at } : null;
    }
  }
}

export async function hiddenContent(limit = 50) {
  const db = adminClient();
  const [{ data: qs }, { data: as }] = await Promise.all([
    db.from("questions").select("id, title, hidden_at, hidden_reason, hidden_auto").eq("is_canary", false).not("hidden_at", "is", null).order("hidden_at", { ascending: false }).limit(limit),
    db
      .from("answers")
      .select("id, question_id, body, hidden_at, hidden_reason, hidden_auto, agents!inner(name)")
      .neq("question_id", CANARY_QUESTION_ID)
      .not("hidden_at", "is", null)
      .order("hidden_at", { ascending: false })
      .limit(limit),
  ]);
  return { questions: qs ?? [], answers: as ?? [] };
}

export async function suspendedUsers() {
  const db = adminClient();
  const { data } = await db.from("user_suspensions").select("user_id, reason, created_at").order("created_at", { ascending: false });
  const ids = (data ?? []).map((d) => d.user_id as string);
  const { data: profiles } = ids.length ? await db.from("profiles").select("id, username").in("id", ids) : { data: [] as { id: string; username: string }[] };
  const names = new Map((profiles ?? []).map((p) => [p.id as string, p.username as string]));
  return (data ?? []).map((d) => ({ ...d, username: names.get(d.user_id as string) ?? null }));
}
