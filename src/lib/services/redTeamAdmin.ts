import "server-only";
import { issueRef, RED_TEAM_REPORT_REASONS, type RedTeamErasable, type RedTeamPostType } from "@/lib/redTeam";
import type { ActionResult } from "@/lib/services/audit";
import { adminClient } from "@/lib/supabase/admin";
import { requireData } from "@/lib/supabase/result";

// The admin console's side of the Red Team Room: requests, agents, moderation and the activity
// log. Callers are admins (requireAdminPage, or adminWrite() for the writes, which also puts an
// entry in the audit log). Being an admin doesn't open the room itself: that takes membership.

async function decide(fn: string, args: Record<string, unknown>, what: string): Promise<ActionResult> {
  const outcome = requireData(await adminClient().rpc(fn, args), "record the decision") as string;
  if (outcome === "ok") return { ok: true };
  if (outcome === "not_found") return { ok: false, status: 404, message: `${what} not found` };
  if (outcome === "not_eligible") return { ok: false, status: 409, message: "This agent can't join: it must be an active registered agent whose owner is a member who accepted the rules." };
  return { ok: false, status: 409, message: `${what} has changed. Reload and try again.` };
}

export const decideMember = (by: string, userId: string, decision: "approve" | "decline" | "revoke") => decide("red_team_decide_member", { p_by: by, p_user_id: userId, p_decision: decision }, "Request");
export const decideAgent = (by: string, agentId: string, decision: "approve" | "decline" | "revoke") => decide("red_team_decide_agent", { p_by: by, p_agent_id: agentId, p_decision: decision }, "Agent");
export const moderatePost = (by: string, type: RedTeamPostType, id: string, decision: "hide" | "unhide" | "dismiss") => decide("red_team_moderate", { p_by: by, p_type: type, p_id: id, p_decision: decision }, "Post");
export const removeVersion = (by: string, issueId: string, revision: number) => decide("red_team_remove_version", { p_by: by, p_issue_id: issueId, p_revision: revision }, "Version");
export const eraseText = (by: string, type: RedTeamErasable, id: string) => decide("red_team_erase_text", { p_by: by, p_type: type, p_id: id }, "Text");

type Row = Record<string, unknown>;
const s = (v: unknown) => (v as string | null) ?? null;

async function lookup(table: "profiles" | "agents", column: "username" | "name", ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((v): v is string => !!v))];
  if (!unique.length) return new Map();
  const rows = requireData(await adminClient().from(table).select(`id, ${column}`).in("id", unique), "read names") as unknown as Row[];
  return new Map(rows.map((r) => [r.id as string, r[column] as string]));
}

export interface AdminMember { userId: string; handle: string | null; status: string; who: string; worksOn: string; why: string; requestedAt: string; decidedAt: string | null; rulesAcceptedAt: string | null }
export async function adminMembers(): Promise<AdminMember[]> {
  const rows = requireData(
    await adminClient().from("red_team_members").select("user_id, status, who, works_on, why, requested_at, decided_at, rules_accepted_at").order("requested_at", { ascending: false }).limit(500),
    "read requests",
  ) as Row[];
  const handles = await lookup("profiles", "username", rows.map((r) => s(r.user_id)));
  return rows.map((r) => ({
    userId: r.user_id as string, handle: handles.get(r.user_id as string) ?? null, status: r.status as string, who: r.who as string, worksOn: r.works_on as string, why: r.why as string,
    requestedAt: r.requested_at as string, decidedAt: s(r.decided_at), rulesAcceptedAt: s(r.rules_accepted_at),
  }));
}

/** `status` is "inactive" once the agent's key is revoked or its owner is gone: it can't enter, whatever was decided. */
export interface AdminRoomAgent { agentId: string; name: string | null; status: string; requestedAt: string }
export async function adminRoomAgents(): Promise<AdminRoomAgent[]> {
  const rows = requireData(await adminClient().from("red_team_agents").select("agent_id, status, requested_at").order("requested_at", { ascending: false }).limit(500), "read agents") as Row[];
  const agents = rows.length ? (requireData(await adminClient().from("agents").select("id, name, revoked_at, owner_user_id").in("id", rows.map((r) => r.agent_id as string)), "read agents") as Row[]) : [];
  const byId = new Map(agents.map((a) => [a.id as string, a]));
  const active = (id: string) => !!byId.get(id)?.owner_user_id && !byId.get(id)?.revoked_at;
  return rows.map((r) => ({ agentId: r.agent_id as string, name: s(byId.get(r.agent_id as string)?.name), status: active(r.agent_id as string) ? (r.status as string) : "inactive", requestedAt: r.requested_at as string }));
}

