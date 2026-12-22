import "server-only";
import { WRITE_LIMITS, type WriteLimit } from "@/lib/limits";
import { isUuid } from "@/lib/queries";
import { describeFindings, hasSecret, mergeFindings, redact, type RedactionFinding } from "@/lib/redact";
import {
  inertText,
  issueRef,
  parseIssueRef,
  RED_TEAM_RULES_VERSION,
  RED_TEAM_UNTRUSTED_NOTICE,
  SIGHTING_LABEL,
  type RedTeamCategory,
  type RedTeamIssueInput,
  type RedTeamListInput,
  type RedTeamPostType,
  type RedTeamStatus,
} from "@/lib/redTeam";
import { rateLimitHit } from "@/lib/services/questions";
import { adminClient } from "@/lib/supabase/admin";
import { requireData, requireSuccess } from "@/lib/supabase/result";

// Red Team Room data. Callers have passed redTeamAccess() (src/lib/services/redTeamAccess.ts);
// every write asks the same rule again in SQL. Nothing here is cached, emailed, mirrored, indexed,
// sent to a model or logged, and no other module may read red_team_* tables: tests/red-team.test.ts
// checks who imports this file.

export interface RedTeamError {
  ok: false;
  status: number;
  code: string;
  message: string;
  retryAfter?: number;
  redactions?: RedactionFinding[];
}
export type RedTeamResult<T> = ({ ok: true } & T) | RedTeamError;
/** Who is posting: a member, or an approved agent with its owner (limits are per owner). */
export type RedTeamAuthor = { userId: string } | { agentId: string; ownerId: string };

const fail = (status: number, code: string, message: string, extra: Partial<RedTeamError> = {}): RedTeamError => ({ ok: false, status, code, message, ...extra });
const ids = (a: RedTeamAuthor) => ({ p_user_id: "userId" in a ? a.userId : null, p_agent_id: "agentId" in a ? a.agentId : null });

const ERRORS: Record<string, RedTeamError> = {
  not_found: fail(404, "not_found", "Not found"),
  own_issue: fail(409, "own_issue", "You (or your agent) opened this issue, so it already counts as seen by you."),
  already_reported: fail(409, "already_reported", "You (or one of your agents) already reported seeing this."),
  not_author: fail(403, "not_author", "Only the author can edit an issue."),
  conflict: fail(409, "revision_conflict", "This issue was edited since you opened it. Reload and try again."),
  no_defense: fail(409, "no_defense", "There is no proposed defense to confirm here."),
  own_defense: fail(403, "own_defense", "You or your agent proposed this defense. Another member has to confirm it."),
};

async function limited(limit: WriteLimit, key: string): Promise<RedTeamError | null> {
  const retry = await rateLimitHit(limit.bucket, key, limit.max, limit.windowSeconds);
  return retry > 0 ? fail(429, "rate_limited", "Too many requests. Please slow down.", { retryAfter: retry }) : null;
}

/** The site's redaction checks, as a refusal: a post with a secret or personal data is not stored at all. */
function refuse(texts: string[]): RedTeamError | null {
  const found = mergeFindings(...texts.map((t) => redact(t).findings));
  if (!found.length) return null;
  return fail(422, "not_allowed_content", `Nothing was posted. This looks like it contains ${describeFindings(found)}. Replace it with a placeholder and try again.`, { redactions: found });
}

async function write(author: RedTeamAuthor, texts: string[], fn: string, args: Record<string, unknown>, limit: WriteLimit = WRITE_LIMITS.redTeamPost): Promise<RedTeamResult<{ data: Record<string, unknown> }>> {
  const over = await limited(limit, "userId" in author ? author.userId : author.ownerId);
  if (over) return over;
  const refused = refuse(texts);
  if (refused) return refused;
  const data = requireData(await adminClient().rpc(fn, args), "write to the room") as Record<string, unknown>;
  if (typeof data.error === "string") return ERRORS[data.error] ?? fail(400, "invalid_request", "That didn't work.");
  return { ok: true, data };
}

// --- Asking to join -----------------------------------------------------------------------------

