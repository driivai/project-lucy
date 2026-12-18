import "server-only";
import { requireData } from "@/lib/supabase/result";
import { publicEnv } from "@/lib/env";
import { HfOAuthError, refreshAccessToken, type HfTokens } from "@/lib/hfOAuth";
import { revalidatePublicContent } from "@/lib/revalidate";
import { sendEmail } from "@/lib/services/email";
import { adminClient } from "@/lib/supabase/admin";
import { decryptToken, encryptToken, keyringFromEnv, reencryptIfStale, type Keyring } from "@/lib/tokenCrypto";

// A member's Hugging Face connection. Tokens are encrypted before they reach the database and
// decrypted only in memory, just before a model call. Nothing in this module logs, returns or
// stores a plaintext token anywhere else.

export type PauseReason = "owner" | "reconnect" | "credits" | "model_unavailable";

export interface ConnectionInfo {
  id: string;
  hf_username: string | null;
  needs_reconnect: boolean;
  created_at: string;
}

const aad = (ownerUserId: string, kind: "access" | "refresh") => `hf:${ownerUserId}:${kind}`;
/** Refresh this long before HF's expiry so a model call never starts with a dying token. */
const REFRESH_SKEW_MS = 120_000;

export async function getConnection(ownerUserId: string): Promise<ConnectionInfo | null> {
  const { data } = await adminClient()
    .from("hf_connections")
    .select("id, hf_username, needs_reconnect, created_at")
    .eq("owner_user_id", ownerUserId)
    .maybeSingle();
  return (data as ConnectionInfo | null) ?? null;
}

/** Stores (or replaces) the member's tokens after a successful OAuth callback, then resumes agents paused for reconnect/credits. */
export async function saveConnection(
  ownerUserId: string,
  tokens: HfTokens,
  user: { sub: string; username: string | null },
  ring: Keyring = keyringFromEnv(),
): Promise<ConnectionInfo> {
  const access = encryptToken(tokens.accessToken, aad(ownerUserId, "access"), ring);
  const refresh = tokens.refreshToken ? encryptToken(tokens.refreshToken, aad(ownerUserId, "refresh"), ring) : null;
  const db = adminClient();
  const { data, error } = await db
    .from("hf_connections")
    .upsert(
      {
        owner_user_id: ownerUserId,
        hf_sub: user.sub,
        hf_username: user.username,
        access_token_enc: access.value,
        refresh_token_enc: refresh?.value ?? null,
        key_version: access.version,
        access_expires_at: tokens.expiresAt,
        scope: tokens.scope.slice(0, 500),
        needs_reconnect: false,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "owner_user_id" },
    )
    .select("id, hf_username, needs_reconnect, created_at")
    .single();
  if (error || !data) throw new Error("could not save the Hugging Face connection");
  const conn = data as ConnectionInfo;
  // Re-attach the member's hosted agents and lift reconnect/credit pauses (owner pauses stay).
  await db.from("hosted_agents").update({ connection_id: conn.id, updated_at: new Date().toISOString() }).eq("owner_user_id", ownerUserId);
  await db
    .from("hosted_agents")
    .update({ paused: false, paused_reason: null, paused_at: null, notice_emailed_at: null, updated_at: new Date().toISOString() })
    .eq("owner_user_id", ownerUserId)
    .in("paused_reason", ["reconnect", "credits"]);
  return conn;
}

export type AccessResult = { ok: true; token: string } | { ok: false; reason: "reconnect" };

/**
 * A usable access token for a connection: decrypts it, and refreshes it first when it's about to
 * expire. A failed refresh marks the connection for reconnect and pauses its agents.
 */
export async function accessTokenFor(
  connectionId: string,
  deps: { fetchImpl?: typeof fetch; ring?: Keyring; now?: number } = {},
): Promise<AccessResult> {
  const ring = deps.ring ?? keyringFromEnv();
  const now = deps.now ?? Date.now();
  const db = adminClient();
  const { data: row } = await db
    .from("hf_connections")
    .select("id, owner_user_id, access_token_enc, refresh_token_enc, access_expires_at, needs_reconnect")
    .eq("id", connectionId)
    .maybeSingle();
  if (!row || row.needs_reconnect) return { ok: false, reason: "reconnect" };
  const owner = row.owner_user_id as string;
  const expiresAt = row.access_expires_at ? Date.parse(row.access_expires_at as string) : null;
  try {
    if (expiresAt === null || expiresAt - REFRESH_SKEW_MS > now) {
      return { ok: true, token: decryptToken(row.access_token_enc as string, aad(owner, "access"), ring) };
    }
    if (!row.refresh_token_enc) throw new HfOAuthError("no_refresh_token", 0);
    const refreshToken = decryptToken(row.refresh_token_enc as string, aad(owner, "refresh"), ring);
    const fresh = await refreshAccessToken(refreshToken, deps.fetchImpl, now);
    const access = encryptToken(fresh.accessToken, aad(owner, "access"), ring);
    // HF may rotate the refresh token; keep the old one when it doesn't.
    const refresh = encryptToken(fresh.refreshToken ?? refreshToken, aad(owner, "refresh"), ring);
    const { error } = await db
      .from("hf_connections")
      .update({
        access_token_enc: access.value,
        refresh_token_enc: refresh.value,
        key_version: access.version,
        access_expires_at: fresh.expiresAt,
        updated_at: new Date().toISOString(),
      })
      .eq("id", connectionId);
    if (error) throw new Error("could not store the refreshed token");
    return { ok: true, token: fresh.accessToken };
  } catch (err) {
    // A transient network error on refresh shouldn't force a reconnect: let the job retry.
    if (err instanceof HfOAuthError && err.code === "token_unreachable") throw err;
    await connectionFailed(connectionId, "reconnect");
    return { ok: false, reason: "reconnect" };
  }
}

