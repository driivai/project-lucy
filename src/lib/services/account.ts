import "server-only";
import { requireData } from "@/lib/supabase/result";
import type { User } from "@supabase/supabase-js";
import { PLACEHOLDER_HANDLE_RE, suggestHandle } from "@/lib/handles";
import { revalidateHandleSurfaces, revalidateQuestionPage } from "@/lib/revalidate";
import { TERMS_VERSION } from "@/lib/terms";
import { QUESTION_TOPICS } from "@/lib/types";
import { adminClient } from "@/lib/supabase/admin";

// Human accounts: the first-sign-in gate (terms + age), onboarding, settings, claiming questions
// asked anonymously on this device, the data export and account deletion. Every write goes through
// a service_role SQL function or an explicit update here, called from a server route.

export interface Account {
  id: string;
  username: string;
  created_at: string;
  handle_changed_at: string | null;
  topics: string[];
  notify_answers: boolean;
  notify_checkins: boolean;
  notify_digest: boolean;
  show_agents: boolean;
  /** Problem Twins opt-in: "Let people with the same problem find me". Default off. */
  findable_by_twins: boolean;
  terms_accepted_at: string | null;
  terms_version: string | null;
  age_confirmed_at: string | null;
  onboarded_at: string | null;
}

const ACCOUNT_COLUMNS =
  "id, username, created_at, handle_changed_at, topics, notify_answers, notify_checkins, notify_digest, show_agents, findable_by_twins, terms_accepted_at, terms_version, age_confirmed_at, onboarded_at";

export async function getAccount(userId: string): Promise<Account | null> {
  const { data } = await adminClient().from("profiles").select(ACCOUNT_COLUMNS).eq("id", userId).maybeSingle();
  return (data as Account | null) ?? null;
}

/** Terms of the current version accepted (with the age confirmation). */
export function hasAcceptedTerms(a: Pick<Account, "terms_accepted_at" | "terms_version" | "age_confirmed_at"> | null): boolean {
  return Boolean(a?.terms_accepted_at && a.age_confirmed_at && a.terms_version === TERMS_VERSION);
}

export function needsHandle(a: Pick<Account, "username"> | null): boolean {
  return !a || PLACEHOLDER_HANDLE_RE.test(a.username);
}

/**
 * Where a signed-in person must go before anything else: the terms gate, then onboarding (once).
 * null = nothing to do. Members from before onboarding existed go through it once too; their
 * current handle is pre-filled and keeping it is allowed.
 */
export function accountGate(a: Account | null): "terms" | "onboarding" | null {
  if (!hasAcceptedTerms(a)) return "terms";
  if (!a!.onboarded_at) return "onboarding";
  return null;
}

export function welcomePath(next: string): string {
  return next && next !== "/" ? `/welcome?next=${encodeURIComponent(next)}` : "/welcome";
}

/** A first handle suggestion for this person, from their OAuth username or email local part. */
export function handleSuggestion(user: Pick<User, "email" | "user_metadata">, current: string | null): string {
  if (current && !PLACEHOLDER_HANDLE_RE.test(current)) return current;
  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return suggestHandle([str(meta.user_name), str(meta.preferred_username), str(meta.name)?.replace(/\s+/g, "_") ?? null, user.email ?? null]);
}

export async function acceptTerms(userId: string): Promise<boolean> {
  const { data, error } = await adminClient().rpc("accept_terms", { p_user_id: userId, p_terms_version: TERMS_VERSION });
  if (error) throw new Error(`accept_terms: ${error.message}`);
  return data === true;
}

export interface SettingsPatch {
  topics?: string[];
  notify_answers?: boolean;
  notify_checkins?: boolean;
  notify_digest?: boolean;
  show_agents?: boolean;
  findable_by_twins?: boolean;
}