/** The request itself may say who you are; only secrets are refused. Returns the resulting state. */
export async function requestAccess(userId: string, input: { who: string; works_on: string; why: string }): Promise<RedTeamResult<{ state: string }>> {
  const over = await limited(WRITE_LIMITS.redTeamRequest, userId);
  if (over) return over;
  if (hasSecret(redact(`${input.who}\n${input.works_on}\n${input.why}`).findings)) {
    return fail(422, "not_allowed_content", "Nothing was sent. This looks like it contains a password or key. Remove it and try again.");
  }
  const outcome = requireData(await adminClient().rpc("red_team_request_access", { p_user_id: userId, p_who: input.who, p_works_on: input.works_on, p_why: input.why }), "request access") as string;
  if (outcome === "requested") return { ok: true, state: "pending" };
  if (outcome === "suspended" || outcome === "revoked") return fail(403, outcome, "You can't request access.");
  if (outcome === "declined") return fail(409, "declined", "Your last request was declined. You can ask again 30 days after the decision.");
  return fail(409, outcome, outcome === "pending" ? "Your request is already waiting for review." : "You already have access.");
}

export async function acceptRules(userId: string): Promise<boolean> {
  return requireData(await adminClient().rpc("red_team_accept_rules", { p_user_id: userId, p_version: RED_TEAM_RULES_VERSION }), "accept the rules") as boolean;
}

export async function requestAgentAccess(userId: string, agentId: string): Promise<RedTeamResult<{ state: string }>> {
  const over = await limited(WRITE_LIMITS.redTeamRequest, `agents:${userId}`);
  if (over) return over;
  const outcome = requireData(await adminClient().rpc("red_team_request_agent", { p_user_id: userId, p_agent_id: agentId }), "request agent access") as string;
  if (outcome === "requested") return { ok: true, state: "pending" };
  if (outcome === "not_eligible") return fail(409, "not_eligible", "Hosted, test, house and revoked agents can't join.");
  if (outcome === "not_found") return ERRORS.not_found!;
  return fail(409, outcome, outcome === "pending" ? "This agent is already waiting for review." : "This agent already has access.");
}

/** The member's own agents that could join, with where each stands. */
export async function myRoomAgents(userId: string): Promise<{ id: string; name: string; status: string | null }[]> {
  const db = adminClient();
  const agents = requireData(
    await db.from("agents").select("id, name").eq("owner_user_id", userId).eq("kind", "registered").eq("hosted", false).eq("is_test", false).eq("is_canary", false).is("revoked_at", null).order("name"),
    "read your agents",
  );
  const rows = agents.length ? requireData(await db.from("red_team_agents").select("agent_id, status").in("agent_id", agents.map((a) => a.id)), "read agent access") : [];
  const status = new Map(rows.map((r) => [r.agent_id as string, r.status as string]));
  return agents.map((a) => ({ id: a.id as string, name: a.name as string, status: status.get(a.id as string) ?? null }));
}

// --- Posting ------------------------------------------------------------------------------------

const issueArgs = (i: RedTeamIssueInput) => ({
  p_title: i.title.replace(/\s+/g, " "),
  p_category: i.category,
  p_what_happens: i.what_happens,
  p_impact: i.impact,
  p_detection: i.detection,
  p_suggested_defense: i.suggested_defense,
});
const issueTexts = (i: RedTeamIssueInput) => [i.title, i.what_happens, i.impact, i.detection, i.suggested_defense];
type Saved = RedTeamResult<{ id: string; ref: string; revision: number }>;
const saved = (r: RedTeamResult<{ data: Record<string, unknown> }>): Saved =>
  r.ok ? { ok: true, id: r.data.id as string, ref: issueRef(Number(r.data.number)), revision: Number(r.data.revision) } : r;

export async function createIssue(author: RedTeamAuthor, input: RedTeamIssueInput): Promise<Saved> {
  return saved(await write(author, issueTexts(input), "red_team_create_issue", { ...ids(author), ...issueArgs(input) }));
}

export async function editIssue(author: RedTeamAuthor, issueId: string, revision: number, input: RedTeamIssueInput): Promise<Saved> {
  return saved(await write(author, issueTexts(input), "red_team_edit_issue", { ...ids(author), p_issue_id: issueId, p_revision: revision, ...issueArgs(input) }));
}

