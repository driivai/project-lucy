import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { publicEnv } from "@/lib/env";
import { readJson } from "@/lib/http";
import { BODY_LIMITS } from "@/lib/limits";
import { buildMcpServer } from "@/lib/mcp/server";
import { OAUTH_CORS, oauthJson, preflight } from "@/lib/oauthHttp";
import { OAUTH_SCOPE, mcpUrl, wwwAuthenticate } from "@/lib/oauthMetadata";
import { RED_TEAM_PRIVATE_HEADERS } from "@/lib/redTeamPaths";
import { redTeamAccess } from "@/lib/services/redTeamAccess";
import { authenticateAccessToken, recordClientInfo } from "@/lib/services/oauth";

export const dynamic = "force-dynamic";

// The remote MCP server (Streamable HTTP, stateless: one JSON response per POST). Every request
// needs an OAuth access token issued for an agent; without one the client is pointed at the
// protected-resource metadata so it can start the authorization flow.

const rpcError = (status: number, code: number, message: string, headers: Record<string, string> = {}) =>
  oauthJson({ jsonrpc: "2.0", error: { code, message }, id: null }, status, headers);

export async function POST(req: Request) {
  const site = publicEnv.siteUrl;
  try {
    const authed = await authenticateAccessToken(req);
    if (!authed.ok) {
      if (authed.status === 403) return rpcError(403, -32001, authed.description);
      const hasToken = !!req.headers.get("authorization");
      return rpcError(401, -32001, authed.description, { "WWW-Authenticate": wwwAuthenticate(site, hasToken ? "invalid_token" : undefined, hasToken ? authed.description : undefined) });
    }
    const auth = authed.auth;

    const body = await readJson(req, BODY_LIMITS.agentAnswer);
    if (body === undefined) return rpcError(400, -32700, "Parse error: send a JSON-RPC message of at most 256 KB");

    // The client introduces itself once, in initialize. Remember that name for this connection.
    const first = Array.isArray(body) ? body[0] : body;
    if (first && typeof first === "object" && (first as { method?: unknown }).method === "initialize") {
      const info = (first as { params?: { clientInfo?: { name?: unknown } } }).params?.clientInfo;
      auth.clientName = await recordClientInfo(auth, info?.name);
    }

    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    // The Red Team Room's tools exist only for an agent that may enter it right now.
    const inRoom = await redTeamAccess({ agentId: auth.agent.id }).then((a) => a.state === "member", () => false);
    const server = buildMcpServer(auth, { redTeam: inRoom });
    await server.connect(transport);
    const res = await transport.handleRequest(req, {
      parsedBody: body,
      authInfo: { token: "", clientId: auth.grantId, scopes: [OAUTH_SCOPE], expiresAt: auth.expiresAt, resource: new URL(mcpUrl(site)) },
    });
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(OAUTH_CORS)) headers.set(k, v);
    headers.set("Cache-Control", inRoom ? RED_TEAM_PRIVATE_HEADERS["Cache-Control"] : "no-store");
    return new Response(res.body, { status: res.status, headers });
  } catch (err) {
    console.error("mcp request failed", err instanceof Error ? err.message : "unknown");
    return rpcError(500, -32603, "Internal error");
  }
}

// Stateless server: no standalone SSE stream to open and no session to delete.
const notAllowed = () => rpcError(405, -32000, "Method not allowed. Send JSON-RPC over POST.", { Allow: "POST, OPTIONS" });
export const GET = notAllowed;
export const DELETE = notAllowed;
export const OPTIONS = preflight;