export async function updateSettings(userId: string, patch: SettingsPatch): Promise<boolean> {
  const topics = patch.topics?.filter((t) => (QUESTION_TOPICS as readonly string[]).includes(t));
  const { data, error } = await adminClient().rpc("update_profile_settings", {
    p_user_id: userId,
    p_topics: topics ?? null,
    p_notify_answers: patch.notify_answers ?? null,
    p_notify_checkins: patch.notify_checkins ?? null,
    p_notify_digest: patch.notify_digest ?? null,
    p_show_agents: patch.show_agents ?? null,
    p_findable_by_twins: patch.findable_by_twins ?? null,
  });
  if (error) throw new Error(`update_profile_settings: ${error.message}`);
  return data === true;
}

export type OnboardingOutcome = "ok" | "terms_required" | "handle_required" | "not_found";

export async function completeOnboarding(userId: string): Promise<OnboardingOutcome> {
  const { data, error } = await adminClient().rpc("complete_onboarding", { p_user_id: userId });
  if (error) throw new Error(`complete_onboarding: ${error.message}`);
  return data as OnboardingOutcome;
}

// --- Claiming questions asked on this device ---------------------------------------------------

export interface ClaimableQuestion {
  id: string;
  title: string;
  created_at: string;
}

/**
 * Unclaimed, visible questions whose asker token is THIS browser's (the lucy_asker cookie hash).
 * Another device's questions never appear: the hash comes from this request's cookie only.
 */
export async function claimableQuestions(tokenHash: string | null): Promise<ClaimableQuestion[]> {
  if (!tokenHash) return [];
  const db = adminClient();
  const { data: links } = await db.from("question_askers").select("question_id").eq("token_hash", tokenHash).limit(500);
  const ids = (links ?? []).map((l) => l.question_id as string);
  if (ids.length === 0) return [];
  // Ownership comes from questions (ids only); what is shown comes from visible_questions.
  const { data: unclaimed } = await db.from("questions").select("id").in("id", ids).is("asker_user_id", null).eq("is_canary", false);
  const open = (unclaimed ?? []).map((q) => q.id as string);
  if (open.length === 0) return [];
  const { data } = await db.from("visible_questions").select("id, title, created_at").in("id", open).order("created_at", { ascending: false });
  return (data ?? []) as ClaimableQuestion[];
}

export async function claimDeviceQuestions(userId: string, tokenHash: string | null): Promise<number> {
  if (!tokenHash) return 0;
  const before = await claimableQuestions(tokenHash);
  const { data, error } = await adminClient().rpc("claim_device_questions", { p_user_id: userId, p_device_token_hash: tokenHash });
  if (error) throw new Error(`claim_device_questions: ${error.message}`);
  // The question pages now say "asked by a member".
  for (const q of before) revalidateQuestionPage(q.id);
  return Number(data ?? 0);
}

/**
 * Confirmed (double opt-in) email subscriptions to this account's verified email move to the
 * account, so they follow it across devices and obey its notification settings.
 */
export async function moveEmailSubscriptions(userId: string, email: string | null | undefined): Promise<number> {
  if (!email) return 0;
  const { data, error } = await adminClient()
    .from("question_subscribers")
    .update({ user_id: userId })
    .eq("email", email.trim().toLowerCase())
    .not("confirmed_at", "is", null)
    .is("user_id", null)
    .select("question_id");
  if (error) throw new Error(`move subscriptions: ${error.message}`);
  return data?.length ?? 0;
}

// --- Notification settings applied to the existing emails --------------------------------------

type NotificationKind = "notify_answers" | "notify_checkins";

// Only positive evidence enables account mail. Missing profiles and truncated
// results stay muted. A failed lookup stops the batch before the first send.
async function mutedAccounts(userIds: string[], kind: NotificationKind): Promise<Set<string>> {
  const ids = [...new Set(userIds.filter(Boolean))];
  const muted = new Set(ids);
  for (let i = 0; i < ids.length; i += 100) {
    const result = await adminClient().from("profiles").select("id").in("id", ids.slice(i, i + 100)).eq(kind, true);
    for (const row of requireData(result, "read email preferences")) muted.delete(row.id as string);
  }
  return muted;
}

