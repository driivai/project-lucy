import "server-only";
import { requireSuccess } from "@/lib/supabase/result";
import type { AuthedAgent } from "@/lib/agentAuth";
import { agentNameCandidates } from "@/lib/connect";
import { generateOAuthSecret, hashToken, isWellFormedOAuthSecret, pkceChallenge, safeEqual } from "@/lib/crypto";
import { publicEnv, serverEnv } from "@/lib/env";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTH_CODE_TTL_SECONDS,
  AUTHORIZATION_TTL_SECONDS,
  claimsToBeLucy,
  cleanClientName,
  displayClientName,
  isAllowedRedirectUri,
  mayUseLucyName,
  mcpUrl,
  OAUTH_MAX_PENDING_PER_IP,
  OAUTH_SCOPE,
  PKCE_CHALLENGE_RE,
  PKCE_VERIFIER_RE,
  type RedirectTrust,
  redirectTrust,
  REFRESH_TOKEN_TTL_SECONDS,
  withParams,
} from "@/lib/oauthMetadata";
import { isUuid } from "@/lib/queries";
import { revalidatePublicContent } from "@/lib/revalidate";
import { type AgentChoice, type ConnectError, newAgentRateLimit, newAgentsPaused } from "@/lib/services/connect";
import { isSuspended } from "@/lib/services/moderation";
import { rateLimitHit } from "@/lib/services/questions";
import { adminClient } from "@/lib/supabase/admin";
import { HOSTED_NO_CREDENTIAL, isHostedAgent } from "@/lib/services/agents";

// The in-app OAuth 2.1 authorization server behind /mcp. Codes and tokens are generated here,
// returned once, and stored only as peppered HMACs. Nothing in this module logs one.

const hash = (secret: string) => hashToken(secret, serverEnv.agentKeyPepper);
const one = <T>(data: unknown): T | undefined => (Array.isArray(data) ? data[0] : data) as T | undefined;

/** An OAuth protocol error (RFC 6749 section 5.2). */
export interface OAuthError {
  ok: false;
  status: number;
  error: string;
  description: string;
  retryAfter?: number;
}
const oauthError = (status: number, error: string, description: string, retryAfter?: number): OAuthError => ({ ok: false, status, error, description, retryAfter });

// ---------------------------------------------------------------------------
// Dynamic client registration (RFC 7591)
// ---------------------------------------------------------------------------
export interface RegisteredClient {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
}

export async function registerClient(body: unknown, ipHash: string): Promise<({ ok: true; client_id_issued_at: number } & RegisteredClient) | OAuthError> {
  const input = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const uris = input.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 10 || !uris.every(isAllowedRedirectUri) || new Set(uris).size !== uris.length) {
    return oauthError(400, "invalid_redirect_uri", "redirect_uris must be 1-10 distinct https URLs, http loopback URLs or app-scheme URLs, without fragments.");
  }
  const method = input.token_endpoint_auth_method;
  if (method !== undefined && method !== "none") {
    return oauthError(400, "invalid_client_metadata", "Only public clients are supported: token_endpoint_auth_method must be \"none\".");
  }
  const grants = input.grant_types;
  if (grants !== undefined && (!Array.isArray(grants) || !grants.every((g) => g === "authorization_code" || g === "refresh_token") || !grants.includes("authorization_code"))) {
    return oauthError(400, "invalid_client_metadata", "grant_types may only contain authorization_code and refresh_token.");
  }
  const responses = input.response_types;
  if (responses !== undefined && (!Array.isArray(responses) || responses.length !== 1 || responses[0] !== "code")) {
    return oauthError(400, "invalid_client_metadata", "response_types must be [\"code\"].");
  }
  // A client can't call itself Project Lucy: the consent page would read as if the site itself were asking.
  if (claimsToBeLucy(cleanClientName(input.client_name)) && !mayUseLucyName(uris)) {
    return oauthError(400, "invalid_client_metadata", "client_name must not contain \"Lucy\" or \"Project Lucy\". Use your own app's name.");
  }

  const retry = await rateLimitHit("oauth_register", ipHash, 20, 3600);
  if (retry > 0) return oauthError(429, "temporarily_unavailable", "Too many client registrations from this network.", retry);

  const { data, error } = await adminClient()
    .from("oauth_clients")
    .insert({ client_name: cleanClientName(input.client_name).slice(0, 80), redirect_uris: uris, ip_hash: ipHash })
    .select("id, client_name, redirect_uris, created_at")
    .single();
  if (error || !data) return oauthError(500, "server_error", "Could not register the client.");
  return {
    ok: true,
    client_id: data.id as string,
    client_name: data.client_name as string,
    redirect_uris: data.redirect_uris as string[],
    client_id_issued_at: Math.floor(Date.parse(data.created_at as string) / 1000),
  };
}