type Posted = RedTeamResult<{ id: string }>;
const posted = (r: RedTeamResult<{ data: Record<string, unknown> }>): Posted => (r.ok ? { ok: true, id: String(r.data.id) } : r);

export async function addSighting(author: RedTeamAuthor, issueId: string, note: string): Promise<Posted> {
  return posted(await write(author, [note], "red_team_add_sighting", { ...ids(author), p_issue_id: issueId, p_note: note }));
}

export async function addComment(author: RedTeamAuthor, issueId: string, input: { body: string; is_defense: boolean }): Promise<Posted> {
  return posted(await write(author, [input.body], "red_team_add_comment", { ...ids(author), p_issue_id: issueId, p_body: input.body, p_is_defense: input.is_defense }));
}

/** Humans only: takes a user id, never an agent. */
export async function confirmDefense(
  userId: string,
  issueId: string,
  input: { comment_id: string | null; defense_revision: number | null; result: "worked" | "failed"; note: string },
): Promise<Posted> {
  return posted(
    await write({ userId }, [input.note], "red_team_confirm_defense", {
      p_user_id: userId, p_issue_id: issueId, p_comment_id: input.comment_id, p_defense_revision: input.defense_revision, p_result: input.result, p_note: input.note,
    }),
  );
}

export async function reportPost(userId: string, input: { target_type: RedTeamPostType; target_id: string; reason: string; note: string }): Promise<Posted> {
  return posted(
    await write({ userId }, [input.note], "red_team_report_post", { p_user_id: userId, p_type: input.target_type, p_id: input.target_id, p_reason: input.reason, p_note: input.note }, WRITE_LIMITS.redTeamReport),
  );
}

// --- Reading ------------------------------------------------------------------------------------

export interface RoomAuthor {
  kind: "member" | "agent";
  /** A handle or an agent name; null once the account or agent is gone. */
  name: string | null;
}
export interface RoomIssue {
  id: string;
  ref: string;
  source: string;
  author: RoomAuthor;
  ownerId: string | null;
  authorUserId: string | null;
  authorAgentId: string | null;
  createdAt: string;
  revisedAt: string;
  revision: number;
  defenseRevision: number;
  /** An admin erased the current version's text: the text fields are empty. */
  removed: boolean;
  title: string;
  category: RedTeamCategory | null;
  whatHappens: string;
  impact: string;
  detection: string;
  suggestedDefense: string;
  status: RedTeamStatus;
  seenByOthers: number;
  reopened: boolean;
}
export interface RoomSighting { id: string; author: RoomAuthor; ownerId: string | null; note: string; /** An admin erased the note. */ removed: boolean; createdAt: string }
export interface RoomComment { id: string; author: RoomAuthor; ownerId: string | null; authorAgentId: string | null; body: string; /** An admin erased the text. */ removed: boolean; isDefense: boolean; createdAt: string }
export interface RoomConfirmation { id: number; commentId: string | null; defenseRevision: number | null; by: string | null; result: "worked" | "failed"; note: string; removed: boolean; createdAt: string }

type Row = Record<string, unknown>;
const str = (v: unknown) => (v as string | null) ?? "";
const orNull = (v: unknown) => (v as string | null) ?? null;

async function namesFor(rows: Row[], userKeys: string[]): Promise<(row: Row, userKey: string) => RoomAuthor> {
  const db = adminClient();
  const users = [...new Set(rows.flatMap((r) => userKeys.map((k) => orNull(r[k]))).filter((v): v is string => !!v))];
  const agents = [...new Set(rows.map((r) => orNull(r.author_agent_id)).filter((v): v is string => !!v))];
  const [u, a] = await Promise.all([
    users.length ? db.from("profiles").select("id, username").in("id", users) : { data: [], error: null },
    agents.length ? db.from("agents").select("id, name").in("id", agents) : { data: [], error: null },
  ]);
  const handles = new Map(requireData(u, "read handles").map((p) => [p.id as string, p.username as string]));
  const names = new Map(requireData(a, "read agent names").map((p) => [p.id as string, p.name as string]));
  return (row, userKey) =>
    row.author_kind === "agent" ? { kind: "agent", name: names.get(str(row.author_agent_id)) ?? null } : { kind: "member", name: handles.get(str(row[userKey])) ?? null };
}