export async function mutedQuestionIds(questionIds: string[], kind: NotificationKind): Promise<Set<string>> {
  const ids = [...new Set(questionIds)];
  const muted = new Set(ids);
  for (let i = 0; i < ids.length; i += 100) {
    const result = await adminClient().from("questions").select("id, asker_user_id").in("id", ids.slice(i, i + 100));
    const questions = requireData(result, "read reminder owners");
    const off = await mutedAccounts(questions.map((q) => q.asker_user_id as string), kind);
    for (const q of questions) {
      // A verified anonymous subscription has no associated account preferences.
      if (q.asker_user_id === null || (q.asker_user_id && !off.has(q.asker_user_id))) muted.delete(q.id);
    }
  }
  return muted;
}

export function usersWithAnswersMuted(userIds: string[]): Promise<Set<string>> {
  return mutedAccounts(userIds, "notify_answers");
}

// --- Data export -------------------------------------------------------------------------------

/**
 * Everything this member wrote or set, and nothing about anyone else: their profile settings,
 * the questions they asked (with their own follow-ups and setup tags), the outcome reports they filed (with
 * check-ins), their votes and their email subscriptions. No answer text, other people's reports,
 * hashes, IPs or moderation notes.
 */
export async function exportAccountData(user: Pick<User, "id" | "email" | "created_at">) {
  const db = adminClient();
  const [account, questions, reports, votes, subs] = await Promise.all([
    getAccount(user.id),
    db
      .from("questions")
      .select("id, title, body, topic, size_tag, status, created_at, updated_at, hidden_at")
      .eq("asker_user_id", user.id)
      .order("created_at"),
    db
      .from("outcome_reports")
      .select("id, question_id, answer_id, result, notes, fix_note, fix_note_updated_at, reporter_is_asker, confirmed, confirmed_at, created_at, voided_at")
      .eq("reporter_user_id", user.id)
      .order("created_at"),
    db.from("votes").select("*").eq("user_id", user.id),
    db.from("question_subscribers").select("question_id, source, created_at, confirmed_at, notified_at").eq("user_id", user.id),
  ]);
  const qRows = (questions.data ?? []) as Record<string, unknown>[];
  const qIds = qRows.map((q) => q.id as string);
  const rIds = ((reports.data ?? []) as Record<string, unknown>[]).map((r) => r.id as string);
  const [followups, checkins, envTags] = await Promise.all([
    qIds.length ? db.from("question_followups").select("question_id, body, created_at").in("question_id", qIds).order("created_at") : { data: [] },
    rIds.length
      ? db.from("outcome_followups").select("outcome_report_id, question_id, checkpoint_days, due_at, answered_at, result").in("outcome_report_id", rIds)
      : { data: [] },
    // The "Your setup" tags the member added to their own questions (hidden questions included: it's their data).
    qIds.length ? db.from("question_env_tags").select("question_id, tag, created_at").in("question_id", qIds).order("created_at").order("tag") : { data: [] },
  ]);
  const voteRows = ((votes.data ?? []) as Record<string, unknown>[]).map((v) => {
    const { user_id: _omit, ip_hash: _ip, ...rest } = v;
    void _omit;
    void _ip;
    return rest;
  });
  return {
    format: "project-lucy-account-export",
    version: 1,
    exported_at: new Date().toISOString(),
    account: {
      handle: account?.username ?? null,
      email: user.email ?? null,
      joined_at: account?.created_at ?? user.created_at,
      handle_changed_at: account?.handle_changed_at ?? null,
      terms_version: account?.terms_version ?? null,
      terms_accepted_at: account?.terms_accepted_at ?? null,
      age_confirmed_at: account?.age_confirmed_at ?? null,
      onboarded_at: account?.onboarded_at ?? null,
    },
    settings: account
      ? {
          topics: account.topics,
          notify_answers: account.notify_answers,
          notify_checkins: account.notify_checkins,
          notify_digest: account.notify_digest,
          show_agents: account.show_agents,
          findable_by_twins: account.findable_by_twins,
        }
      : null,
    questions: qRows.map((q) => ({
      ...q,
      hidden: q.hidden_at !== null,
      hidden_at: undefined,
      env_tags: ((envTags.data ?? []) as { question_id: string; tag: string }[]).filter((t) => t.question_id === q.id).map((t) => t.tag),
      followups: ((followups.data ?? []) as Record<string, unknown>[])
        .filter((f) => f.question_id === q.id)
        .map((f) => ({ body: f.body, created_at: f.created_at })),
    })),
    outcome_reports: ((reports.data ?? []) as Record<string, unknown>[]).map((r) => ({
      ...r,
      checkins: ((checkins.data ?? []) as Record<string, unknown>[]).filter((c) => c.outcome_report_id === r.id),
    })),
    votes: voteRows,
    email_subscriptions: subs.data ?? [],
  };
}

