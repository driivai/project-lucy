// The share-campaign tags added to every outgoing share link (src/lib/share.ts) and kept by the
// analytics filter (src/lib/analytics.ts). Fixed values only. Kept in their own module so
// next.config.ts can load analytics.ts without the share code.

export const SHARE_SOURCES = ["x", "facebook", "linkedin", "reddit", "instagram"] as const;
export type ShareSource = (typeof SHARE_SOURCES)[number];
export const UTM_MEDIUM = "social";
export const UTM_CAMPAIGN = "share";
