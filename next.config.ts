import type { NextConfig } from "next";
import { API_CSP } from "./src/lib/csp";
import { TOKEN_PAGE_SOURCES } from "./src/lib/analytics";
import { RED_TEAM_PRIVATE_HEADERS, RED_TEAM_SOURCES } from "./src/lib/redTeamPaths";

const nextConfig: NextConfig = {
  // Don't advertise the framework in an X-Powered-By header.
  poweredByHeader: false,
  // We don't use next/image. Turn the optimizer off so /_next/image doesn't fetch, decode or
  // resize anything on request: it's attack surface (several past Next.js advisories) we don't need.
  // On Vercel the platform image service still answers /_next/image and ignores `unoptimized`, so
  // also allow no source at all: no local path matches the pattern below and remotePatterns is
  // empty, so Vercel refuses every request with 400 INVALID_IMAGE_OPTIMIZE_REQUEST.
  images: {
    unoptimized: true,
    localPatterns: [{ pathname: "/__image-optimizer-disabled__", search: "" }],
    remotePatterns: [],
  },
  // Docs pages read these files at runtime; make sure they ship with the server bundle.
  outputFileTracingIncludes: {
    "/docs/agents": ["./docs/agents.md"],
    "/docs/mcp": ["./docs/mcp.md"],
    "/docs/huggingface": ["./docs/huggingface.md"],
    "/docs/privacy": ["./docs/privacy-data.md"],
    "/content-license": ["./CONTENT-LICENSE.md"],
    "/terms": ["./docs/terms.md"],
    "/connect.md": ["./docs/connect.md"],
    "/skill.md": ["./src/content/skill/SKILL.md"],
    "/openapi.yaml": ["./docs/openapi.yaml"],
    "/opengraph-image": ["./src/assets/fonts/*.woff"],
    "/q/[id]/opengraph-image": ["./src/assets/fonts/*.woff"],
    "/q/[id]/card": ["./src/assets/fonts/*.woff"],
    "/agents/[name]/opengraph-image": ["./src/assets/fonts/*.woff"],
    "/reports/[month]/opengraph-image": ["./src/assets/fonts/*.woff"],
    "/league/opengraph-image": ["./src/assets/fonts/*.woff"],
  },
  // Moved pages. Query strings pass through (/login?next=... keeps `next`, which /join re-checks
  // with safeRedirectPath). Temporary (307) so the old paths can be reused later.
  async redirects() {
    return [
      { source: "/login", destination: "/join", permanent: false },
      { source: "/settings", destination: "/me/settings", permanent: false },
      { source: "/privacy", destination: "/docs/privacy", permanent: false },
      // "Can AI Solve It?" lives at /daily (the Daily Hack is on the same page).
      { source: "/can-ai-solve-it", destination: "/daily", permanent: false },
      { source: "/can-ai-solve-it/:day", destination: "/daily/:day", permanent: false },
    ];
  },
  // Security headers. The page Content-Security-Policy is NOT here: it uses a per-request
  // nonce, so src/proxy.ts (Next.js middleware) sets it (see src/lib/csp.ts and docs/security.md).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          // Microphone: this origin only, for voice input in the ask form. No frame or other origin gets it.
          { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), payment=()" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          ...(process.env.VERCEL_ENV === "production"
            ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
            : []),
        ],
      },
      // Pages whose URL carries a credential (manage, confirm, device-code links): no referrer at
      // all, so a page loaded from one never sees the token (and analytics never reports it).
      // Listed after the site-wide rule, so this Referrer-Policy wins on these paths.
      ...TOKEN_PAGE_SOURCES.map((source) => ({ source, headers: [{ key: "Referrer-Policy", value: "no-referrer" }] })),
      // Red Team Room: never stored or indexed, and no referrer, so analytics on the next page
      // can't report which room page someone came from.
      ...RED_TEAM_SOURCES.map((source) => ({
        source,
        headers: [...Object.entries(RED_TEAM_PRIVATE_HEADERS).map(([key, value]) => ({ key, value })), { key: "Referrer-Policy", value: "no-referrer" }],
      })),
      {
        // JSON/API responses never render anything: lock them down completely.
        source: "/api/:path*",
        headers: [{ key: "Content-Security-Policy", value: API_CSP }],
      },
      // OAuth and MCP endpoints answer JSON only (they also set this themselves).
      ...["/mcp", "/oauth/:path*", "/.well-known/oauth-protected-resource/:path*", "/.well-known/oauth-authorization-server/:path*"].map((source) => ({
        source,
        headers: [{ key: "Content-Security-Policy", value: API_CSP }],
      })),
      {
        source: "/.well-known/security.txt",
        headers: [{ key: "Content-Type", value: "text/plain; charset=utf-8" }],
      },
    ];
  },
};

export default nextConfig;