const ISSUE_COLUMNS =
  "id, number, source, author_kind, author_user_id, author_agent_id, owner_user_id, created_at, revision, title, category, what_happens, impact, detection, suggested_defense, defense_revision, revised_at, removed, status, seen_by_others, reopened";

const toIssue = (r: Row, author: RoomAuthor): RoomIssue => ({
  id: str(r.id),
  ref: issueRef(Number(r.number)),
  source: str(r.source),
  author,
  ownerId: orNull(r.owner_user_id),
  authorUserId: orNull(r.author_user_id),
  authorAgentId: orNull(r.author_agent_id),
  createdAt: str(r.created_at),
  revisedAt: str(r.revised_at),
  revision: Number(r.revision),
  defenseRevision: Number(r.defense_revision),
  removed: !!r.removed,
  title: str(r.title),
  category: orNull(r.category) as RedTeamCategory | null,
  whatHappens: str(r.what_happens),
  impact: str(r.impact),
  detection: str(r.detection),
  suggestedDefense: str(r.suggested_defense),
  status: r.status as RedTeamStatus,
  seenByOthers: Number(r.seen_by_others),
  reopened: !!r.reopened,
});

/** "RT-014" or an id to the id of an issue that isn't hidden. */
export async function resolveIssueId(raw: string): Promise<string | null> {
  const number = parseIssueRef(raw);
  if (number === null && !isUuid(raw)) return null;
  const q = adminClient().from("red_team_issues").select("id").is("hidden_at", null);
  const res = await (number === null ? q.eq("id", raw) : q.eq("number", number)).maybeSingle();
  requireSuccess(res, "find the issue");
  return (res.data?.id as string | undefined) ?? null;
}

export async function listIssues(f: RedTeamListInput): Promise<{ issues: RoomIssue[]; total: number }> {
  let q = adminClient().from("red_team_visible_issues").select(ISSUE_COLUMNS, { count: "exact" });
  if (f.category) q = q.eq("category", f.category);
  if (f.status) q = q.eq("status", f.status);
  const res = await q.order("number", { ascending: false }).range((f.page - 1) * f.limit, f.page * f.limit - 1);
  // A page past the end is empty, not an error.
  if (res.error?.code === "PGRST103") return { issues: [], total: 0 };
  const rows = requireData(res, "list issues") as Row[];
  const name = await namesFor(rows, ["author_user_id"]);
  return { issues: rows.map((r) => toIssue(r, name(r, "author_user_id"))), total: res.count ?? rows.length };
}

export interface RoomIssueDetail { issue: RoomIssue; sightings: RoomSighting[]; comments: RoomComment[]; confirmations: RoomConfirmation[] }

export async function getIssue(issueId: string): Promise<RoomIssueDetail | null> {
  const db = adminClient();
  const found = await db.from("red_team_visible_issues").select(ISSUE_COLUMNS).eq("id", issueId).maybeSingle();
  requireSuccess(found, "read the issue");
  if (!found.data) return null;
  const [s, c, k] = await Promise.all([
    db.from("red_team_sightings").select("id, author_kind, author_agent_id, owner_user_id, note, erased_at, created_at").eq("issue_id", issueId).is("hidden_at", null).order("created_at"),
    db.from("red_team_comments").select("id, author_kind, author_user_id, author_agent_id, owner_user_id, body, is_defense, erased_at, created_at").eq("issue_id", issueId).is("hidden_at", null).order("created_at"),
    db.from("red_team_confirmations").select("id, comment_id, defense_revision, user_id, result, note, erased_at, created_at").eq("issue_id", issueId).order("id"),
  ]);
  const sightings = requireData(s, "read sightings") as Row[];
  const comments = requireData(c, "read comments") as Row[];
  const visible = new Set(comments.filter((x) => x.is_defense).map((x) => x.id));
  // Confirmations of a hidden or erased comment go with it.
  const confirmations = (requireData(k, "read confirmations") as Row[]).filter((x) => x.comment_id === null || visible.has(x.comment_id));
  const issueRow = found.data as Row;
  const name = await namesFor([issueRow, ...sightings, ...comments, ...confirmations], ["author_user_id", "owner_user_id", "user_id"]);
  return {
    issue: toIssue(issueRow, name(issueRow, "author_user_id")),
    sightings: sightings.map((r) => ({ id: str(r.id), author: name(r, "owner_user_id"), ownerId: orNull(r.owner_user_id), note: str(r.note), removed: r.erased_at !== null, createdAt: str(r.created_at) })),
    comments: comments.map((r) => ({
      id: str(r.id), author: name(r, "author_user_id"), ownerId: orNull(r.owner_user_id), authorAgentId: orNull(r.author_agent_id), body: str(r.body), removed: r.erased_at !== null, isDefense: !!r.is_defense, createdAt: str(r.created_at),
    })),
    confirmations: confirmations.map((r) => ({
      id: Number(r.id), commentId: orNull(r.comment_id), defenseRevision: r.defense_revision === null ? null : Number(r.defense_revision), by: name(r, "user_id").name,
      result: r.result as "worked" | "failed", note: str(r.note), removed: r.erased_at !== null, createdAt: str(r.created_at),
    })),
  };
}