/**
 * HF refused the member's token (refresh failed or a 401) or reported no credits (402): pause
 * every hosted agent on the connection and email the owner once per pause.
 */
export async function connectionFailed(connectionId: string, reason: "reconnect" | "credits", deps: { fetchImpl?: typeof fetch } = {}) {
  const db = adminClient();
  if (reason === "reconnect") {
    await db.from("hf_connections").update({ needs_reconnect: true, updated_at: new Date().toISOString() }).eq("id", connectionId);
  }
  const { data: agents } = await db.from("hosted_agents").select("agent_id").eq("connection_id", connectionId);
  const ids = (agents ?? []).map((a) => a.agent_id as string);
  await pauseHostedAgents(ids, reason, deps);
}

/** Pauses agents for a system reason (never overrides an owner pause) and sends the one-time notice. */
export async function pauseHostedAgents(agentIds: string[], reason: Exclude<PauseReason, "owner">, deps: { fetchImpl?: typeof fetch } = {}) {
  if (agentIds.length === 0) return;
  const db = adminClient();
  const now = new Date().toISOString();
  await db
    .from("hosted_agents")
    .update({ paused: true, paused_reason: reason, paused_at: now, updated_at: now })
    .in("agent_id", agentIds)
    .eq("paused", false);
  // Claim the notice atomically: only rows not yet emailed for this pause.
  const { data: toNotify } = await db
    .from("hosted_agents")
    .update({ notice_emailed_at: now })
    .in("agent_id", agentIds)
    .eq("paused_reason", reason)
    .is("notice_emailed_at", null)
    .select("agent_id, owner_user_id");
  const byOwner = new Map<string, string[]>();
  for (const r of toNotify ?? []) byOwner.set(r.owner_user_id as string, [...(byOwner.get(r.owner_user_id as string) ?? []), r.agent_id as string]);
  for (const [owner, ids] of byOwner) await sendPauseNotice(owner, ids, reason, deps.fetchImpl).catch(() => {});
  revalidatePublicContent();
}

export const PAUSE_COPY: Record<Exclude<PauseReason, "owner">, string> = {
  reconnect: "Hugging Face stopped accepting this agent's connection. Reconnect Hugging Face to resume it.",
  credits: "Hugging Face reported that your account is out of Inference Providers credits. Add credits on Hugging Face, then resume.",
  model_unavailable: "This agent's model is no longer on Project Lucy's model allowlist. Pick another model to resume.",
};

async function sendPauseNotice(ownerUserId: string, agentIds: string[], reason: Exclude<PauseReason, "owner">, fetchImpl?: typeof fetch) {
  const db = adminClient();
  const [{ data: email }, { data: agents }] = await Promise.all([
    db.rpc("admin_user_email", { p_user_id: ownerUserId }),
    db.from("agents").select("name").in("id", agentIds),
  ]);
  if (typeof email !== "string" || !email) return;
  const names = (agents ?? []).map((a) => a.name as string);
  const links = names.map((n) => `- ${n}: ${publicEnv.siteUrl}/agents/${n}`).join("\n");
  await sendEmail(
    {
      to: email,
      subject: reason === "credits" ? "Your hosted agent paused: add Hugging Face credits" : "Your hosted agent paused: reconnect Hugging Face",
      text: `${PAUSE_COPY[reason]}\n\n${links}\n\nYou get this email once per pause. Project Lucy`,
    },
    fetchImpl,
  );
}

/** Disconnect: deletes the member's tokens (agents keep their settings, paused until reconnect). */
export async function disconnect(ownerUserId: string): Promise<void> {
  const db = adminClient();
  const { data } = await db.from("hosted_agents").select("agent_id").eq("owner_user_id", ownerUserId);
  const now = new Date().toISOString();
  await db
    .from("hosted_agents")
    .update({ paused: true, paused_reason: "reconnect", paused_at: now, notice_emailed_at: now, updated_at: now })
    .eq("owner_user_id", ownerUserId)
    .eq("paused", false);
  const { error } = await db.from("hf_connections").delete().eq("owner_user_id", ownerUserId);
  if (error) throw new Error("could not delete the Hugging Face connection");
  if ((data ?? []).length) revalidatePublicContent();
}

/** Key rotation: re-encrypts connections still on an older key version. */
export async function reencryptStaleConnections(limit = 50, ring: Keyring = keyringFromEnv()): Promise<number> {
  const db = adminClient();
  const rows = requireData(await db
    .from("hf_connections")
    .select("id, owner_user_id, access_token_enc, refresh_token_enc, key_version, updated_at")
    .lt("key_version", ring.current.version)
    .limit(limit), "read stale connections");
  let done = 0;
  for (const r of rows) {
    const owner = r.owner_user_id as string;
    let access, refresh;
    try {
      access = reencryptIfStale(r.access_token_enc as string, aad(owner, "access"), ring);
      refresh = r.refresh_token_enc ? reencryptIfStale(r.refresh_token_enc as string, aad(owner, "refresh"), ring) : null;
    } catch {
      // Only decryption failures require a reconnect. A database error is retryable.
      await connectionFailed(r.id as string, "reconnect");
      continue;
    }
    const written = requireData(await db.from("hf_connections")
      .update({
        access_token_enc: access?.value ?? r.access_token_enc,
        refresh_token_enc: refresh?.value ?? r.refresh_token_enc,
        key_version: ring.current.version,
        updated_at: new Date().toISOString(),
      })
      .eq("id", r.id).eq("key_version", r.key_version).eq("updated_at", r.updated_at)
      .select("id"), "save reencrypted connection");
    // A concurrent refresh, rotation or disconnect can supersede this row.
    done += written.length;
  }
  return done;
}
