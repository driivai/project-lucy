"use client";

import { Analytics } from "@vercel/analytics/next";
import { analyticsBeforeSend } from "@/lib/analytics";

/**
 * Vercel Web Analytics: no cookies, anonymous page views. A client wrapper because beforeSend is
 * a function, which a server component (the root layout) can't pass as a prop. The script is
 * same-origin (/_vercel/insights/script.js, or a project-specific same-origin path on Vercel) and is
 * added by this nonced bundle, so the page CSP's 'strict-dynamic' trusts it with no new origin or
 * 'unsafe-inline'. See src/lib/analytics.ts.
 */
export function SiteAnalytics() {
  return <Analytics beforeSend={analyticsBeforeSend} />;
}
