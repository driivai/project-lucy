import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { buildCsp, newNonce } from "@/lib/csp";
import { apiError, payloadTooLarge } from "@/lib/http";
import { maxBodyBytes } from "@/lib/limits";
import { isRedTeamAdminPath, isRedTeamPath, RED_TEAM_PRIVATE_HEADERS } from "@/lib/redTeamPaths";
import { isCrossSiteRequest } from "@/lib/sameOrigin";
import { PAUSED_MESSAGES, blockedByReadOnly, fetchSiteFlags } from "@/lib/siteFlags";
import { redTeamAccess, redTeamEnabled } from "@/lib/services/redTeamAccess";

// 0. API routes: rejects request bodies whose Content-Length is over the cap (413),
//    cross-site cookie-authenticated writes (403, CSRF), and writes in read-only mode (503).
// 1. Sets a per-request nonce-based Content-Security-Policy on pages. Next.js reads
//    the CSP from the request headers and adds the nonce to its own scripts.
// 2. Refreshes the Supabase auth session cookie on page navigations.
// 3. Admin console (/admin/*): anyone who isn't an admin gets the site's normal 404 (same status,
//    headers and page as an unknown URL) before any admin page or metadata renders. Admin pages
//    also check on the server (requireAdminPage).
// 4. Red Team Room (/red-team/*): the same 404 for anyone the room's access check doesn't let in, and
//    for everyone while RED_TEAM_ENABLED is off. /red-team itself is the public request page. The
//    room's pages check again (requireRedTeamPage). Its responses are never stored or indexed.
const isMachinePath = (p: string) => p === "/mcp" || p.startsWith("/oauth/") || p.startsWith("/.well-known/oauth-");
const isAdminPath = (p: string) => p === "/admin" || p.startsWith("/admin/");
// Marks a gate's internal request for the not-found page. Honoured on admin and room paths only:
// those already answer 404 to everyone who isn't let in, so sending it yourself changes nothing, and
// it can't be used to force a 404 (or a second request) on any other page.
const NOT_FOUND_MARKER = "x-lucy-404";

export async function proxy(request: NextRequest) {
  // API: only the global request-size gate (no CSP nonce or session refresh needed).
  if (request.nextUrl.pathname.startsWith("/api/")) {
    if (["POST", "PUT", "PATCH"].includes(request.method)) {
      const limit = maxBodyBytes(request.nextUrl.pathname);
      const declared = Number(request.headers.get("content-length") ?? "0");
      if (Number.isFinite(declared) && declared > limit) return payloadTooLarge(limit);
    }
    // CSRF: cookie-authenticated writes must come from this site. The agent API (bearer keys) and
    // internal jobs (CRON_SECRET) don't use cookies, so they're exempt.
    const path = request.nextUrl.pathname;
    if (
      ["POST", "PUT", "PATCH", "DELETE"].includes(request.method) &&
      !path.startsWith("/api/v1/") &&
      !path.startsWith("/api/internal/") &&
      isCrossSiteRequest(request)
    ) {
      return apiError(403, "cross_site_request", "Cross-site requests are not allowed.");
    }
    // Read-only mode (admin kill switch): refuse every write except the admin console's.
    if (blockedByReadOnly(request.method, path) && (await fetchSiteFlags())["read_only_mode"] === true) {
      return apiError(503, "read_only", PAUSED_MESSAGES.readOnly, { "Retry-After": "300" });
    }
    return NextResponse.next();
  }

  // OAuth/MCP machine endpoints: token-authenticated JSON, no cookies, no page to protect.
  // They set their own strict CSP and size limits; skip the nonce and session work.
  if (isMachinePath(request.nextUrl.pathname)) return NextResponse.next();

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  const nonce = newNonce();
  const csp = buildCsp({
    nonce,
    supabaseUrl: url,
    dev: process.env.NODE_ENV === "development",
    https: (process.env.NEXT_PUBLIC_SITE_URL ?? "").startsWith("https://"),
  });
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const next = () => {
    const res = NextResponse.next({ request: { headers: requestHeaders } });
    res.headers.set("Content-Security-Policy", csp);
    return res;
  };

  const adminPath = isAdminPath(request.nextUrl.pathname);
  const roomPath = isRedTeamPath(request.nextUrl.pathname);

  if ((adminPath || roomPath) && request.headers.get(NOT_FOUND_MARKER) === "1") {
    const res = NextResponse.rewrite(new URL("/_lucy-not-found", request.url), { request: { headers: requestHeaders } });
    res.headers.set("Content-Security-Policy", csp);
    return res;
  }

  // The site's own 404 for this same URL, fetched through the marker above. A plain rewrite would
  // add an x-middleware-rewrite header that unknown URLs don't have, so we strip it here.
  // Admin and room paths only (the places this is called): every other unknown URL falls through to
  // Next's own 404 in the same request, with no second fetch.
  const notFound = async (): Promise<Response> => {
    try {
      const headers: Record<string, string> = { [NOT_FOUND_MARKER]: "1" };
      for (const h of ["accept", "accept-language", "user-agent", "rsc", "next-router-prefetch", "next-router-state-tree", "next-url"]) {
        const v = request.headers.get(h);
        if (v) headers[h] = v;
      }
      const res = await fetch(request.nextUrl.href, { headers, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(5000) });
      if (res.status === 404) {
        const out = new Headers(res.headers);
        for (const h of ["x-middleware-rewrite", "content-encoding", "content-length", "transfer-encoding"]) out.delete(h);
        return new Response(res.body, { status: 404, headers: out });
      }
    } catch {
      // fall through to a minimal 404
    }
    return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  };

  const privately = (res: Response): Response => {
    if (roomPath) for (const [k, v] of Object.entries(RED_TEAM_PRIVATE_HEADERS)) res.headers.set(k, v);
    return res;
  };
  if ((roomPath || isRedTeamAdminPath(request.nextUrl.pathname)) && !redTeamEnabled()) return privately(await notFound());

  let response = next();
  if (!url || !key) return adminPath || roomPath ? notFound() : response;

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        // Keep the cookie header Next forwards in sync with the refreshed session.
        requestHeaders.set("cookie", request.cookies.toString());
        response = next();
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
      },
    },
  });
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (adminPath && !(user && (await supabase.rpc("is_admin")).data === true)) return notFound();
  if (roomPath && request.nextUrl.pathname !== "/red-team") {
    // Any failure is a 404: never let someone in because the check didn't answer.
    const state = await redTeamAccess({ userId: user?.id ?? null }).then((a) => a.state, () => "none");
    if (state !== "member" && state !== "rules") return privately(await notFound());
  }
  return privately(response);
}

export const config = {
  // API: size gate only (JSON gets a strict static CSP from next.config.ts). Pages: skip static
  // assets and prefetches (they don't need a nonce).
  matcher: [
    "/api/:path*",
    // The admin gate runs for every admin request, prefetches included.
    "/admin",
    "/admin/:path*",
    // So does the Red Team Room's.
    "/red-team",
    "/red-team/:path*",
    {
      source: "/((?!api/|_next/static|_next/image|favicon.ico|\\.well-known/security\\.txt$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
