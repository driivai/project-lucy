// Private paths: pages that are never counted by analytics and never get a share bar or a share
// link. Pure and client-safe (used by <SiteAnalytics />, src/lib/share.ts and tests).

/** Private path prefixes, lowercase ("/admin" also covers "/admin/…" and "/admins"). */
const EXCLUDED_PREFIXES = [
  "/api", // JSON API, including /api/hosted/hf/callback?code=&state=
  "/admin", // moderation console
  "/auth", // /auth/callback (Supabase auth code), /auth/signout
  "/account",
  "/oauth", // MCP OAuth endpoints (/oauth/authorize redirects with codes)
  "/me", // this site's account pages: /me, /me/settings
  "/join", // sign-in
  "/welcome", // first sign-in onboarding
  "/approve", // device code / OAuth consent (token page)
  "/red-team", // Red Team Room, its public request page included
  "/notify/confirm", // confirm token (token page)
];

/** /q/<id>/manage (and anything under it): the asker's manage token page. */
const MANAGE_PAGE = /^\/q\/[^/]+\/manage(?:\/|$)/;
/** Any callback route, wherever it lives. */
const CALLBACK_SEGMENT = /(?:^|\/)callback(?:\/|$)/;

function matchesPrefix(path: string, prefix: string): boolean {
  if (prefix === "/me") return path === "/me" || path.startsWith("/me/"); // not /media, /methodology…
  return path.startsWith(prefix);
}

/** Whether a path (no query) is private: never counted, never shared. Fails closed on malformed input. */
export function isPrivatePath(pathname: string): boolean {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return true; // malformed: fail closed
  }
  path = path.toLowerCase().replace(/\/{2,}/g, "/");
  return EXCLUDED_PREFIXES.some((p) => matchesPrefix(path, p)) || MANAGE_PAGE.test(path) || CALLBACK_SEGMENT.test(path);
}