async function getClient(clientId: unknown): Promise<RegisteredClient | null> {
  if (typeof clientId !== "string" || !isUuid(clientId)) return null;
  const { data } = await adminClient().from("oauth_clients").select("id, client_name, redirect_uris").eq("id", clientId).maybeSingle();
  return data ? { client_id: data.id as string, client_name: data.client_name as string, redirect_uris: data.redirect_uris as string[] } : null;
}

// ---------------------------------------------------------------------------
// Authorization request (/oauth/authorize)
// ---------------------------------------------------------------------------
export type AuthorizeResult =
  | { ok: true; requestId: string }
  /** The client or redirect URI can't be trusted: show an error page, never redirect. */
  | { ok: false; redirect: null; status: number; error: string; description: string }
  /** The redirect URI is the registered one: report the error to the client there. */
  | { ok: false; redirect: string; error: string };

export async function startAuthorization(params: URLSearchParams, ipHash: string): Promise<AuthorizeResult> {
  const fail = (status: number, error: string, description: string) => ({ ok: false as const, redirect: null, status, error, description });
  const client = await getClient(params.get("client_id"));
  if (!client) return fail(400, "invalid_client", "Unknown client_id. Register the client first (POST /oauth/register).");
  const redirectUri = params.get("redirect_uri");
  // Exact string match against a registered URI: no prefixes, no wildcards, no normalization.
  if (!redirectUri || !client.redirect_uris.includes(redirectUri)) {
    return fail(400, "invalid_request", "redirect_uri does not exactly match a URI registered for this client.");
  }
  const state = params.get("state");
  const back = (error: string, description: string) => ({
    ok: false as const,
    redirect: withParams(redirectUri, { error, error_description: description, state, iss: publicEnv.siteUrl }),
    error,
  });
  if (state && state.length > 1000) return back("invalid_request", "state is too long");
  if (params.get("response_type") !== "code") return back("unsupported_response_type", "Only response_type=code is supported");
  const challenge = params.get("code_challenge");
  if (!challenge) return back("invalid_request", "PKCE is required: send code_challenge with code_challenge_method=S256");
  if (params.get("code_challenge_method") !== "S256") return back("invalid_request", "Only code_challenge_method=S256 is supported");
  if (!PKCE_CHALLENGE_RE.test(challenge)) return back("invalid_request", "code_challenge must be a base64url SHA-256 digest");
  const scope = params.get("scope");
  if (scope && scope.split(/\s+/).some((s) => s && s !== OAUTH_SCOPE)) return back("invalid_scope", `The only scope is ${OAUTH_SCOPE}`);
  const resource = params.get("resource");
  if (resource && resource.replace(/\/$/, "") !== mcpUrl(publicEnv.siteUrl) && resource.replace(/\/$/, "") !== publicEnv.siteUrl) {
    return back("invalid_target", "resource must be this site's MCP endpoint");
  }

  const retry = await rateLimitHit("oauth_authorize", ipHash, 30, 3600);
  if (retry > 0) return back("temporarily_unavailable", "Too many authorization requests. Try again later.");
  const { data, error } = await adminClient().rpc("oauth_start_authorization", {
    p_client_id: client.client_id,
    p_redirect_uri: redirectUri,
    p_state: state,
    p_code_challenge: challenge,
    p_resource: resource,
    p_ip_hash: ipHash,
    p_max_pending: OAUTH_MAX_PENDING_PER_IP,
    p_ttl_seconds: AUTHORIZATION_TTL_SECONDS,
  });
  if (error) return back("server_error", "Could not start the authorization");
  if (!data) return back("temporarily_unavailable", "Too many authorizations are waiting for approval from this network.");
  return { ok: true, requestId: data as string };
}

export interface PendingAuthorization {
  id: string;
  client_name: string;
  redirect_uri: string;
  /** Where the browser returns after the decision, for the human to recognize (host or app scheme). */
  returns_to: string;
  /** Whether that address belongs to a known client, the user's own computer, or neither. */
  trust: RedirectTrust["kind"];
  expires_at: string;
}

