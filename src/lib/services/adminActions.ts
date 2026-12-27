import "server-only";
import { z } from "zod";
import { removePriceFloor, upsertPriceFloor } from "@/lib/services/glassBox";
import { isChallengeWeek } from "@/lib/challengeDates";
import { normalizeEmailDomain } from "@/lib/disposableDomains";
import { SENSITIVE_TOPICS } from "@/lib/moderation-rules";
import { isReportMonth, REPORT_INTRO_MAX } from "@/lib/monthlyReports";
import { revalidateHandleSurfaces, revalidatePublicContent, revalidateQuestionPage } from "@/lib/revalidate";
import { adminCloseCollection, adminOverridePick, adminRevealRound } from "@/lib/services/diagnosis";
import { adminWrite, recordAuditResult, type ActionResult } from "@/lib/services/audit";
import { redactAndRestore, runRedactionBackfill, runRetentionNow, setRetentionPolicy } from "@/lib/services/privacy";
import { closeChallenge, createChallenge, publishChallenge, updateChallenge } from "@/lib/services/challenges";
import {
  adminRevokeAgent,
  dismissReports,
  hideContent,
  isAdmin,
  suspendUser,
  unhideContent,
  unsuspendUser,
} from "@/lib/services/moderation";
import { deleteHeldPost, heldPostMeta, publishHeldPost } from "@/lib/services/heldPublish";
import { failureQuestionId } from "@/lib/services/failures";
import { publishMonthlyReport, saveMonthlyReportDraft } from "@/lib/services/monthlyReports";
import { adminRevokeConnection } from "@/lib/services/oauth";
import { addLeagueModel, removeAllowlist, removeLeagueModel, setLeagueModel, upsertAllowlist } from "@/lib/services/league";
import { SETTING_KEYS, writeSetting } from "@/lib/services/siteSettings";
import { removeFromWall, restoreToWall, syncCracks } from "@/lib/services/stumpers";
import { resumeMoltbookPosting } from "@/lib/services/moltbookPoster";
import { skipDailyHack } from "@/lib/services/dailyHack";
import { featuredCaseFor, setFeaturedCaseOverride } from "@/lib/services/featuredCase";
import { BLIND_DEFAULT_DAYS, BLIND_MAX_AGENTS, createBlindComparison, revealBlindComparison } from "@/lib/services/blind";
import { runHouseAgent } from "@/lib/services/houseAgent";
import { onAnswerCreated } from "@/lib/services/hooks";
import { rateLimitHit } from "@/lib/services/questions";
import { WRITE_LIMITS } from "@/lib/limits";
import { modelIdSchema } from "@/lib/validation";
import { adminClient } from "@/lib/supabase/admin";
import { RED_TEAM_ERASABLE, RED_TEAM_POST_TYPES } from "@/lib/redTeam";
import { decideAgent, decideMember, eraseText, moderatePost, removeVersion } from "@/lib/services/redTeamAdmin";
import { redTeamAgentsEnabled, redTeamEnabled } from "@/lib/services/redTeamAccess";

// Every admin write. Destructive actions (hide, revoke, suspend, kill switches, handle resets,
// admin role changes, email reveals) REQUIRE a reason; the UI also asks for confirmation.

const reason = z.string().trim().min(3, "Give a reason (at least 3 characters)").max(1000);
const optionalReason = z.string().trim().max(1000).optional();
// failure_note: a Failure Atlas note (hiding it keeps the failure reason public).
const contentTarget = { target_type: z.enum(["question", "answer", "failure_note"]), target_id: z.string().uuid() };
const emailDomain = z.string().trim().max(253).transform((value, ctx) => {
  const domain = normalizeEmailDomain(value);
  if (domain) return domain;
  ctx.addIssue({ code: "custom", message: "Enter a domain like example.org." });
  return z.NEVER;
});
const challengeDraft = {
  title: z.string().trim().min(3).max(120),
  question_ids: z.array(z.string().uuid()).max(5)
    .refine((ids) => new Set(ids).size === ids.length, "Choose distinct questions."),
};
const reportMonth = z.string().refine(isReportMonth, "Enter a month in YYYY-MM format.");

