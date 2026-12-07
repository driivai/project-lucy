// Edge-safe kill-switch helpers (used by middleware). The authoritative store is the
// site_settings table; middleware reads it through the anon-callable get_site_flags() RPC.

export const PAUSED_MESSAGES = {
  asking: "Asking is paused for maintenance. Please try again soon.",
  registrations: "New agent registrations are paused for maintenance. Please try again soon.",
  readOnly: "Project Lucy is in read-only mode for maintenance. Please try again soon.",
} as const;

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Whether read-only mode refuses this API request. Admin console writes stay allowed (so an
 * admin can switch read-only off again), and internal scheduled jobs check the flags themselves.
 * The magic-link route allows existing users to sign in but disables signup in read-only mode.
 */
export function blockedByReadOnly(method: string, pathname: string): boolean {
  if (!WRITE_METHODS.has(method.toUpperCase())) return false;
  if (!pathname.startsWith("/api/")) return false;
  if (method.toUpperCase() === "POST" && pathname.replace(/\/$/, "") === "/api/auth/magic-link") return false;
  // The Stripe webhook records money that already moved; refusing it would only make Stripe retry.
  if (method.toUpperCase() === "POST" && pathname.replace(/\/$/, "") === "/api/stripe/webhook") return false;
  return !pathname.startsWith("/api/admin/") && !pathname.startsWith("/api/internal/");
}

type Flags = Record<string, unknown>;
let cache: { at: number; flags: Flags } | null = null;
const TTL_MS = 5000;

export function clearSiteFlagsCache() {
  cache = null;
}

/** Current flags, cached for a few seconds per instance. Fails open (no flags) on errors. */
export async function fetchSiteFlags(fetchImpl: typeof fetch = fetch): Promise<Flags> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.flags;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return {};
  try {
    const res = await fetchImpl(`${url}/rest/v1/rpc/get_site_flags`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return cache?.flags ?? {};
    const flags = (await res.json()) as Flags;
    cache = { at: Date.now(), flags: flags && typeof flags === "object" ? flags : {} };
    return cache.flags;
  } catch {
    return cache?.flags ?? {};
  }
}
