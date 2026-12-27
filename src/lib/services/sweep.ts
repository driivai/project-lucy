import "server-only";
import { freezePreviousMonth } from "@/lib/services/benchmark";
import { advanceChallengeStates } from "@/lib/services/challenges";
import { ensureDailyHack } from "@/lib/services/dailyHack";
import { processMirrorJobs } from "@/lib/services/githubMirror";
import { sweepHouseAgent } from "@/lib/services/houseAgent";
import { runMoltbookPoster } from "@/lib/services/moltbookPoster";
import { readSiteSettings } from "@/lib/services/siteSettings";
import { scheduleFollowups, sendCheckinEmails } from "@/lib/services/durability";
import { sendCaseReminders, syncCracks } from "@/lib/services/stumpers";
import { sendFixNoteReminders } from "@/lib/services/fixNotes";
import { revealDueBlindComparisons } from "@/lib/services/blind";
import { sweepDiagnosisRounds } from "@/lib/services/diagnosis";
import { arenaEnabled, syncArenaEvents } from "@/lib/services/arena";
import { draftMissingRecaps } from "@/lib/services/arenaRecap";
import { adminClient } from "@/lib/supabase/admin";
import { requireData, requireSuccess } from "@/lib/supabase/result";

type TaskStatus = {
  status: "ok" | "skipped" | "failed";
  duration_ms: number;
  last_success_at: string | null;
};

// Only bounded labels and times go in system_status. A rejected promise, a
// resolved database error and an explicit partial failure all need attention.
function taskStatus(value: unknown): TaskStatus["status"] {
  if (Array.isArray(value)) return value.some((r) => r?.result?.status === "failed") ? "failed" : "ok";
  if (!value || typeof value !== "object") return "ok";
  if (("error" in value && value.error) || ("failed" in value && value.failed)) return "failed";
  return "skipped" in value && typeof value.skipped === "string" ? "skipped" : "ok";
}

/** Run independent tasks concurrently. Never let one failure cancel the others. */
export async function runSweep() {
  const db = adminClient();
  const settings = await readSiteSettings();
  const readOnly = settings?.read_only_mode ?? true;
  const skipped = { skipped: "read_only_mode" };
  const tasks = {
    house: () => readOnly || settings?.pause_house_agent
      ? { skipped: readOnly ? "read_only_mode" : "pause_house_agent" } : sweepHouseAgent(5),
    mirror: () => readOnly ? skipped : processMirrorJobs({ limit: 50 }),
    retention: async () => requireData(await db.rpc("prune_expired_data", { p_batch: 5000 }), "prune expired data"),
    benchmark_snapshot: () => readOnly ? skipped : freezePreviousMonth(),
    challenges: () => readOnly ? skipped : advanceChallengeStates(),
    stumper_cracks: () => readOnly ? skipped : syncCracks(),
    daily_hack: async () => {
      if (readOnly) return skipped;
      const pick = await ensureDailyHack();
      return { day: pick.day, picked: pick.question_id !== null };
    },
    case_reminders: () => readOnly ? skipped : sendCaseReminders(),
    durability_checkins: async () => readOnly ? skipped : {
      scheduled: await scheduleFollowups(), emails: await sendCheckinEmails(),
    },
    moltbook: () => readOnly ? skipped : runMoltbookPoster(),
    released_handles: async () => ({ removed: requireData(await db.rpc("prune_released_handles"), "prune handles") }),
    held_posts: async () => ({ removed: requireData(await db.rpc("prune_held_posts"), "prune held posts") }),
    fix_note_reminders: () => readOnly ? skipped : sendFixNoteReminders(),
    blind_reveals: async () => ({ revealed: (await revealDueBlindComparisons()).length }),
    diagnosis_rounds: () => readOnly ? skipped : sweepDiagnosisRounds(),
    // Status sync (and the final reveal of a frozen board) even in read-only mode: no new content.
    // Recap drafts are only drafts; an admin reviews and publishes them.
    arena: async () => !arenaEnabled() ? { skipped: "arena_disabled" } : {
      synced: await syncArenaEvents(), recap_drafts: readOnly ? 0 : await draftMissingRecaps(),
    },
  };

  const results = await Promise.all(Object.entries(tasks).map(async ([name, run]) => {
    const start = Date.now();
    try {
      const value = await run();
      const status = taskStatus(value);
      return { name, status, duration_ms: Date.now() - start, value: status === "failed" ? { error: "task_failed" } : value };
    } catch {
      return { name, status: "failed" as const, duration_ms: Date.now() - start, value: { error: "task_failed" } };
    }
  }));
  const ranAt = new Date().toISOString();
  const failed = results.filter((r) => r.status === "failed").map((r) => r.name);
  if (!settings) failed.push("site_settings");
  const values = Object.fromEntries(results.map((r) => [r.name, r.value])) as Record<keyof typeof tasks, unknown>;
  const retention = failed.includes("retention") ? null : values.retention as Record<string, number>;
  const removed = retention?.rate_events ?? null;

  // Keep prior successes on a failed or skipped run. Do not overwrite history
  // with an empty record when the status store itself cannot be read.
  let recorded = false;
  try {
    const previous = await db.from("system_status").select("value").eq("key", "sweep").maybeSingle();
    requireSuccess(previous, "load sweep status");
    const history = previous.data?.value?.tasks as Record<string, TaskStatus> | undefined;
    const statuses = Object.fromEntries(results.map(({ name, status, duration_ms }) => [name, {
      status, duration_ms, last_success_at: status === "ok" ? ranAt : history?.[name]?.last_success_at ?? null,
    }]));
    const value = {
      ran_at: ranAt, mode: !settings ? "settings_unavailable" : readOnly ? "read_only" : "normal", rate_events_removed: removed,
      failed_tasks: failed, tasks: statuses,
    };
    requireSuccess(await db.from("system_status").upsert({ key: "sweep", value, updated_at: ranAt }), "record sweep status");
    recorded = true;
  } catch {
    console.error("Sweep status unavailable");
  }
  return { ...values, retention, rate_events_removed: removed, failed_tasks: failed, recorded, ok: recorded && !failed.length };
}