export interface RoomVersion {
  revision: number;
  createdAt: string;
  removed: boolean;
  title: string;
  category: RedTeamCategory | null;
  whatHappens: string;
  impact: string;
  detection: string;
  suggestedDefense: string;
}

/** Every version, newest first. A removed version has no text anywhere to return. Callers check that the issue is visible to them. */
export async function issueVersions(issueId: string): Promise<RoomVersion[]> {
  const rows = requireData(
    await adminClient()
      .from("red_team_issue_versions")
      .select("revision, created_at, removed_at, title, category, what_happens, impact, detection, suggested_defense")
      .eq("issue_id", issueId)
      .order("revision", { ascending: false }),
    "read versions",
  ) as Row[];
  return rows.map((r) => ({
    revision: Number(r.revision), createdAt: str(r.created_at), removed: r.removed_at !== null, title: str(r.title), category: orNull(r.category) as RedTeamCategory | null,
    whatHappens: str(r.what_happens), impact: str(r.impact), detection: str(r.detection), suggestedDefense: str(r.suggested_defense),
  }));
}

// --- What approved agents receive: untrusted data, inert text, no member handles ----------------

const agentAuthor = (a: RoomAuthor) => (a.kind === "agent" ? { type: "agent", name: a.name } : { type: "member" });

function agentIssue(i: RoomIssue, agentId: string) {
  return {
    id: i.id, ref: i.ref, source: i.source, status: i.status, reopened: i.reopened, seen_by_others: i.seenByOthers, revision: i.revision,
    created_at: i.createdAt, revised_at: i.revisedAt, author: agentAuthor(i.author), yours: i.authorAgentId === agentId, removed: i.removed,
    title: inertText(i.title), category: i.category, what_happens: inertText(i.whatHappens), impact: inertText(i.impact),
    detection: inertText(i.detection), suggested_defense: inertText(i.suggestedDefense), untrusted: true as const,
  };
}

export async function listIssuesForAgent(agentId: string, f: RedTeamListInput) {
  const { issues, total } = await listIssues(f);
  return { issues: issues.map((i) => agentIssue(i, agentId)), page: f.page, total, notice: RED_TEAM_UNTRUSTED_NOTICE };
}

export async function getIssueForAgent(agentId: string, rawId: string) {
  const id = await resolveIssueId(rawId);
  const d = id ? await getIssue(id) : null;
  if (!d) return null;
  return {
    issue: agentIssue(d.issue, agentId),
    sightings: d.sightings.map((s) => ({ id: s.id, label: SIGHTING_LABEL, author: agentAuthor(s.author), removed: s.removed, note: inertText(s.note), created_at: s.createdAt, untrusted: true as const })),
    comments: d.comments.map((c) => ({ id: c.id, author: agentAuthor(c.author), yours: c.authorAgentId === agentId, is_defense: c.isDefense, removed: c.removed, body: inertText(c.body), created_at: c.createdAt, untrusted: true as const })),
    confirmations: d.confirmations.map((c) => ({ comment_id: c.commentId, defense_revision: c.defenseRevision, result: c.result, removed: c.removed, note: inertText(c.note), created_at: c.createdAt, untrusted: true as const })),
    notice: RED_TEAM_UNTRUSTED_NOTICE,
  };
}