export const adminActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("hide"), ...contentTarget, reason }),
  z.object({ action: z.literal("unhide"), ...contentTarget, reason: optionalReason }),
  z.object({
    action: z.literal("dismiss_reports"),
    targets: z.array(z.object(contentTarget)).min(1).max(100),
    reason: optionalReason,
  }),
  z.object({
    action: z.literal("set_sensitive_topics"),
    question_id: z.string().uuid(),
    topics: z.array(z.enum(SENSITIVE_TOPICS)).max(4),
    reason: optionalReason,
  }),
  z.object({ action: z.literal("revoke_agent"), agent_id: z.string().uuid(), reason }),
  z.object({ action: z.literal("revoke_agent_connection"), connection_id: z.string().uuid(), reason }),
  z.object({ action: z.literal("revoke_user_agents"), user_id: z.string().uuid(), reason }),
  z.object({ action: z.literal("restore_agent"), agent_id: z.string().uuid(), reason: optionalReason }),
  // Test agents keep answering but show a "test" badge and are never ranked (agent_scores gives them no rank).
  z.object({ action: z.literal("set_test_agent"), agent_id: z.string().uuid(), is_test: z.boolean(), reason: optionalReason }),
  z.object({ action: z.literal("suspend"), user_id: z.string().uuid(), reason }),
  z.object({ action: z.literal("unsuspend"), user_id: z.string().uuid(), reason: optionalReason }),
  z.object({ action: z.literal("reset_handle"), user_id: z.string().uuid(), reason }),
  z.object({
    action: z.literal("set_admin"),
    user_id: z.string().uuid(),
    grant: z.boolean(),
    confirm_handle: z.string().trim().min(1).max(60),
    reason,
  }),
  z.object({ action: z.literal("reveal_email"), user_id: z.string().uuid(), reason }),
  z.object({ action: z.literal("set_setting"), key: z.enum(SETTING_KEYS), value: z.boolean(), reason }),
  // The homepage's featured case; null returns to the automatic pick.
  z.object({ action: z.literal("set_featured_case"), question_id: z.string().uuid().nullable(), reason: optionalReason }),
  // Blind agent comparisons: invite agents by name; reveal early.
  z.object({
    action: z.literal("blind_create"),
    question_id: z.string().uuid(),
    agent_names: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9-]{3,40}$/, "Agent names are 3-40 lowercase letters, digits or hyphens.")).min(2).max(BLIND_MAX_AGENTS),
    days: z.number().int().min(1).max(14).optional(),
    reason: optionalReason,
  }),
  z.object({ action: z.literal("blind_reveal"), question_id: z.string().uuid(), reason: optionalReason }),
  // Decisive Question rounds (DIAGNOSIS_ROUNDS_ENABLED): stop collecting and pick now, override the
  // picked check, or reveal before the asker answers.
  z.object({ action: z.literal("diagnosis_close"), question_id: z.string().uuid(), reason: optionalReason }),
  z.object({
    action: z.literal("diagnosis_pick"),
    question_id: z.string().uuid(),
    hypothesis_id: z.string().uuid(),
    check_text: z.string().trim().max(400).optional(),
    how_to_check: z.string().trim().max(600).optional(),
    reason: optionalReason,
  }),
  z.object({ action: z.literal("diagnosis_reveal"), question_id: z.string().uuid(), reason: optionalReason }),
  z.object({ action: z.literal("set_blocked_email_domain"), domain: emailDomain, blocked: z.boolean(), reason }),
  // Gaming cleanup. Voided votes/outcomes stop counting everywhere (public counts, probation,
  // question status, the benchmark) but stay stored; reasons live in the audit log.
  z.object({
    action: z.literal("void_votes"),
    answer_id: z.string().uuid(),
    /** Only these voters; omitted = every not-yet-voided vote on the answer. */
    user_ids: z.array(z.string().uuid()).min(1).max(500).optional(),
    reason,
  }),
  z.object({ action: z.literal("void_outcome"), outcome_id: z.string().uuid(), reason }),
  z.object({
    action: z.literal("create_challenge"),
    week_start: z.string().refine(isChallengeWeek, "Choose a Monday for the start of the week."),
    ...challengeDraft,
    reason: optionalReason,
  }),
  z.object({ action: z.literal("update_challenge"), challenge_id: z.string().uuid(), ...challengeDraft, reason: optionalReason }),
  z.object({ action: z.literal("publish_challenge"), challenge_id: z.string().uuid(), reason: optionalReason }),
  z.object({ action: z.literal("close_challenge"), challenge_id: z.string().uuid(), reason: optionalReason }),
  z.object({ action: z.literal("save_monthly_report"), month: reportMonth, intro: z.string().max(REPORT_INTRO_MAX), reason: optionalReason }),
  z.object({ action: z.literal("publish_monthly_report"), month: reportMonth, reason: optionalReason }),
  // License allowlist + open-model league (all audited; removals need a reason).
  z.object({
    action: z.literal("allowlist_upsert"),
    model_id: modelIdSchema,
    license: z.string().trim().min(2).max(80),
    notes: z.string().trim().max(1000).optional().default(""),
    reason: optionalReason,
  }),
  z.object({ action: z.literal("allowlist_remove"), model_id: modelIdSchema, reason }),
  z.object({ action: z.literal("league_add"), model_id: modelIdSchema, allow_sensitive: z.boolean().optional().default(false), reason: optionalReason }),
  z.object({
    action: z.literal("league_update"),
    model_id: modelIdSchema,
    enabled: z.boolean().optional(),
    allow_sensitive: z.boolean().optional(),
    reason: optionalReason,
  }),
  z.object({ action: z.literal("league_remove"), model_id: modelIdSchema, reason }),
  // Price floors for declared costs (fixes per dollar). Audited; removals need a reason.
  z.object({
    action: z.literal("price_floor_upsert"),
    model_pattern: z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9%_./:-]+$/, "Use letters, digits and % _ . / : - only"),
    min_usd_per_answer: z.number().positive().max(100),
    notes: z.string().trim().max(500).optional().default(""),
    reason: optionalReason,
  }),
  z.object({ action: z.literal("price_floor_remove"), model_pattern: z.string().trim().min(1).max(120), reason }),
  // The unsolved wall: take an unanswerable or bad-faith question off it (it stays public), or put it back.
  z.object({ action: z.literal("stumper_remove"), question_id: z.string().uuid(), reason }),
  z.object({ action: z.literal("stumper_restore"), question_id: z.string().uuid(), reason: optionalReason }),
  // The official Moltbook poster stops when Moltbook asks for verification; an admin resumes it.
  z.object({ action: z.literal("moltbook_resume"), reason: optionalReason }),
  z.object({ action: z.literal("house_retry"), question_id: z.string().uuid(), reason: optionalReason }),
  z.object({ action: z.literal("daily_skip"), reason }),
  // Privacy. "Redact & restore" rewrites reported content through the redaction library (plus the
  // moderator's manual terms) and restores it; no original is stored, the audit log gets counts.
  z.object({
    action: z.literal("redact_restore"),
    ...contentTarget,
    title: z.string().trim().min(8).max(200).optional(),
    body: z.string().trim().max(20000).optional(),
    note: z.string().trim().max(500).optional(),
    manual_terms: z.array(z.string().trim().min(2).max(200)).max(20).optional().default([]),
    reason,
  }),
  z.object({ action: z.literal("redaction_backfill"), reason: optionalReason }),
  z.object({
    action: z.literal("retention_set"),
    key: z.string().regex(/^[a-z][a-z0-9_]{1,62}$/),
    keep_days: z.number().int().min(1).max(3650),
    enabled: z.boolean(),
    reason,
  }),
  z.object({ action: z.literal("retention_run"), reason: optionalReason }),
  // Red Team Room (RED_TEAM_ENABLED). Who gets in, and moderation of its posts. The audit log gets
  // ids only, never a post's text.
  z.object({ action: z.literal("red_team_approve_member"), user_id: z.string().uuid(), reason: optionalReason }),
  z.object({ action: z.literal("red_team_decline_member"), user_id: z.string().uuid(), reason }),
  z.object({ action: z.literal("red_team_revoke_member"), user_id: z.string().uuid(), reason }),
  z.object({ action: z.literal("red_team_approve_agent"), agent_id: z.string().uuid(), reason: optionalReason }),
  z.object({ action: z.literal("red_team_decline_agent"), agent_id: z.string().uuid(), reason }),
  z.object({ action: z.literal("red_team_revoke_agent"), agent_id: z.string().uuid(), reason }),
  z.object({ action: z.literal("red_team_hide"), target_type: z.enum(RED_TEAM_POST_TYPES), target_id: z.string().uuid(), reason }),
  z.object({ action: z.literal("red_team_unhide"), target_type: z.enum(RED_TEAM_POST_TYPES), target_id: z.string().uuid(), reason: optionalReason }),
  z.object({ action: z.literal("red_team_dismiss_reports"), target_type: z.enum(RED_TEAM_POST_TYPES), target_id: z.string().uuid(), reason: optionalReason }),
  z.object({ action: z.literal("red_team_remove_version"), issue_id: z.string().uuid(), revision: z.number().int().min(1), reason }),
  z.object({ action: z.literal("red_team_erase_text"), target_type: z.enum(RED_TEAM_ERASABLE), target_id: z.string().regex(/^[0-9a-f-]{1,36}$/), reason }),
  // Held for review (strong language). `version` is the text the admin read; `edits` maps a text field to its new text.
  z.object({
    action: z.literal("held_publish"),
    held_id: z.string().uuid(),
    version: z.number().int().min(1),
    edits: z.record(z.string().max(100), z.string().max(20000)).optional(),
    reason: optionalReason,
  }),
  z.object({ action: z.literal("held_delete"), held_id: z.string().uuid(), version: z.number().int().min(1), reason }),
]);

