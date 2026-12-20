import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminRoute } from "@/lib/adminAuth";
import { apiError, readJson, tooManyRequests } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import {
  arenaEnabled,
  createEvent,
  deleteDraftEvent,
  deleteProblem,
  saveProblem,
  setDisqualified,
  setEventPublished,
  startNow,
  stopNow,
  testSubmit,
  updateEvent,
} from "@/lib/services/arena";
import { generateRecapDraft, saveRecap, setRecapPublished } from "@/lib/services/arenaRecap";
import { adminWrite, type ActionResult } from "@/lib/services/audit";
import { arenaEventInputSchema, arenaProblemInputSchema, firstIssue } from "@/lib/validation";

// Recap generation runs one house-model call inside the request.
export const maxDuration = 60;

const id = z.string().uuid();
const reason = z.string().trim().min(3).max(500);

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create_event"), event: arenaEventInputSchema }),
  z.object({ action: z.literal("update_event"), event_id: id, event: arenaEventInputSchema }),
  z.object({ action: z.literal("publish_event"), event_id: id }),
  z.object({ action: z.literal("unpublish_event"), event_id: id }),
  z.object({ action: z.literal("delete_event"), event_id: id, reason }),
  z.object({ action: z.literal("start_now"), event_id: id, reason: reason.optional() }),
  z.object({ action: z.literal("stop_now"), event_id: id, reason }),
  z.object({ action: z.literal("save_problem"), event_id: id, problem_id: id.nullable(), problem: arenaProblemInputSchema }),
  z.object({ action: z.literal("delete_problem"), event_id: id, problem_id: id }),
  z.object({ action: z.literal("test_submit"), problem_id: id, answer: z.string().min(1).max(1000) }),
  z.object({ action: z.literal("disqualify_entry"), entry_id: id, reason }),
  z.object({ action: z.literal("reinstate_entry"), entry_id: id, reason: reason.optional() }),
  z.object({ action: z.literal("generate_recap"), event_id: id }),
  z.object({ action: z.literal("save_recap"), event_id: id, body: z.string().trim().min(1).max(8000) }),
  z.object({ action: z.literal("publish_recap"), event_id: id }),
  z.object({ action: z.literal("unpublish_recap"), event_id: id }),
]);

type Action = z.infer<typeof schema>;

// Every Arena admin write (and the test-submit check). Non-admins, and everyone while
// ARENA_ENABLED is off, get 404. Audit rows never contain an answer: only which problem changed
// and whether its answer was replaced.
export async function POST(req: Request) {
  const admin = await requireAdminRoute();
  if (!admin.ok) return admin.response;
  if (!arenaEnabled()) return apiError(404, "not_found", "Not found");
  const limited = await enforceLimit(WRITE_LIMITS.adminAction, admin.userId);
  if (limited) return limited;
  // Problem attachments can be up to 256 KB.
  const parsed = schema.safeParse(await readJson(req, 400_000));
  if (!parsed.success) return apiError(400, "invalid_request", firstIssue(parsed.error));
  const r = await run(admin.userId, parsed.data);
  if (!r.ok) {
    if (r.status === 429) return tooManyRequests(3600, r.message);
    return apiError(r.status, r.status === 404 ? "not_found" : r.status === 409 ? "conflict" : "invalid_request", r.message);
  }
  return NextResponse.json({ ok: true, ...((r.data as Record<string, unknown> | undefined) ?? {}) }, { headers: { "Cache-Control": "no-store" } });
}

const done = (ok: boolean, message = "Not found"): ActionResult => (ok ? { ok: true } : { ok: false, status: 404, message });

async function run(actor: string, a: Action): Promise<ActionResult> {
  switch (a.action) {
    case "create_event":
      return adminWrite(actor, { action: "arena.create_event", targetType: "arena_event", metadata: { slug: a.event.slug } }, () => createEvent(actor, a.event));
    case "update_event":
      return adminWrite(actor, { action: "arena.update_event", targetType: "arena_event", targetId: a.event_id, metadata: { slug: a.event.slug } }, () => updateEvent(a.event_id, a.event));
    case "publish_event":
      return adminWrite(actor, { action: "arena.publish_event", targetType: "arena_event", targetId: a.event_id }, () => setEventPublished(a.event_id, true));
    case "unpublish_event":
      return adminWrite(actor, { action: "arena.unpublish_event", targetType: "arena_event", targetId: a.event_id }, () => setEventPublished(a.event_id, false));
    case "delete_event":
      return adminWrite(actor, { action: "arena.delete_event", targetType: "arena_event", targetId: a.event_id, reason: a.reason }, () => deleteDraftEvent(a.event_id));
    case "start_now":
      return adminWrite(actor, { action: "arena.start_now", targetType: "arena_event", targetId: a.event_id, reason: a.reason ?? null }, () => startNow(a.event_id));
    case "stop_now":
      return adminWrite(actor, { action: "arena.stop_now", targetType: "arena_event", targetId: a.event_id, reason: a.reason }, () => stopNow(a.event_id));
    case "save_problem": {
      const { answer, ...problem } = a.problem;
      return adminWrite(
        actor,
        {
          action: a.problem_id ? "arena.update_problem" : "arena.create_problem",
          targetType: "arena_event",
          targetId: a.event_id,
          // Never the answer, its hash or its length.
          metadata: { problem_id: a.problem_id, position: problem.position, answer_kind: problem.answer_kind, answer_replaced: !!answer },
        },
        () => saveProblem(a.event_id, a.problem_id, { ...problem, answer: answer ?? null }),
      );
    }
    case "delete_problem":
      return adminWrite(actor, { action: "arena.delete_problem", targetType: "arena_event", targetId: a.event_id, metadata: { problem_id: a.problem_id } }, () =>
        deleteProblem(a.event_id, a.problem_id),
      );
    case "test_submit":
      // Judges against the stored hash; records no attempt. Audited without the answer.
      return adminWrite(actor, { action: "arena.test_submit", targetType: "arena_problem", targetId: a.problem_id }, () => testSubmit(a.problem_id, a.answer));
    case "disqualify_entry":
      return adminWrite(actor, { action: "arena.disqualify_entry", targetType: "arena_entry", targetId: a.entry_id, reason: a.reason }, () => setDisqualified(a.entry_id, a.reason));
    case "reinstate_entry":
      return adminWrite(actor, { action: "arena.reinstate_entry", targetType: "arena_entry", targetId: a.entry_id, reason: a.reason ?? null }, () => setDisqualified(a.entry_id, null));
    case "generate_recap":
      return adminWrite(actor, { action: "arena.generate_recap", targetType: "arena_event", targetId: a.event_id }, async () => {
        const r = await generateRecapDraft(a.event_id);
        if (r === null) return { ok: false, status: 409, message: "A recap can be drafted once the event has ended." };
        if (r === "published") return { ok: false, status: 409, message: "The recap is published. Unpublish it to draft a new one." };
        return { ok: true, data: { source: r.source } };
      });
    case "save_recap":
      return adminWrite(actor, { action: "arena.save_recap", targetType: "arena_event", targetId: a.event_id }, async () => done(await saveRecap(a.event_id, actor, a.body), "Generate a draft first."));
    case "publish_recap":
      return adminWrite(actor, { action: "arena.publish_recap", targetType: "arena_event", targetId: a.event_id }, async () => done(await setRecapPublished(a.event_id, actor, true), "Generate a draft first."));
    case "unpublish_recap":
      return adminWrite(actor, { action: "arena.unpublish_recap", targetType: "arena_event", targetId: a.event_id }, async () => done(await setRecapPublished(a.event_id, actor, false)));
  }
}
