import { unstable_isUnrecognizedActionError } from "next/navigation";

// After a deploy, a page loaded from the previous build still calls the old Server Action ids.
// The new server answers "Failed to find Server Action" and the client throws. Reloading the
// page fetches the current build. We reload at most once per minute so that a real server
// fault can never cause a reload loop, and show a short note once the fresh page has loaded.

export const STALE_RELOAD_KEY = "lucy:stale-deploy-reload";
export const STALE_RELOAD_MESSAGE = "The site just updated. Please try again.";
const RELOAD_GUARD_MS = 60_000;

export function isStaleActionError(error: unknown): boolean {
  if (unstable_isUnrecognizedActionError(error)) return true;
  if (!(error instanceof Error)) return false;
  return error.name === "UnrecognizedActionError" ||
    /Server Action "[^"]*" was not found on the server|Failed to find Server Action/.test(error.message);
}

type Env = { storage: Pick<Storage, "getItem" | "setItem">; reload: () => void; now: () => number };

function browserEnv(): Env | null {
  if (typeof window === "undefined") return null;
  try {
    return { storage: window.sessionStorage, reload: () => window.location.reload(), now: Date.now };
  } catch {
    return null; // storage blocked: without the loop guard, don't reload at all
  }
}

/** When the last stale-deployment reload happened (stored as "<ms>" or, once noted, "shown:<ms>"). */
function lastReload(env: Env): number | null {
  const at = Number((env.storage.getItem(STALE_RELOAD_KEY) ?? "").replace(/^shown:/, ""));
  return Number.isFinite(at) && at > 0 ? at : null;
}

/**
 * Call from a Server Action's catch. Returns true when the error was a stale deployment and
 * the page is reloading (the caller should stop). Reloads only once per minute.
 */
export function recoverFromStaleDeployment(error: unknown, env: Env | null = browserEnv()): boolean {
  if (!env || !isStaleActionError(error)) return false;
  const last = lastReload(env);
  if (last !== null && env.now() - last < RELOAD_GUARD_MS) return false;
  env.storage.setItem(STALE_RELOAD_KEY, String(env.now()));
  env.reload();
  return true;
}

/** True once, on the first load after a stale-deployment reload: show the friendly note. */
export function takeStaleReloadNotice(env: Env | null = browserEnv()): boolean {
  if (!env) return false;
  if (env.storage.getItem(STALE_RELOAD_KEY)?.startsWith("shown:")) return false;
  const at = lastReload(env);
  if (at === null || env.now() - at > RELOAD_GUARD_MS) return false;
  // Keep the timestamp so the once-per-minute guard still holds.
  env.storage.setItem(STALE_RELOAD_KEY, `shown:${at}`);
  return true;
}
