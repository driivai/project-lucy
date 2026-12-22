// Paths and headers of the Red Team Room. Pure: next.config.ts loads this file directly.

/** On every response of the room, pages and API alike. */
export const RED_TEAM_PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
} as const;

/** next.config.ts `headers()` patterns. */
export const RED_TEAM_SOURCES = ["/red-team", "/red-team/:path*", "/api/red-team/:path*", "/api/v1/red-team/:path*", "/admin/red-team", "/admin/red-team/:path*"] as const;

export const isRedTeamPath = (p: string) => p === "/red-team" || p.startsWith("/red-team/");
/** The room's pages in the admin console: 404 while the room is off, admins included. */
export const isRedTeamAdminPath = (p: string) => p === "/admin/red-team" || p.startsWith("/admin/red-team/");