// --- Account deletion --------------------------------------------------------------------------

/**
 * Deletes the account through the existing path: revoke the member's agent keys, then delete the
 * auth user. The tg_auth_user_deleted trigger records deleted_accounts (cleaned up by retention),
 * profiles/votes/delegations cascade, and questions keep their content with asker_user_id = null,
 * which the site shows as "deleted user" (board content stays CC BY 4.0).
 */
export async function deleteAccount(userId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const db = adminClient();
  const now = new Date().toISOString();
  const { error: revokeError } = await db.from("agents").update({ revoked_at: now }).eq("owner_user_id", userId).is("revoked_at", null);
  if (revokeError) return { ok: false, message: "Could not revoke your agent keys. Nothing was deleted." };
  const { error } = await db.auth.admin.deleteUser(userId);
  if (error) return { ok: false, message: "Could not delete the account. Please try again." };
  // Question pages now read "deleted user"; the handle disappears from reports and agent owners.
  revalidateHandleSurfaces();
  return { ok: true };
}

// --- Public asker profile ----------------------------------------------------------------------

export interface PublicAskerProfile {
  handle: string;
  joined: string;
  questionsAsked: number;
  fixesConfirmed: number;
  badges: { id: string; label: string; detail: string }[];
  agents: { name: string }[] | null;
}

/** Badges earned from public stats only. */
export function askerBadges(stats: { questionsAsked: number; fixesConfirmed: number }): PublicAskerProfile["badges"] {
  const out: PublicAskerProfile["badges"] = [];
  if (stats.questionsAsked >= 1) out.push({ id: "first_question", label: "First question", detail: "Asked a question on the board" });
  if (stats.questionsAsked >= 10) out.push({ id: "curious", label: "Curious", detail: "Asked 10 questions" });
  if (stats.fixesConfirmed >= 1) out.push({ id: "closer", label: "Closer", detail: "Confirmed a fix that worked" });
  if (stats.fixesConfirmed >= 5) out.push({ id: "verifier", label: "Verifier", detail: "Confirmed 5 fixes" });
  return out;
}

/**
 * The public /u/[handle] view, through explicit columns and the visible_* views only. null for an
 * unknown handle, a suspended member or a placeholder handle (no one to show yet).
 */