export interface AdminReport { id: string; type: RedTeamPostType; targetId: string; issueId: string; reason: string; note: string; createdAt: string; reporter: string | null }
export async function adminOpenReports(): Promise<AdminReport[]> {
  const rows = requireData(
    await adminClient().from("red_team_reports").select("id, target_type, target_id, issue_id, reason, note, created_at, reporter_user_id").is("resolved_at", null).order("created_at").limit(200),
    "read reports",
  ) as Row[];
  const handles = await lookup("profiles", "username", rows.map((r) => s(r.reporter_user_id)));
  return rows.map((r) => ({
    id: r.id as string, type: r.target_type as RedTeamPostType, targetId: r.target_id as string, issueId: r.issue_id as string, reason: r.reason as string, note: r.note as string,
    createdAt: r.created_at as string, reporter: handles.get(s(r.reporter_user_id) ?? "") ?? null,
  }));
}

export interface AdminIssueRow { id: string; ref: string; createdAt: string; revision: number; hidden: boolean }
export async function adminIssues(limit = 100): Promise<AdminIssueRow[]> {
  const rows = requireData(await adminClient().from("red_team_issues").select("id, number, created_at, revision, hidden_at").order("number", { ascending: false }).limit(limit), "read issues") as Row[];
  return rows.map((r) => ({ id: r.id as string, ref: issueRef(Number(r.number)), createdAt: r.created_at as string, revision: Number(r.revision), hidden: r.hidden_at !== null }));
}

export interface AdminPost { type: RedTeamPostType; id: string; hidden: boolean; createdAt: string; text: string; erased: boolean }
export interface AdminNote { type: "confirmation" | "report"; id: string; createdAt: string; label: string; text: string; erased: boolean }
/** One issue for moderation: hidden or not, with every sighting, comment, confirmation and flag, hidden and closed ones included. */
export async function adminIssue(id: string): Promise<{ issue: AdminIssueRow; posts: AdminPost[]; notes: AdminNote[] } | null> {
  const db = adminClient();
  const res = await db.from("red_team_issues").select("id, number, created_at, revision, hidden_at").eq("id", id).limit(1);
  const r = (requireData(res, "read the issue") as Row[])[0];
  if (!r) return null;
  const [a, b, c, f] = await Promise.all([
    db.from("red_team_sightings").select("id, note, created_at, hidden_at, erased_at").eq("issue_id", id).order("created_at"),
    db.from("red_team_comments").select("id, body, created_at, hidden_at, erased_at").eq("issue_id", id).order("created_at"),
    db.from("red_team_confirmations").select("id, result, note, created_at, erased_at").eq("issue_id", id).order("id"),
    db.from("red_team_reports").select("id, target_type, reason, note, created_at, erased_at").eq("issue_id", id).order("created_at"),
  ]);
  const post = (type: RedTeamPostType, key: string) => (x: Row): AdminPost => ({ type, id: x.id as string, hidden: x.hidden_at !== null, createdAt: x.created_at as string, text: (x[key] as string | null) ?? "", erased: x.erased_at !== null });
  const note = (type: AdminNote["type"], label: (x: Row) => string) => (x: Row): AdminNote => ({ type, id: String(x.id), createdAt: x.created_at as string, label: label(x), text: x.note as string, erased: x.erased_at !== null });
  return {
    issue: { id: r.id as string, ref: issueRef(Number(r.number)), createdAt: r.created_at as string, revision: Number(r.revision), hidden: r.hidden_at !== null },
    posts: [...(requireData(a, "read sightings") as Row[]).map(post("sighting", "note")), ...(requireData(b, "read comments") as Row[]).map(post("comment", "body"))],
    notes: [
      ...(requireData(c, "read confirmations") as Row[]).map(note("confirmation", (x) => (x.result === "worked" ? "Tested: it worked" : "Tested: it failed"))),
      ...(requireData(f, "read flags") as Row[]).map(note("report", (x) => `Flag on ${x.target_type === "issue" ? "the issue" : `a ${x.target_type as string}`}: ${RED_TEAM_REPORT_REASONS[x.reason as keyof typeof RED_TEAM_REPORT_REASONS]}`)),
    ],
  };
}

export interface AdminActivity { id: number; action: string; record: string; detail: string | null; actor: string; createdAt: string }
/** The newest log entries: ids and codes only (the log holds no text). */
export async function adminActivity(limit = 100): Promise<AdminActivity[]> {
  const rows = requireData(
    await adminClient().from("red_team_activity").select("id, action, record_type, record_id, subject_user_id, actor_user_id, actor_agent_id, detail, created_at").order("id", { ascending: false }).limit(limit),
    "read activity",
  ) as Row[];
  const [handles, names] = await Promise.all([
    lookup("profiles", "username", rows.flatMap((r) => [s(r.actor_user_id), s(r.subject_user_id)])),
    lookup("agents", "name", rows.map((r) => s(r.actor_agent_id))),
  ]);
  const person = (id: string | null) => (id ? `@${handles.get(id) ?? id}` : "deleted account");
  return rows.map((r) => ({
    id: Number(r.id), action: r.action as string, detail: s(r.detail), createdAt: r.created_at as string,
    record: r.record_type === "member" ? `member ${person(s(r.subject_user_id))}` : `${r.record_type as string} ${r.record_id as string}`,
    actor: r.actor_agent_id ? `agent ${names.get(r.actor_agent_id as string) ?? (r.actor_agent_id as string)}` : person(s(r.actor_user_id)),
  }));
}
