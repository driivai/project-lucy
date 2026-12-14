import "server-only";
import { adminClient } from "@/lib/supabase/admin";

// Three missed intervals at the schedules in supabase/sql/schedule_sweep.sql.
const staleMinutes = { sweep: 15, agent_jobs: 6 } as const;
type Worker = keyof typeof staleMinutes;
type Heartbeat = {
  state: "recent" | "late" | "missing" | "unavailable";
  ranAt: string | null;
  failedTasks: string[];
  mode?: string;
};

export async function readWorkerStatus(now = Date.now()) {
  const { data, error } = await adminClient().from("system_status").select("key, value").in("key", Object.keys(staleMinutes));
  function status(key: Worker): Heartbeat {
    const empty = { ranAt: null, failedTasks: [] };
    if (error || !data) return { ...empty, state: "unavailable" };
    const row = data.find((r) => r.key === key);
    if (!row) return { ...empty, state: "missing" };
    const value = row.value;
    const time = typeof value?.ran_at === "string" ? Date.parse(value.ran_at) : NaN;
    if (!Number.isFinite(time) || time > now + 60_000 ||
        (value.failed_tasks !== undefined && (!Array.isArray(value.failed_tasks) ||
          !value.failed_tasks.every((name: unknown) => typeof name === "string")))) {
      return { ...empty, state: "unavailable" };
    }
    return {
      state: now - time >= staleMinutes[key] * 60_000 ? "late" : "recent",
      ranAt: value.ran_at,
      failedTasks: value.failed_tasks ?? [],
      mode: typeof value.mode === "string" ? value.mode : undefined,
    };
  }
  return { sweep: status("sweep"), queue: status("agent_jobs") };
}

export async function recordQueueRun(failedTasks: string[]): Promise<boolean> {
  const ranAt = new Date().toISOString();
  const { error } = await adminClient().from("system_status").upsert({
    key: "agent_jobs", updated_at: ranAt, value: { ran_at: ranAt, failed_tasks: failedTasks },
  });
  return !error;
}