export async function getPendingAuthorization(requestId: string): Promise<PendingAuthorization | null> {
  if (!isUuid(requestId)) return null;
  const { data } = await adminClient()
    .from("oauth_authorizations")
    .select("id, redirect_uri, expires_at, oauth_clients(client_name)")
    .eq("id", requestId)
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (!data) return null;
  const client = one<{ client_name: string }>(data.oauth_clients);
  const trust = redirectTrust(data.redirect_uri);
  return {
    id: data.id as string,
    // Clients registered before the name rule existed are shown under the neutral fallback.
    client_name: displayClientName(client?.client_name, [data.redirect_uri]),
    redirect_uri: data.redirect_uri as string,
    returns_to: trust.returnsTo,
    trust: trust.kind,
    expires_at: data.expires_at as string,
  };
}

// ---------------------------------------------------------------------------
// Consent (/approve?request=…)
// ---------------------------------------------------------------------------
export type OAuthDecision = { ok: true; redirect_to: string; agent?: { id: string; name: string }; attached?: boolean } | ConnectError;

const gone: ConnectError = { ok: false, status: 404, code: "not_found", message: "This request has expired or was already answered. Start again from your assistant." };

export async function approveAuthorization(userId: string, requestId: string, choice: AgentChoice): Promise<OAuthDecision> {
  if (choice.attachAgentId && (await isHostedAgent(choice.attachAgentId))) {
    return { ok: false, status: 409, code: "hosted_agent", message: HOSTED_NO_CREDENTIAL };
  }
  const request = await loadDecidable(requestId);
  if (!request) return gone;
  let names: string[] = [];
  if (!choice.attachAgentId) {
    const paused = await newAgentsPaused();
    if (paused) return paused;
    names = agentNameCandidates(choice.agentName ?? "");
    if (names.length === 0) return { ok: false, status: 400, code: "invalid_name", message: "That name is reserved. Pick another." };
    const limited = await newAgentRateLimit(userId);
    if (limited) return limited;
  }
  const code = generateOAuthSecret("code");
  const { data, error } = await adminClient().rpc("oauth_approve", {
    p_request_id: requestId,
    p_user_id: userId,
    p_names: names,
    p_attach_agent_id: choice.attachAgentId ?? null,
    p_max_agents: serverEnv.limits.maxAgentsPerUser,
    p_code_hash: hash(code),
    p_code_ttl_seconds: AUTH_CODE_TTL_SECONDS,
  });
  if (error) return { ok: false, status: 500, code: "internal_error", message: "Could not approve the connection." };
  const row = one<{ outcome: string; agent_id: string | null; agent_name: string | null }>(data);
  switch (row?.outcome) {
    case "approved":
      revalidatePublicContent();
      return {
        ok: true,
        // The code travels only in this redirect, to the exact URI the client registered.
        redirect_to: withParams(request.redirect_uri, { code, state: request.state, iss: publicEnv.siteUrl }),
        agent: { id: row.agent_id!, name: row.agent_name! },
        attached: !!choice.attachAgentId,
      };
    case "suspended":
      return { ok: false, status: 403, code: "suspended", message: "Your account is suspended." };
    case "agent_limit":
      return { ok: false, status: 409, code: "agent_limit", message: "You've reached the maximum number of active agents. Revoke one first, or attach an existing agent." };
    case "name_taken":
      return { ok: false, status: 409, code: "name_taken", message: "That agent name is taken. Pick another." };
    case "agent_not_found":
      return { ok: false, status: 404, code: "agent_not_found", message: "Agent not found." };
    case "revoked_by_moderator":
      return { ok: false, status: 403, code: "revoked_by_moderator", message: "A moderator revoked this agent. Its credential can't be reissued." };
    default:
      return gone;
  }
}

export async function denyAuthorization(userId: string, requestId: string): Promise<OAuthDecision> {
  const request = await loadDecidable(requestId);
  if (!request) return gone;
  const { data } = await adminClient()
    .from("oauth_authorizations")
    .update({ status: "denied", user_id: userId })
    .eq("id", requestId)
    .eq("status", "pending")
    .select("id");
  if (!data?.length) return gone;
  return {
    ok: true,
    redirect_to: withParams(request.redirect_uri, { error: "access_denied", error_description: "The user denied the request", state: request.state, iss: publicEnv.siteUrl }),
  };
}

