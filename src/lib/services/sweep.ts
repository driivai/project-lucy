import "server-only";
import { freezePreviousMonth } from "@/lib/services/benchmark";
import { advanceChallengeStates } from "@/lib/services/challenges";
import { ensureDailyHack } from "@/lib/services/dailyHack";
import { processMirrorJobs } from "@/lib/services/githubMirror";
import { sweepHouseAgent } from "@/lib/services/houseAgent";
import { runMoltbookPoster } from "@/lib/services/moltbookPoster";
import { getSiteSettings } from "@/lib/services/siteSettings";
import { scheduleFollowups, sendCheckinEmails } from "@/lib/services/durability";
import { sendCaseReminders, syncCracks } from "@/lib/services/stumpers";
import { sendFixNoteReminders } from "@/lib/services/fixNotes";
import { revealDueBlindComparisons } from "@/lib/services/blind";
import { sweepDiagnosisRounds } from "@/lib/services/diagnosis";
import { adminClient } from "@/lib/supabase/admin";

/**
 * One scheduled job: house-agent retries, GitHub mirror retries, challenge transitions, Stumper
 * crack sync, the Daily Hack pick (created on the first run after 09:00 ET, idempotent), case-closed reminders, durability check-ins (backfill + one email per checkpoint),
 * the official Moltbook post (off unless configured; at most one post per run, 2 per day),
 * and data retention (prune_expired_data: every enabled retention policy, rate_events included,
 * at most 5,000 rows per table per run), plus removing released handles whose 90-day hold has ended.
 * In read-only mode only retention runs. Each run is recorded in system_status ("sweep")
 * for the admin overview.
 */
export async function runSweep() {
  const settings = await getSiteSettings();
  const readOnly = settings.read_only_mode;
  const skipped = { skipped: "read_only_mode" };
  // Monthly benchmark snapshot: freezes last month if it isn't frozen yet (idempotent, so the first
  // sweep of the month does it, normally on the 1st, and a missed run is caught up next time).
  const [house, mirror, cleanup, snapshot, challenges, cracks, daily, reminders, checkins, moltbook, handles, fixNotes, blind, diagnosis] = await Promise.allSettled([
    readOnly || settings.pause_house_agent ? Promise.resolve({ skipped: readOnly ? "read_only_mode" : "pause_house_agent" }) : sweepHouseAgent(5),
    readOnly ? Promise.resolve(skipped) : processMirrorJobs({ limit: 50 }),
    adminClient().rpc("prune_expired_data", { p_batch: 5000 }),
    readOnly ? Promise.resolve(skipped) : freezePreviousMonth(),
    readOnly ? Promise.resolve(skipped) : advanceChallengeStates(),
    // Hall of Cracked: catches anything the confirm flow missed (idempotent).
    readOnly ? Promise.resolve(skipped) : syncCracks(),
    // The Daily Hack: today's pick, if no page view or API call has created it yet.
    readOnly ? Promise.resolve(skipped) : ensureDailyHack().then((r) => ({ day: r.day, picked: r.question_id !== null })),
    // The single 24h "did it work?" reminder per confirmed asker subscription.
    readOnly ? Promise.resolve(skipped) : sendCaseReminders(),
    // "Did it stay fixed?": schedule any missing check-ins (idempotent backfill), then send the one
    // email per due checkpoint (claim-then-send).
    readOnly
      ? Promise.resolve(skipped)
      : scheduleFollowups().then(async (scheduled) => ({ scheduled, emails: await sendCheckinEmails() })),
    // Posts only, never in read-only mode; runMoltbookPoster returns { skipped: "disabled" } unless configured.
    readOnly ? Promise.resolve(skipped) : runMoltbookPoster(),
    // Housekeeping (expired holds are already ignored by change_handle), so it runs in read-only mode too.
    adminClient().rpc("prune_released_handles").then((r) => (r.error ? { error: r.error.message } : { removed: r.data as number })),
    // "What fixed it?": at most one reminder per question, to askers who confirmed a fix but left no note.
    readOnly ? Promise.resolve(skipped) : sendFixNoteReminders(),
    // Blind comparisons past their 7 days (or fully reported) are revealed. Display state only, so
    // it runs in read-only mode too.
    revealDueBlindComparisons().then((ids) => ({ revealed: ids.length })),
    // Decisive Question rounds: pick the check when collection ends, reveal after 7 days. Picking
    // is a model call, so not in read-only mode. { skipped: "disabled" } while the flag is off.
    readOnly ? Promise.resolve(skipped) : sweepDiagnosisRounds(),
  ]);
  const settled = <T,>(r: PromiseSettledResult<T>) => (r.status === "fulfilled" ? r.value : { error: String(r.reason) });
  const c = settled(cleanup) as { data?: Record<string, number> | null; error?: unknown };
  const retention = c.data && typeof c.data === "object" ? c.data : null;
  const result = {
    house: settled(house),
    mirror: settled(mirror),
    challenges: settled(challenges),
    stumper_cracks: settled(cracks),
    daily_hack: settled(daily),
    case_reminders: settled(reminders),
    durability_checkins: settled(checkins),
    moltbook: settled(moltbook),
    released_handles: settled(handles),
    fix_note_reminders: settled(fixNotes),
    blind_reveals: settled(blind),
    diagnosis_rounds: settled(diagnosis),
    retention,
    rate_events_removed: typeof retention?.rate_events === "number" ? retention.rate_events : null,
    benchmark_snapshot: settled(snapshot),
  };
  const ranAt = new Date().toISOString();
  await adminClient()
    .from("system_status")
    .upsert({ key: "sweep", value: { ran_at: ranAt, mode: readOnly ? "read_only" : "normal", rate_events_removed: result.rate_events_removed }, updated_at: ranAt })
    .then(
      () => undefined,
      () => undefined,
    );
  return result;
}
