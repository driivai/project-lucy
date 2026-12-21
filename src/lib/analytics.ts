// Vercel Web Analytics, privacy rules. Client-safe and pure: used by <SiteAnalytics /> in the
// browser, by next.config.ts (Referrer-Policy on token pages) and by tests.
//
// Every URL sent to Vercel loses its fragment and its query string, except our own share tags: our
// links can carry credentials (an asker's manage link, an email confirm link, a device code, OAuth
// codes). Pages that carry a
// credential, and private or sign-in pages, are not counted at all.

// Relative imports: next.config.ts loads this file directly.
import { isPrivatePath } from "./privatePaths";
import { SHARE_SOURCES, UTM_CAMPAIGN, UTM_MEDIUM } from "./shareUtm";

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

/** Paths never counted: the private paths (src/lib/privatePaths.ts), which are also never shared. */
export const isExcludedAnalyticsPath = isPrivatePath;

/** Our own share-campaign tags (src/lib/share.ts) are kept so visits can be attributed; nothing else. */
function keptUtm(params: URLSearchParams): string {
  const source = params.get("utm_source");
  if (!source || !(SHARE_SOURCES as readonly string[]).includes(source)) return "";
  if (params.get("utm_medium") !== UTM_MEDIUM || params.get("utm_campaign") !== UTM_CAMPAIGN) return "";
  return `?utm_source=${source}&utm_medium=${UTM_MEDIUM}&utm_campaign=${UTM_CAMPAIGN}`;
}

/**
 * beforeSend for <Analytics />: strip the query and fragment, drop excluded pages. The one thing a
 * query may keep is our own share tags, rebuilt from fixed values (never copied), so a crafted
 * utm_* value can't carry anything out.
 */
export function analyticsBeforeSend<E extends AnalyticsEvent>(event: E): E | null {
  let url: URL;
  try {
    url = new URL(event.url);
  } catch {
    return null; // fail closed
  }
  if (isExcludedAnalyticsPath(url.pathname)) return null;
  return { ...event, url: `${url.origin}${url.pathname}${keptUtm(url.searchParams)}` };
}