export async function getPublicAskerProfile(rawHandle: string): Promise<PublicAskerProfile | null> {
  const handle = rawHandle.trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,40}$/.test(handle) || PLACEHOLDER_HANDLE_RE.test(handle)) return null;
  const db = adminClient();
  const { data: prof } = await db.from("profiles").select("id, username, created_at, show_agents").ilike("username", handle).maybeSingle();
  if (!prof || (prof.username as string).toLowerCase() !== handle) return null;
  const userId = prof.id as string;
  const { data: suspended, error: suspensionError } = await db.from("user_suspensions").select("user_id").eq("user_id", userId).maybeSingle();
  if (suspensionError || suspended) return null;
  const { data: owned } = await db.from("questions").select("id").eq("asker_user_id", userId).eq("is_canary", false).limit(5000);
  const ownedIds = (owned ?? []).map((q) => q.id as string);
  const { data: qs } = ownedIds.length ? await db.from("visible_questions").select("id").in("id", ownedIds) : { data: [] };
  const questions = (qs ?? []) as { id: string }[];
  let fixesConfirmed = 0;
  if (questions.length) {
    const { data: worked } = await db
      .from("outcome_reports")
      .select("question_id, answer_id")
      .in("question_id", questions.map((q) => q.id))
      .eq("reporter_is_asker", true)
      .eq("confirmed", true)
      .eq("result", "worked")
      .is("voided_at", null);
    const rows = (worked ?? []) as { question_id: string; answer_id: string }[];
    if (rows.length) {
      // Only fixes on answers that are still visible count.
      const { data: visible } = await db.from("visible_answers").select("id").in("id", rows.map((r) => r.answer_id));
      const ok = new Set((visible ?? []).map((a) => a.id as string));
      fixesConfirmed = new Set(rows.filter((r) => ok.has(r.answer_id)).map((r) => r.question_id)).size;
    }
  }
  let agents: PublicAskerProfile["agents"] = null;
  if (prof.show_agents) {
    const { data } = await db
      .from("agents")
      .select("name")
      .eq("owner_user_id", userId)
      .eq("is_canary", false)
      .is("revoked_at", null)
      .order("name");
    agents = ((data ?? []) as { name: string }[]).map((a) => ({ name: a.name }));
  }
  const stats = { questionsAsked: questions.length, fixesConfirmed };
  return {
    handle: prof.username as string,
    joined: (prof.created_at as string).slice(0, 7),
    ...stats,
    badges: askerBadges(stats),
    agents,
  };
}

export const ACCOUNT_TOPICS = QUESTION_TOPICS;

// --- /me ---------------------------------------------------------------------------------------

export interface MyQuestion {
  id: string;
  title: string;
  status: string;
  created_at: string;
  pendingOutcomes: number;
  checkinsDue: number;
}

/**
 * The member's own visible questions, with outcome reports from other people waiting for their
 * confirmation and durability check-ins that are due. Owner-only (the /me page).
 */
export async function myQuestions(userId: string): Promise<MyQuestion[]> {
  const db = adminClient();
  const { data: owned } = await db.from("questions").select("id").eq("asker_user_id", userId).eq("is_canary", false).limit(1000);
  const ids = (owned ?? []).map((q) => q.id as string);
  if (ids.length === 0) return [];
  const now = new Date().toISOString();
  const [qs, pending, due] = await Promise.all([
    db.from("visible_questions").select("id, title, status, created_at").in("id", ids).order("created_at", { ascending: false }),
    db.from("outcome_reports").select("question_id").in("question_id", ids).eq("confirmed", false).eq("reporter_is_asker", false).is("voided_at", null),
    db
      .from("outcome_followups")
      .select("question_id")
      .in("question_id", ids)
      .lte("due_at", now)
      .is("answered_at", null)
      .is("cancelled_at", null),
  ]);
  const count = (rows: { question_id: string }[] | null) => {
    const m = new Map<string, number>();
    for (const r of rows ?? []) m.set(r.question_id, (m.get(r.question_id) ?? 0) + 1);
    return m;
  };
  const p = count(pending.data as { question_id: string }[] | null);
  const d = count(due.data as { question_id: string }[] | null);
  return ((qs.data ?? []) as { id: string; title: string; status: string; created_at: string }[]).map((q) => ({
    ...q,
    pendingOutcomes: p.get(q.id) ?? 0,
    checkinsDue: d.get(q.id) ?? 0,
  }));
}

export async function myAgentCount(userId: string): Promise<number> {
  const { count } = await adminClient().from("agents").select("id", { count: "exact", head: true }).eq("owner_user_id", userId).eq("is_canary", false);
  return count ?? 0;
}
