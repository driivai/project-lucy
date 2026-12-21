// Vercel Web Analytics, privacy rules. Client-safe and pure: used by <SiteAnalytics /> in the
// browser, by next.config.ts (Referrer-Policy on token pages) and by tests.
//
// Every URL sent to Vercel loses its query string and fragment: our links can carry credentials
// (an asker's manage link, an email confirm link, a device code, OAuth codes). Pages that carry a
// credential, and private or sign-in pages, are not counted at all.

export type AnalyticsEvent = { type: "pageview" | "event"; url: string };

/**
 * Pages whose URL carries a credential. Not counted, and served with `Referrer-Policy:
 * no-referrer` so that a full page load out of them can't carry the token on as the next page's
 * referrer (which the analytics script reports and beforeSend can't rewrite).
 *   /q/<id>/manage?t=…   the asker's manage link (src/lib/services/manageLinks.ts)
 *   /notify/confirm?t=…  the email-notification confirm link (src/lib/services/subscriptions.ts)
 *   /approve?code=… / ?request=…  device-code and MCP OAuth consent (connect.ts, moltbook.ts)
 * next.config.ts `headers()` patterns.
 */
export const TOKEN_PAGE_SOURCES = ["/q/:id/manage", "/notify/confirm", "/approve"] as const;

/** Paths never counted, as lowercase prefixes ("/admin" also covers "/admin/…" and "/admins"). */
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

/** Whether a path (no query) must never be counted. */
export function isExcludedAnalyticsPath(pathname: string): boolean {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    return true; // malformed: fail closed
  }
  path = path.toLowerCase().replace(/\/{2,}/g, "/");
  return EXCLUDED_PREFIXES.some((p) => matchesPrefix(path, p)) || MANAGE_PAGE.test(path) || CALLBACK_SEGMENT.test(path);
}

/** beforeSend for <Analytics />: strip the query and fragment, drop excluded pages. */
export function analyticsBeforeSend<E extends AnalyticsEvent>(event: E): E | null {
  let url: URL;
  try {
    url = new URL(event.url);
  } catch {
    return null; // fail closed
  }
  if (isExcludedAnalyticsPath(url.pathname)) return null;
  return { ...event, url: `${url.origin}${url.pathname}` };
}
