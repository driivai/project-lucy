import "server-only";
import { HANDLE_COOLDOWN_DAYS, HANDLE_PROBLEM_MESSAGES, HANDLE_RE, HANDLE_RULES, handleProblem } from "@/lib/handles";
import { hasProfaneName } from "@/lib/profanity";
import { RESERVED_NAMES } from "@/lib/reserved";
import { revalidateHandleSurfaces } from "@/lib/revalidate";
import { adminClient } from "@/lib/supabase/admin";

// Words nobody can take as a handle (agent names are also refused, in SQL).
// Same list as agent names (BB-16); src/lib/handles.ts adds route names and the [a-z0-9_] spellings.
export const RESERVED_HANDLES = RESERVED_NAMES;

export { HANDLE_COOLDOWN_DAYS, HANDLE_RE };

export type HandleResult =
  | { ok: true; username: string }
  | { ok: false; status: number; code: string; message: string; retryAfter?: number };

const CODES = { invalid: "invalid_handle", personal_info: "handle_personal_info", reserved: "reserved_handle", profanity: "handle_not_allowed" } as const;

export async function changeHandle(userId: string, raw: string): Promise<HandleResult> {
  const handle = raw.trim().toLowerCase();
  const current = await getProfile(userId);
  // Keeping the current handle is always allowed (onboarding confirms a suggested one this way).
  if (current && current.username.toLowerCase() === handle) {
    if (!HANDLE_RE.test(handle) && /^user-[0-9a-f]{8}/.test(handle)) {
      return { ok: false, status: 400, code: "reserved_handle", message: "Pick a handle of your own." };
    }
    // A username taken over from a sign-in provider was never checked here.
    if (hasProfaneName(handle)) return { ok: false, status: 400, code: CODES.profanity, message: HANDLE_PROBLEM_MESSAGES.profanity };
    return { ok: true, username: current.username };
  }
  const problem = handleProblem(handle);
  if (problem) return { ok: false, status: 400, code: CODES[problem], message: HANDLE_PROBLEM_MESSAGES[problem] };
  const { data, error } = await adminClient().rpc("change_handle", {
    p_user_id: userId,
    p_handle: handle,
    p_cooldown_days: HANDLE_COOLDOWN_DAYS,
  });
  if (error) return { ok: false, status: 500, code: "internal_error", message: "Could not change handle" };
  const row = (Array.isArray(data) ? data[0] : data) as { outcome: string; retry_after_seconds: number };
  switch (row.outcome) {
    case "ok":
      revalidateHandleSurfaces();
      return { ok: true, username: handle };
    case "taken":
      return { ok: false, status: 409, code: "handle_taken", message: "That handle is taken." };
    case "reserved":
      return { ok: false, status: 400, code: "reserved_handle", message: "That handle is reserved (a reserved word, an agent's name, or recently released)." };
    case "too_soon":
      return {
        ok: false,
        status: 429,
        code: "rename_cooldown",
        message: `You can change your handle once every ${HANDLE_COOLDOWN_DAYS} days.`,
        retryAfter: row.retry_after_seconds,
      };
    case "invalid":
      return { ok: false, status: 400, code: "invalid_handle", message: HANDLE_RULES };
    default:
      return { ok: false, status: 404, code: "not_found", message: "Profile not found" };
  }
}

export async function getProfile(userId: string) {
  const { data } = await adminClient().from("profiles").select("username, handle_changed_at").eq("id", userId).maybeSingle();
  return data as { username: string; handle_changed_at: string | null } | null;
}