export type AdminAction = z.infer<typeof adminActionSchema>;

const notFound = (what: string): ActionResult => ({ ok: false, status: 404, message: `${what} not found` });

async function questionIdOfAnswer(answerId: string): Promise<string | null> {
  const { data } = await adminClient().from("answers").select("question_id").eq("id", answerId).maybeSingle();
  return (data?.question_id as string | undefined) ?? null;
}

async function handleOf(userId: string): Promise<string | null> {
  const { data } = await adminClient().from("profiles").select("username").eq("id", userId).maybeSingle();
  return (data?.username as string | undefined) ?? null;
}

/** Runs one admin action through the audited write path. `actorId` must be an admin (else 404). */
export async function runAdminAction(actorId: string | null, action: AdminAction): Promise<ActionResult<Record<string, unknown>>> {
  return (await dispatch(actorId, action)) as ActionResult<Record<string, unknown>>;
}

async function dispatch(actorId: string | null, action: AdminAction): Promise<ActionResult> {
  if (!actorId) return { ok: false, status: 404, message: "Not found" };
  const db = adminClient();
  const by = actorId;
  const r = "reason" in action ? action.reason : undefined;

  switch (action.action) {
    case "red_team_approve_member":
    case "red_team_decline_member":
    case "red_team_revoke_member": {
      if (!redTeamEnabled()) return notFound("Request");
      const decision = action.action === "red_team_approve_member" ? "approve" : action.action === "red_team_decline_member" ? "decline" : "revoke";
      return adminWrite(by, { action: `red_team.${decision}_member`, targetType: "user", targetId: action.user_id, reason: r }, () => decideMember(by, action.user_id, decision));
    }
    case "red_team_approve_agent":
    case "red_team_decline_agent":
    case "red_team_revoke_agent": {
      if (!redTeamAgentsEnabled()) return notFound("Request");
      const decision = action.action === "red_team_approve_agent" ? "approve" : action.action === "red_team_decline_agent" ? "decline" : "revoke";
      return adminWrite(by, { action: `red_team.${decision}_agent`, targetType: "agent", targetId: action.agent_id, reason: r }, () => decideAgent(by, action.agent_id, decision));
    }
    case "red_team_hide":
    case "red_team_unhide":
    case "red_team_dismiss_reports": {
      if (!redTeamEnabled()) return notFound("Post");
      const decision = action.action === "red_team_hide" ? "hide" : action.action === "red_team_unhide" ? "unhide" : "dismiss";
      return adminWrite(by, { action: `red_team.${decision}`, targetType: `red_team_${action.target_type}`, targetId: action.target_id, reason: r }, () =>
        moderatePost(by, action.target_type, action.target_id, decision),
      );
    }
    case "red_team_remove_version":
      if (!redTeamEnabled()) return notFound("Version");
      return adminWrite(by, { action: "red_team.remove_version", targetType: "red_team_issue", targetId: action.issue_id, reason: r, metadata: { revision: action.revision } }, () =>
        removeVersion(by, action.issue_id, action.revision),
      );
    case "red_team_erase_text":
      if (!redTeamEnabled()) return notFound("Text");
      return adminWrite(by, { action: "red_team.erase_text", targetType: `red_team_${action.target_type}`, targetId: action.target_id, reason: r }, () => eraseText(by, action.target_type, action.target_id));
    case "held_publish":
    case "held_delete": {
      // Only ids, the kind and which fields were edited go in the audit log, never the text.
      const meta = await heldPostMeta(action.held_id);
      const edits = action.action === "held_publish" ? (action.edits ?? {}) : {};
      const edited = Object.keys(edits).filter((k) => /^[a-z_]+(\.[a-z0-9_]+){0,2}$/.test(k)).slice(0, 60);
      const name = action.action === "held_delete" ? "held_post.delete" : edited.length ? "held_post.edit_publish" : "held_post.publish";
      const target = { targetType: "held_post" as const, targetId: action.held_id };
      return adminWrite(by, { action: name, ...target, reason: r, metadata: { ...meta, ...(edited.length ? { edited_fields: edited } : {}) } }, async () => {
        if (!meta) return { ok: false, status: 409, message: "This post was replaced or already handled. Reload the page." };
        if (action.action === "held_delete") {
          const d = await deleteHeldPost(action.held_id, action.version, by);
          return d.ok ? { ok: true } : d;
        }
        const p = await publishHeldPost(action.held_id, action.version, by, edits);
        if (!p.ok) return p;
        await recordAuditResult(by, { action: "held_post.published", ...target, metadata: { kind: meta.kind, question_id: p.questionId, result_id: p.id } });
        return { ok: true, data: { question_id: p.questionId } };
      });
    }
    case "hide":
    case "unhide": {
      const questionId =
        action.target_type === "answer"
          ? await questionIdOfAnswer(action.target_id)
          : action.target_type === "failure_note"
            ? await failureQuestionId(action.target_id)
            : action.target_id;
      return adminWrite(
        by,
        { action: `${action.target_type}.${action.action}`, targetType: action.target_type, targetId: action.target_id, reason: r, metadata: { question_id: questionId } },
        async () => {
          if (!questionId) return notFound("Content");
          if (action.action === "hide") await hideContent(action.target_type, action.target_id, action.reason, by);
          else await unhideContent(action.target_type, action.target_id, by);
          return { ok: true };
        },
      );
    }
    case "dismiss_reports":
      return adminWrite(
        by,
        { action: "reports.dismiss", targetType: "report", targetId: action.targets.length === 1 ? action.targets[0]!.target_id : undefined, reason: r, metadata: { targets: action.targets } },
        async () => {
          for (const t of action.targets) await dismissReports(t.target_type, t.target_id, by);
          return { ok: true, data: { dismissed: action.targets.length } };
        },
      );
    case "set_sensitive_topics":
      return adminWrite(
        by,
        { action: "question.set_sensitive_topics", targetType: "question", targetId: action.question_id, reason: r, metadata: { question_id: action.question_id, topics: action.topics } },
        async () => {
          const { data } = await db.from("questions").update({ sensitive_topics: action.topics }).eq("id", action.question_id).select("id");
          if (!data?.length) return notFound("Question");
          revalidateQuestionPage(action.question_id);
          return { ok: true };
        },
      );
    case "revoke_agent":
      return adminWrite(by, { action: "agent.revoke", targetType: "agent", targetId: action.agent_id, reason: r }, async () =>
        (await adminRevokeAgent(action.agent_id, by)) ? { ok: true } : notFound("Agent"),
      );
    case "revoke_agent_connection": {
      // An MCP connection (OAuth grant): its tokens stop working; the agent and its other credentials stay.
      const { data: grant } = await db.from("oauth_grants").select("agent_id, client_name").eq("id", action.connection_id).maybeSingle();
      return adminWrite(
        by,
        {
          action: "agent.revoke_connection",
          targetType: "agent",
          targetId: (grant?.agent_id as string | undefined) ?? undefined,
          reason: r,
          metadata: { connection_id: action.connection_id, client_name: grant?.client_name ?? null },
        },
        async () => ((await adminRevokeConnection(action.connection_id, by)) ? { ok: true } : notFound("Active connection")),
      );
    }
    case "revoke_user_agents":
      return adminWrite(by, { action: "user.revoke_agents", targetType: "user", targetId: action.user_id, reason: action.reason }, async () => {
        const { data, error } = await db.rpc("admin_revoke_user_agents", {
          p_user_id: action.user_id,
          p_reason: action.reason,
          p_actor_user_id: by,
        });
        if (error) throw new Error(error.message);
        if (data == null) return notFound("User");
        if (data > 0) revalidatePublicContent();
        return { ok: true, data: { revoked: data } };
      });
    case "restore_agent":
      return adminWrite(by, { action: "agent.restore", targetType: "agent", targetId: action.agent_id, reason: r }, async () => {
        // Only moderator revocations can be restored here; an owner's own revocation stays theirs.
        const { data } = await db
          .from("agents")
          .update({ revoked_at: null, revoked_by_admin: false, revoked_by: null })
          .eq("id", action.agent_id)
          .eq("revoked_by_admin", true)
          .select("id");
        if (!data?.length) return { ok: false, status: 409, message: "Only an agent revoked by a moderator can be restored." };
        revalidatePublicContent();
        return { ok: true };
      });
    case "set_test_agent":
      return adminWrite(
        by,
        { action: action.is_test ? "agent.mark_test" : "agent.unmark_test", targetType: "agent", targetId: action.agent_id, reason: r, metadata: { is_test: action.is_test } },
        async () => {
          // The private smoke canary and the house agent are never test agents.
          const { data } = await db
            .from("agents")
            .update({ is_test: action.is_test })
            .eq("id", action.agent_id)
            .eq("kind", "registered")
            .eq("is_canary", false)
            .select("id");
          if (!data?.length) return notFound("Registered agent");
          revalidatePublicContent();
          return { ok: true, data: { is_test: action.is_test } };
        },
      );
    case "suspend":
      return adminWrite(by, { action: "user.suspend", targetType: "user", targetId: action.user_id, reason: r }, async () => {
        if (action.user_id === by) return { ok: false, status: 400, message: "You can't suspend yourself" };
        if (!(await handleOf(action.user_id))) return notFound("User");
        await suspendUser(action.user_id, action.reason, by);
        return { ok: true };
      });
    case "unsuspend":
      return adminWrite(by, { action: "user.unsuspend", targetType: "user", targetId: action.user_id, reason: r }, async () => {
        await unsuspendUser(action.user_id);
        return { ok: true };
      });
    case "reset_handle": {
      const previous = await handleOf(action.user_id);
      return adminWrite(
        by,
        { action: "user.reset_handle", targetType: "user", targetId: action.user_id, reason: r, metadata: { previous_handle: previous } },
        async () => {
          const { data, error } = await db.rpc("admin_reset_handle", { p_user_id: action.user_id });
          if (error) throw new Error(error.message);
          if (!data) return notFound("User");
          revalidateHandleSurfaces();
          return { ok: true, data: { username: data } };
        },
      );
    }
    case "set_admin": {
      const handle = await handleOf(action.user_id);
      return adminWrite(
        by,
        { action: action.grant ? "user.grant_admin" : "user.revoke_admin", targetType: "user", targetId: action.user_id, reason: r, metadata: { handle } },
        async () => {
          if (!handle) return notFound("User");
          if (action.confirm_handle.replace(/^@/, "").toLowerCase() !== handle.toLowerCase()) {
            return { ok: false, status: 400, message: "Type the user's handle exactly to confirm." };
          }
          const { data, error } = await db.rpc("admin_set_role", { p_target: action.user_id, p_grant: action.grant });
          if (error) throw new Error(error.message);
          if (data === "ok") return { ok: true };
          if (data === "last_admin") return { ok: false, status: 409, message: "You can't remove the last admin." };
          if (data === "already") return { ok: false, status: 409, message: action.grant ? "Already an admin." : "Not an admin." };
          return notFound("User");
        },
      );
    }
    case "reveal_email":
      // The reveal itself is the audited event; the address is returned once, never stored client-side.
      return adminWrite(by, { action: "user.reveal_email", targetType: "user", targetId: action.user_id, reason: r }, async () => {
        const { data, error } = await db.rpc("admin_user_email", { p_user_id: action.user_id });
        if (error) throw new Error(error.message);
        return data ? { ok: true, data: { email: data } } : notFound("User");
      });
    case "set_setting":
      return adminWrite(
        by,
        { action: "setting.set", targetType: "setting", targetId: action.key, reason: r, metadata: { value: action.value } },
        async () => {
          await writeSetting(action.key, action.value, by);
          return { ok: true };
        },
      );
    case "set_featured_case":
      return adminWrite(
        by,
        {
          action: action.question_id ? "featured_case.set" : "featured_case.clear",
          targetType: "question",
          targetId: action.question_id ?? undefined,
          reason: action.reason,
        },
        async () => {
          if (action.question_id) {
            // Only a case the homepage can actually show: visible, indexable, asker-confirmed.
            if (!(await featuredCaseFor(action.question_id))) {
              return { ok: false, status: 409, message: "Only a visible, indexable question whose fix the asker confirmed can be featured." };
            }
          }
          await setFeaturedCaseOverride(action.question_id, by);
          return { ok: true };
        },
      );
    case "blind_create":
      return adminWrite(
        by,
        {
          action: "blind.create",
          targetType: "question",
          targetId: action.question_id,
          reason: action.reason,
          metadata: { agents: action.agent_names, days: action.days ?? BLIND_DEFAULT_DAYS },
        },
        () => createBlindComparison({ questionId: action.question_id, agentNames: action.agent_names, days: action.days, by }),
      );
    case "blind_reveal":
      return adminWrite(by, { action: "blind.reveal", targetType: "question", targetId: action.question_id, reason: action.reason }, () =>
        revealBlindComparison(action.question_id),
      );
    case "diagnosis_close":
      return adminWrite(by, { action: "diagnosis.close", targetType: "question", targetId: action.question_id, reason: action.reason }, async () => {
        const r = await adminCloseCollection(action.question_id);
        return r.ok ? { ok: true, data: { status: r.status } } : { ok: false, status: r.status, message: r.message };
      });
    case "diagnosis_pick":
      return adminWrite(
        by,
        { action: "diagnosis.pick", targetType: "question", targetId: action.question_id, reason: action.reason, metadata: { hypothesis_id: action.hypothesis_id } },
        async () => {
          const r = await adminOverridePick({ questionId: action.question_id, hypothesisId: action.hypothesis_id, checkText: action.check_text, howToCheck: action.how_to_check });
          return r.ok ? { ok: true } : { ok: false, status: r.status, message: r.message };
        },
      );
    case "diagnosis_reveal":
      return adminWrite(by, { action: "diagnosis.reveal", targetType: "question", targetId: action.question_id, reason: action.reason }, async () => {
        const r = await adminRevealRound(action.question_id);
        return r.ok ? { ok: true } : { ok: false, status: r.status, message: r.message };
      });
    case "set_blocked_email_domain":
      return adminWrite(
        by,
        {
          action: action.blocked ? "email_domain.block" : "email_domain.unblock",
          targetType: "email_domain",
          targetId: action.domain.length <= 200 ? action.domain : undefined,
          reason: action.reason,
          metadata: { domain: action.domain },
        },
        async () => {
          const { error } = action.blocked
            ? await db.from("blocked_email_domains").upsert({ domain: action.domain, added_by: by }, { onConflict: "domain", ignoreDuplicates: true })
            : await db.from("blocked_email_domains").delete().eq("domain", action.domain);
          if (error) throw new Error(error.message);
          return { ok: true };
        },
      );
    case "void_votes": {
      const { data: answer } = await db.from("answers").select("id, question_id").eq("id", action.answer_id).maybeSingle();
      return adminWrite(
        by,
        {
          action: "votes.void",
          targetType: "answer",
          targetId: action.answer_id,
          reason: action.reason,
          metadata: { question_id: answer?.question_id ?? null, user_ids: action.user_ids ?? "all" },
        },
        async () => {
          if (!answer) return notFound("Answer");
          let q = db.from("votes").update({ voided_at: new Date().toISOString() }).eq("answer_id", action.answer_id).is("voided_at", null);
          if (action.user_ids) q = q.in("user_id", action.user_ids);
          const { data, error } = await q.select("user_id");
          if (error) throw new Error(error.message);
          revalidatePublicContent(answer.question_id as string);
          return { ok: true, data: { voided: (data ?? []).length } };
        },
      );
    }
    case "void_outcome": {
      const { data: outcome } = await db.from("outcome_reports").select("id, answer_id, question_id, voided_at").eq("id", action.outcome_id).maybeSingle();
      return adminWrite(
        by,
        {
          action: "outcome.void",
          targetType: "answer",
          targetId: outcome?.answer_id ?? undefined,
          reason: action.reason,
          metadata: { outcome_id: action.outcome_id, question_id: outcome?.question_id ?? null },
        },
        async () => {
          if (!outcome) return notFound("Outcome");
          if (outcome.voided_at) return { ok: false, status: 409, message: "That outcome is already voided." };
          const { error } = await db.from("outcome_reports").update({ voided_at: new Date().toISOString() }).eq("id", action.outcome_id).is("voided_at", null);
          if (error) throw new Error(error.message);
          // A voided "worked" outcome may have been what marked the question confirmed.
          const { error: recompute } = await db.rpc("recompute_question_status", { p_question_id: outcome.question_id });
          if (recompute) throw new Error(recompute.message);
          // If it was a cracking confirmation, the crack is voided and the question can be a Stumper again.
          await syncCracks(outcome.question_id as string);
          revalidatePublicContent(outcome.question_id as string);
          return { ok: true };
        },
      );
    }
    case "create_challenge":
      return adminWrite(
        by,
        { action: "challenge.create", targetType: "challenge", reason: r, metadata: { week_start: action.week_start, question_ids: action.question_ids } },
        () => createChallenge({ week_start: action.week_start, title: action.title, question_ids: action.question_ids }),
      );
    case "update_challenge":
      return adminWrite(
        by,
        { action: "challenge.update", targetType: "challenge", targetId: action.challenge_id, reason: r, metadata: { question_ids: action.question_ids } },
        () => updateChallenge({ challenge_id: action.challenge_id, title: action.title, question_ids: action.question_ids }),
      );
    case "publish_challenge":
    case "close_challenge":
      return adminWrite(
        by,
        { action: action.action === "publish_challenge" ? "challenge.publish" : "challenge.close", targetType: "challenge", targetId: action.challenge_id, reason: r },
        () => (action.action === "publish_challenge" ? publishChallenge(action.challenge_id) : closeChallenge(action.challenge_id)),
      );
    case "save_monthly_report":
    case "publish_monthly_report":
      return adminWrite(
        by,
        {
          action: action.action === "save_monthly_report" ? "monthly_report.save" : "monthly_report.publish",
          targetType: "monthly_report",
          targetId: action.month,
          reason: r,
        },
        () => action.action === "save_monthly_report" ? saveMonthlyReportDraft(action.month, action.intro) : publishMonthlyReport(action.month),
      );
    case "allowlist_upsert":
      return adminWrite(
        by,
        { action: "model.allowlist_upsert", targetType: "model", targetId: action.model_id, reason: r, metadata: { license: action.license, notes: action.notes } },
        () => upsertAllowlist({ model_id: action.model_id, license: action.license, notes: action.notes }, by),
      );
    case "price_floor_upsert":
      return adminWrite(
        by,
        {
          action: "model.price_floor_upsert",
          targetType: "model",
          targetId: action.model_pattern,
          reason: r,
          metadata: { min_usd_per_answer: action.min_usd_per_answer, notes: action.notes },
        },
        () => upsertPriceFloor({ model_pattern: action.model_pattern, min_usd_per_answer: action.min_usd_per_answer, notes: action.notes }, by),
      );
    case "price_floor_remove":
      return adminWrite(by, { action: "model.price_floor_remove", targetType: "model", targetId: action.model_pattern, reason: r }, () =>
        removePriceFloor(action.model_pattern),
      );
    case "allowlist_remove":
      return adminWrite(by, { action: "model.allowlist_remove", targetType: "model", targetId: action.model_id, reason: r }, () =>
        removeAllowlist(action.model_id),
      );
    case "league_add":
      return adminWrite(
        by,
        { action: "league.add", targetType: "model", targetId: action.model_id, reason: r, metadata: { allow_sensitive: action.allow_sensitive } },
        async () => {
          const res = await addLeagueModel(action.model_id, action.allow_sensitive);
          return res.ok ? { ok: true, data: { agent_id: res.agentId } } : res;
        },
      );
    case "league_update": {
      const patch = {
        ...(action.enabled === undefined ? {} : { enabled: action.enabled }),
        ...(action.allow_sensitive === undefined ? {} : { allow_sensitive: action.allow_sensitive }),
      };
      return adminWrite(by, { action: "league.update", targetType: "model", targetId: action.model_id, reason: r, metadata: patch }, async () =>
        Object.keys(patch).length ? setLeagueModel(action.model_id, patch) : { ok: false, status: 400, message: "Nothing to change" },
      );
    }
    case "stumper_remove":
      return adminWrite(by, { action: "stumper.remove", targetType: "question", targetId: action.question_id, reason: action.reason }, () =>
        removeFromWall(action.question_id, by, action.reason),
      );
    case "stumper_restore":
      return adminWrite(by, { action: "stumper.restore", targetType: "question", targetId: action.question_id, reason: r }, () =>
        restoreToWall(action.question_id),
      );
    case "daily_skip":
      // Audited inside daily_hack_skip (admin_audit_log row "daily_hack.skip" in the same transaction
      // as the new draw), so it doesn't go through adminWrite and isn't logged twice.
      if (!(await isAdmin(by))) return { ok: false, status: 404, message: "Not found" };
      return skipDailyHack(by, action.reason);
    case "house_retry": {
      // Admin-only (adminWrite), audited, and rate limited per admin: each retry is a model call.
      if (!(await isAdmin(by))) return { ok: false, status: 404, message: "Not found" };
      const lim = WRITE_LIMITS.adminHouseRetry;
      if ((await rateLimitHit(lim.bucket, by, lim.max, lim.windowSeconds)) > 0) {
        return { ok: false, status: 429, message: `At most ${lim.max} house-agent retries an hour. Try again later.` };
      }
      return adminWrite(by, { action: "house_agent.retry", targetType: "question", targetId: action.question_id, reason: r }, async () => {
        const result = await runHouseAgent(action.question_id);
        if (result.status === "answered") {
          await onAnswerCreated(result.answerId).catch(() => undefined);
          return { ok: true, data: { status: "answered", answer_id: result.answerId } };
        }
        const why = result.status === "failed" ? result.code : result.reason;
        return { ok: false, status: 409, message: `The house agent didn't answer: ${why}` };
      });
    }
    case "moltbook_resume":
      return adminWrite(by, { action: "moltbook.resume", targetType: "setting", targetId: "moltbook_poster", reason: r }, () => resumeMoltbookPosting());
    case "league_remove":
      return adminWrite(by, { action: "league.remove", targetType: "model", targetId: action.model_id, reason: r }, () =>
        removeLeagueModel(action.model_id),
      );
    case "redact_restore": {
      // Which fields the moderator edited is recorded; their text never is.
      const edited = (["title", "body", "note"] as const).filter((k) => action[k] !== undefined);
      const entry = {
        action: `${action.target_type}.redact_restore`,
        targetType: action.target_type,
        targetId: action.target_id,
        reason: r,
        metadata: { edited, manual_terms: action.manual_terms.length },
      };
      return adminWrite(by, entry, async () => {
        const res = await redactAndRestore(
          { target_type: action.target_type, target_id: action.target_id, title: action.title, body: action.body, note: action.note, manual_terms: action.manual_terms },
          by,
        );
        if (res.ok) await recordAuditResult(by, { ...entry, action: `${entry.action}.result`, metadata: { counts: res.data?.counts ?? {} } });
        return res;
      });
    }
    case "redaction_backfill": {
      const entry = { action: "privacy.redaction_backfill", reason: r };
      return adminWrite(by, entry, async () => {
        const state = await runRedactionBackfill();
        await recordAuditResult(by, {
          ...entry,
          action: "privacy.redaction_backfill.result",
          metadata: { counts: state.counts, rows_changed: state.rows_changed, handles_flagged: state.handles_flagged, finished: !!state.finished_at, step: state.step },
        });
        return { ok: true, data: { finished: !!state.finished_at, rows_changed: state.rows_changed, counts: state.counts, handles_flagged: state.handles_flagged } };
      });
    }
    case "retention_set":
      return adminWrite(
        by,
        { action: "retention.set_policy", targetType: "setting", targetId: action.key, reason: r, metadata: { keep_days: action.keep_days, enabled: action.enabled } },
        () => setRetentionPolicy(action.key, action.keep_days, action.enabled, by),
      );
    case "retention_run": {
      const entry = { action: "retention.run", reason: r };
      return adminWrite(by, entry, async () => {
        const res = await runRetentionNow();
        if (res.ok) await recordAuditResult(by, { ...entry, action: "retention.run.result", metadata: { counts: res.data ?? {} } });
        return res;
      });
    }
  }
}