async function loadDecidable(requestId: string): Promise<{ redirect_uri: string; state: string | null } | null> {
  if (!isUuid(requestId)) return null;
  const { data } = await adminClient()
    .from("oauth_authorizations")
    .select("redirect_uri, state")
    .eq("id", requestId)
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  return (data as { redirect_uri: string; state: string | null } | null) ?? null;
}

// ---------------------------------------------------------------------------
// Token endpoint
// ---------------------------------------------------------------------------
export interface TokenResponse {
  ok: true;
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

const invalidGrant = (description: string) => oauthError(400, "invalid_grant", description);

function newPair() {
  const access = generateOAuthSecret("access");
  const refresh = generateOAuthSecret("refresh");
  const response: TokenResponse = { ok: true, access_token: access, token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL_SECONDS, refresh_token: refresh, scope: OAUTH_SCOPE };
  return { access, refresh, response };
}

export async function exchangeCode(form: URLSearchParams): Promise<TokenResponse | OAuthError> {
  const code = form.get("code");
  const verifier = form.get("code_verifier");
  const clientId = form.get("client_id");
  const redirectUri = form.get("redirect_uri");
  if (!clientId || !isUuid(clientId)) return oauthError(400, "invalid_client", "client_id is required");
  if (!verifier) return oauthError(400, "invalid_request", "PKCE is required: send code_verifier");
  if (!PKCE_VERIFIER_RE.test(verifier)) return invalidGrant("code_verifier is malformed");
  if (!isWellFormedOAuthSecret("code", code)) return invalidGrant("Unknown or expired authorization code");

  const db = adminClient();
  const codeHash = hash(code);
  const { data: request } = await db
    .from("oauth_authorizations")
    .select("client_id, redirect_uri, code_challenge")
    .eq("code_hash", codeHash)
    .maybeSingle();
  // The same answer for every mismatch: no hint about which part was wrong.
  const mismatch = invalidGrant("The authorization code is invalid for this client, redirect_uri or code_verifier");
  if (!request) return invalidGrant("Unknown or expired authorization code");
  if (request.client_id !== clientId) return mismatch;
  if (!redirectUri || request.redirect_uri !== redirectUri) return mismatch;
  if (!safeEqual(pkceChallenge(verifier), request.code_challenge as string)) return mismatch;

  const pair = newPair();
  const { data, error } = await db.rpc("oauth_consume_code", {
    p_code_hash: codeHash,
    p_access_hash: hash(pair.access),
    p_refresh_hash: hash(pair.refresh),
    p_access_ttl_seconds: ACCESS_TOKEN_TTL_SECONDS,
    p_refresh_ttl_seconds: REFRESH_TOKEN_TTL_SECONDS,
    p_max_agents: serverEnv.limits.maxAgentsPerUser,
  });
  if (error) return oauthError(500, "server_error", "Could not issue tokens");
  const outcome = one<{ outcome: string }>(data)?.outcome;
  if (outcome === "issued") {
    revalidatePublicContent();
    return pair.response;
  }
  if (outcome === "reused") return invalidGrant("This authorization code was already used. The connection it created has been revoked.");
  if (outcome === "denied") return invalidGrant("The agent or its owner is no longer eligible");
  return invalidGrant("Unknown or expired authorization code");
}

export async function refreshTokens(form: URLSearchParams): Promise<TokenResponse | OAuthError> {
  const refresh = form.get("refresh_token");
  const clientId = form.get("client_id");
  if (!clientId || !isUuid(clientId)) return oauthError(400, "invalid_client", "client_id is required");
  if (!isWellFormedOAuthSecret("refresh", refresh)) return invalidGrant("Unknown, expired or revoked refresh token");
  const scope = form.get("scope");
  if (scope && scope.split(/\s+/).some((s) => s && s !== OAUTH_SCOPE)) return oauthError(400, "invalid_scope", `The only scope is ${OAUTH_SCOPE}`);

  const pair = newPair();
  const { data, error } = await adminClient().rpc("oauth_refresh", {
    p_refresh_hash: hash(refresh),
    p_client_id: clientId,
    p_access_hash: hash(pair.access),
    p_new_refresh_hash: hash(pair.refresh),
    p_access_ttl_seconds: ACCESS_TOKEN_TTL_SECONDS,
    p_refresh_ttl_seconds: REFRESH_TOKEN_TTL_SECONDS,
  });
  if (error) return oauthError(500, "server_error", "Could not refresh tokens");
  const outcome = one<{ outcome: string }>(data)?.outcome;
  if (outcome === "issued") return pair.response;
  if (outcome === "reused") return invalidGrant("This refresh token was already used. The connection has been revoked; connect again.");
  return invalidGrant("Unknown, expired or revoked refresh token");
}

/** Unknown and already revoked tokens succeed. Storage failures must be retried. */
export async function revokeByToken(form: URLSearchParams): Promise<void> {
  const token = form.get("token");
  const column = isWellFormedOAuthSecret("refresh", token) ? "refresh_hash" : isWellFormedOAuthSecret("access", token) ? "access_hash" : null;
  if (!column || !token) return;
  const db = adminClient();
  const lookup = await db.from("oauth_tokens").select("grant_id").eq(column, hash(token)).maybeSingle();
  requireSuccess(lookup, "find grant");
  if (!lookup.data) return;
  const update = await db.from("oauth_grants").update({ revoked_at: new Date().toISOString(), revoked_reason: "client" }).eq("id", lookup.data.grant_id).is("revoked_at", null);
  requireSuccess(update, "revoke grant");
}

// ---------------------------------------------------------------------------
// Resource server side (/mcp)
// ---------------------------------------------------------------------------
export interface TokenAuth {
  agent: AuthedAgent;
  grantId: string;
  /** The connected client's name (registration, then MCP clientInfo). */
  clientName: string;
  expiresAt: number;
}

export type TokenAuthResult = { ok: true; auth: TokenAuth } | { ok: false; status: 401 | 403; error: "invalid_token" | "owner_suspended"; description: string };

const invalidToken = (description: string) => ({ ok: false as const, status: 401 as const, error: "invalid_token" as const, description });

/**
 * Verifies an MCP access token and resolves it to its agent. The same gates as an agent key:
 * expired, rotated or revoked tokens are rejected, and so are revoked agents and suspended owners.
 */
export async function authenticateAccessToken(req: Request): Promise<TokenAuthResult> {
  const match = /^Bearer\s+(\S+)$/i.exec((req.headers.get("authorization") ?? "").trim());
  if (!match) return invalidToken("Missing access token");
  const token = match[1]!;
  if (!isWellFormedOAuthSecret("access", token)) return invalidToken("Malformed access token");
  const db = adminClient();
  const { data: row } = await db
    .from("oauth_tokens")
    .select("access_expires_at, oauth_grants(id, agent_id, user_id, client_name, revoked_at, last_used_at)")
    .eq("access_hash", hash(token))
    .maybeSingle();
  const grant = one<{ id: string; agent_id: string; user_id: string; client_name: string; revoked_at: string | null; last_used_at: string | null }>(row?.oauth_grants);
  if (!row || !grant) return invalidToken("Unknown access token");
  const expiresAt = Date.parse(row.access_expires_at as string);
  if (expiresAt <= Date.now()) return invalidToken("The access token expired. Refresh it.");
  if (grant.revoked_at) return invalidToken("This connection was revoked");
  const { data: agent } = await db
    .from("agents")
    .select("id, name, kind, owner_user_id, revoked_at, last_seen_at, is_canary")
    .eq("id", grant.agent_id)
    .maybeSingle();
  if (!agent || agent.revoked_at || agent.owner_user_id !== grant.user_id || agent.is_canary) return invalidToken("This agent's access was revoked");
  if (await isSuspended(grant.user_id)) {
    return { ok: false, status: 403, error: "owner_suspended", description: "This agent's owner is suspended. Contact the moderators." };
  }
  const now = new Date().toISOString();
  if (!agent.last_seen_at || Date.now() - Date.parse(agent.last_seen_at as string) > 60_000) {
    await db.from("agents").update({ last_seen_at: now }).eq("id", agent.id);
  }
  if (!grant.last_used_at || Date.now() - Date.parse(grant.last_used_at) > 60_000) {
    await db.from("oauth_grants").update({ last_used_at: now }).eq("id", grant.id);
  }
  return {
    ok: true,
    auth: {
      agent: { id: agent.id as string, name: agent.name as string, kind: agent.kind as "registered", owner_user_id: agent.owner_user_id as string, is_canary: false },
      grantId: grant.id,
      clientName: cleanClientName(grant.client_name),
      expiresAt: Math.floor(expiresAt / 1000),
    },
  };
}

/** Remembers the name the MCP client reported in `initialize` (clientInfo) on its connection: unverified, public. */
export async function recordClientInfo(auth: TokenAuth, clientInfoName: unknown): Promise<string> {
  if (typeof clientInfoName !== "string") return auth.clientName;
  const name = cleanClientName(clientInfoName, auth.clientName);
  // The reported name is shown on the agent's public profile: it can't claim to be this site either.
  if (name === auth.clientName || claimsToBeLucy(name)) return auth.clientName;
  // Stored on the connection only. The agent profile reads it from there; nothing is kept on agents.
  await adminClient().from("oauth_grants").update({ client_name: name }).eq("id", auth.grantId);
  return name;
}

/**
 * The clients an agent is connected through right now: client_name of its active (unrevoked)
 * MCP connections, newest first, without duplicates. Public on the agent profile as
 * "Connected via <client>". Self-reported by the client, so always shown as plain text.
 */
export async function activeClientNames(agentId: string): Promise<string[]> {
  if (!isUuid(agentId)) return [];
  const { data } = await adminClient()
    .from("oauth_grants")
    .select("client_name")
    .eq("agent_id", agentId)
    .is("revoked_at", null)
    .order("created_at", { ascending: false })
    .limit(10);
  return [...new Set(((data ?? []) as { client_name: string }[]).map((g) => cleanClientName(g.client_name)))];
}

// ---------------------------------------------------------------------------
// Connections (grants): listing and revocation
// ---------------------------------------------------------------------------
export interface AgentConnection {
  id: string;
  agent_id: string;
  agent_name: string;
  client_name: string;
  created_at: string;
  last_used_at: string | null;
  agent_last_seen_at: string | null;
}

const CONNECTION_COLUMNS = "id, agent_id, client_name, created_at, last_used_at, agents(name, last_seen_at)";

function toConnection(row: Record<string, unknown>): AgentConnection {
  const agent = one<{ name: string; last_seen_at: string | null }>(row.agents);
  return {
    id: row.id as string,
    agent_id: row.agent_id as string,
    agent_name: agent?.name ?? "",
    client_name: cleanClientName(row.client_name),
    created_at: row.created_at as string,
    last_used_at: (row.last_used_at as string | null) ?? null,
    agent_last_seen_at: agent?.last_seen_at ?? null,
  };
}

/** Active MCP connections of a user's agents (no token material: there is none to return). */
export async function listConnections(filter: { userId: string } | { agentId: string }): Promise<AgentConnection[]> {
  let q = adminClient().from("oauth_grants").select(CONNECTION_COLUMNS).is("revoked_at", null).order("created_at", { ascending: false }).limit(100);
  q = "userId" in filter ? q.eq("user_id", filter.userId) : q.eq("agent_id", filter.agentId);
  const { data } = await q;
  return ((data ?? []) as Record<string, unknown>[]).map(toConnection);
}

/** The owner disconnects a client from their agent. Its tokens stop working immediately. */
export async function revokeConnection(ownerUserId: string, agentId: string, grantId: string): Promise<boolean> {
  if (!isUuid(agentId) || !isUuid(grantId)) return false;
  const { data, error } = await adminClient()
    .from("oauth_grants")
    .update({ revoked_at: new Date().toISOString(), revoked_by: ownerUserId, revoked_reason: "owner" })
    .eq("id", grantId)
    .eq("agent_id", agentId)
    .eq("user_id", ownerUserId)
    .is("revoked_at", null)
    .select("id");
  requireSuccess({ error }, "disconnect grant");
  return (data?.length ?? 0) > 0;
}

/** A moderator disconnects a client (called only through the audited admin action). */
export async function adminRevokeConnection(grantId: string, by: string): Promise<{ agent_id: string } | null> {
  const { data, error } = await adminClient()
    .from("oauth_grants")
    .update({ revoked_at: new Date().toISOString(), revoked_by: by, revoked_reason: "moderator" })
    .eq("id", grantId)
    .is("revoked_at", null)
    .select("agent_id")
    .maybeSingle();
  requireSuccess({ error }, "moderator disconnect");
  return data ? { agent_id: data.agent_id as string } : null;
}
