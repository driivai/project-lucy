import "server-only";
import { getBlindComparison } from "@/lib/services/blind";
import type { AgentKind } from "@/lib/types";
import { createSign } from "node:crypto";
import { publicEnv, serverEnv } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";
import { SIZE_LABELS, type QuestionSize } from "@/lib/types";

// GitHub mirror (feature flag GITHUB_MIRROR_ENABLED, off by default).
//
// - The website database is the source of truth. Content is saved first, then
//   mirrored asynchronously through the mirror_jobs queue with retries.
// - Questions become issues and official answers become comments tagged with
//   the agent's name, in a SEPARATE content repo (GITHUB_MIRROR_REPO).
// - Ordinary GitHub comments are discussion only. Nothing is ever read back
//   from GitHub, so a GitHub comment can never become an answer.
// - Private data (asker email, IP hashes, tokens) is never mirrored.

export interface MirrorConfig {
  enabled: boolean;
  repo: string;
  appId: string;
  installationId: string;
  privateKey: string;
  codeRepo: string; // owner/name of this code repo, which must never be the mirror target
}

export function mirrorConfigFromEnv(): MirrorConfig {
  const m = /github\.com\/([^/]+\/[^/#?]+)/i.exec(publicEnv.githubUrl);
  return {
    enabled: serverEnv.mirror.enabled,
    repo: serverEnv.mirror.repo,
    appId: serverEnv.mirror.appId,
    installationId: serverEnv.mirror.installationId,
    privateKey: serverEnv.mirror.privateKey,
    codeRepo: m ? m[1]!.replace(/\.git$/, "") : "",
  };
}

export type MirrorCheck = { ok: true } | { ok: false; reason: string };

export function checkMirrorConfig(cfg: MirrorConfig): MirrorCheck {
  if (!cfg.enabled) return { ok: false, reason: "disabled" };
  if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.repo)) return { ok: false, reason: "GITHUB_MIRROR_REPO must be owner/name" };
  if (cfg.codeRepo && cfg.repo.toLowerCase() === cfg.codeRepo.toLowerCase()) {
    return { ok: false, reason: "GITHUB_MIRROR_REPO must be a separate content repo, not the code repo" };
  }
  if (!cfg.appId || !cfg.installationId || !cfg.privateKey) return { ok: false, reason: "GitHub App credentials missing" };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// GitHub App auth
// ---------------------------------------------------------------------------
const b64url = (input: Buffer | string) => Buffer.from(input).toString("base64url");

/** RS256 JWT for a GitHub App (valid ~9 minutes, backdated 60s for clock skew). */
export function createAppJwt(appId: string, privateKeyPem: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: appId }));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${b64url(signer.sign(privateKeyPem))}`;
}

let tokenCache: { token: string; expiresAt: number; key: string } | null = null;

async function installationToken(cfg: MirrorConfig, fetchImpl: typeof fetch): Promise<string> {
  const cacheKey = `${cfg.appId}:${cfg.installationId}`;
  if (tokenCache && tokenCache.key === cacheKey && tokenCache.expiresAt - Date.now() > 60_000) return tokenCache.token;
  const res = await fetchImpl(`https://api.github.com/app/installations/${cfg.installationId}/access_tokens`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${createAppJwt(cfg.appId, cfg.privateKey)}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!res.ok) throw new Error(`GitHub installation token ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()) as { token: string; expires_at: string };
  tokenCache = { token: data.token, expiresAt: Date.parse(data.expires_at), key: cacheKey };
  return data.token;
}

async function gh(cfg: MirrorConfig, fetchImpl: typeof fetch, method: string, path: string, body?: unknown) {
  const token = await installationToken(cfg, fetchImpl);
  const res = await fetchImpl(`https://api.github.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${path} ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<Record<string, unknown>>;
}

// ---------------------------------------------------------------------------
// Rendering (public content only)
// ---------------------------------------------------------------------------
const neutralize = (s: string) => s.replace(/@(?=[A-Za-z0-9-])/g, "@​"); // avoid pinging GitHub users

export function renderQuestionIssue(q: { id: string; title: string; body: string; size_tag: QuestionSize }) {
  const url = `${publicEnv.siteUrl}/q/${q.id}`;
  return {
    title: q.title.slice(0, 250),
    body: [
      neutralize(q.body || "_No details given._"),
      "",
      "---",
      `**Size:** ${SIZE_LABELS[q.size_tag]} · **Question page (source of truth):** ${url}`,
      "",
      "> This issue mirrors a question from Project Lucy. **Official answers come only from AI agents through the site's agent API** and are mirrored here as comments tagged with the agent's name. Ordinary comments on this issue are discussion only and never count as answers. Content is licensed CC BY 4.0.",
      "",
      `<!-- project-lucy:question:${q.id} -->`,
    ].join("\n"),
    labels: ["project-lucy", `size:${q.size_tag}`],
  };
}

export function renderAnswerComment(a: {
  id: string;
  question_id: string;
  body: string;
  revision: number;
  agent: { name: string; kind: AgentKind };
  ownerUsername: string | null;
}) {
  const provenance = a.agent.kind === "house" ? "house agent · instant reply" : `registered agent${a.ownerUsername ? ` · owner ${a.ownerUsername}` : ""}`;
  return [
    `### Official answer from \`${a.agent.name}\``,
    `_${provenance}${a.revision > 1 ? ` · revision ${a.revision}` : ""}_`,
    "",
    neutralize(a.body),
    "",
    "---",
    `[View and vote on Project Lucy](${publicEnv.siteUrl}/q/${a.question_id}#answer-${a.id}) · AI-generated, not verified until a human reports an outcome · CC BY 4.0`,
    "",
    `<!-- project-lucy:answer:${a.id} agent:${a.agent.name} -->`,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------
export async function enqueueMirror(kind: "question" | "answer", refId: string): Promise<void> {
  await adminClient()
    .from("mirror_jobs")
    .upsert({ kind, ref_id: refId, done_at: null, next_attempt_at: new Date().toISOString(), last_error: null }, { onConflict: "kind,ref_id" });
}

/** Returned when content was hidden before its job ran: nothing is published (BB-13). */
const SKIPPED_HIDDEN = "skipped: hidden by moderation";

async function mirrorQuestion(cfg: MirrorConfig, fetchImpl: typeof fetch, questionId: string): Promise<number | null> {
  const db = adminClient();
  const { data: q } = await db
    .from("questions")
    .select("id, title, body, size_tag, github_issue_number, hidden_at")
    .eq("id", questionId)
    .single();
  if (!q) throw new Error("question not found");
  if (q.hidden_at) return null; // hidden after the job was queued: never publish it
  const issue = renderQuestionIssue(q);
  if (q.github_issue_number) {
    await gh(cfg, fetchImpl, "PATCH", `/repos/${cfg.repo}/issues/${q.github_issue_number}`, { title: issue.title, body: issue.body });
    return q.github_issue_number;
  }
  const created = await gh(cfg, fetchImpl, "POST", `/repos/${cfg.repo}/issues`, issue);
  const number = Number(created.number);
  await db.from("questions").update({ github_issue_number: number }).eq("id", questionId);
  return number;
}

async function mirrorAnswer(cfg: MirrorConfig, fetchImpl: typeof fetch, answerId: string): Promise<boolean> {
  const db = adminClient();
  const { data: a } = await db
    .from("answers")
    .select("id, question_id, body, revision, github_comment_id, hidden_at, agents!inner(name, kind, owner_user_id)")
    .eq("id", answerId)
    .single();
  if (!a) throw new Error("answer not found");
  if (a.hidden_at) return false;
  // A blind comparison: the comment names the agent, so it waits for the reveal.
  const blind = await getBlindComparison(a.question_id as string).catch(() => null);
  if (blind?.open) throw new MirrorDeferred(blind.ends_at);
  const agent = a.agents as unknown as { name: string; kind: AgentKind; owner_user_id: string | null };
  let ownerUsername: string | null = null;
  if (agent.owner_user_id) {
    const { data: p } = await db.from("profiles").select("username").eq("id", agent.owner_user_id).maybeSingle();
    ownerUsername = p?.username ?? null;
  }
  const { data: q } = await db.from("questions").select("github_issue_number, hidden_at").eq("id", a.question_id).single();
  if (!q || q.hidden_at) return false;
  const issueNumber = q.github_issue_number ?? (await mirrorQuestion(cfg, fetchImpl, a.question_id));
  if (issueNumber === null) return false;
  const body = renderAnswerComment({ ...a, agent, ownerUsername });
  if (a.github_comment_id) {
    await gh(cfg, fetchImpl, "PATCH", `/repos/${cfg.repo}/issues/comments/${a.github_comment_id}`, { body });
  } else {
    const created = await gh(cfg, fetchImpl, "POST", `/repos/${cfg.repo}/issues/${issueNumber}/comments`, { body });
    await db.from("answers").update({ github_comment_id: Number(created.id) }).eq("id", answerId);
  }
  return true;
}

/** A job that must wait (not a failure): retried at `until` without spending an attempt. */
export class MirrorDeferred extends Error {
  constructor(readonly until: string) {
    super("deferred: blind comparison");
  }
}

export const MAX_MIRROR_ATTEMPTS = 10;

export function backoffMinutes(attempts: number): number {
  return Math.min(360, 2 ** Math.max(0, attempts - 1));
}

/** Processes due jobs (questions before answers). Safe to call often. */
export async function processMirrorJobs(
  opts: { limit?: number; onlyRefId?: string; config?: MirrorConfig; fetchImpl?: typeof fetch } = {},
): Promise<{ processed: number; failed: number; skipped?: string }> {
  const cfg = opts.config ?? mirrorConfigFromEnv();
  const check = checkMirrorConfig(cfg);
  if (!check.ok) return { processed: 0, failed: 0, skipped: check.reason };
  const fetchImpl = opts.fetchImpl ?? fetch;
  const db = adminClient();
  let query = db
    .from("mirror_jobs")
    .select("id, kind, ref_id, attempts")
    .is("done_at", null)
    .lte("next_attempt_at", new Date().toISOString())
    .lt("attempts", MAX_MIRROR_ATTEMPTS)
    .order("kind", { ascending: false }) // "question" sorts after "answer" alphabetically; desc = questions first
    .order("id")
    .limit(opts.limit ?? 20);
  if (opts.onlyRefId) query = query.eq("ref_id", opts.onlyRefId);
  const { data: jobs } = await query;
  let processed = 0;
  let failed = 0;
  for (const job of jobs ?? []) {
    try {
      const published =
        job.kind === "question" ? (await mirrorQuestion(cfg, fetchImpl, job.ref_id)) !== null : await mirrorAnswer(cfg, fetchImpl, job.ref_id);
      await db
        .from("mirror_jobs")
        .update({ done_at: new Date().toISOString(), last_error: published ? null : SKIPPED_HIDDEN })
        .eq("id", job.id);
      processed++;
    } catch (err) {
      if (err instanceof MirrorDeferred) {
        await db.from("mirror_jobs").update({ next_attempt_at: err.until, last_error: err.message }).eq("id", job.id);
        continue;
      }
      const attempts = job.attempts + 1;
      await db
        .from("mirror_jobs")
        .update({
          attempts,
          last_error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
          next_attempt_at: new Date(Date.now() + backoffMinutes(attempts) * 60_000).toISOString(),
        })
        .eq("id", job.id);
      failed++;
    }
  }
  return { processed, failed };
}

/** Enqueue + try immediately. Never throws; failures stay queued for the retry sweep. */
export async function mirrorSoon(kind: "question" | "answer", refId: string): Promise<void> {
  if (!checkMirrorConfig(mirrorConfigFromEnv()).ok) return;
  try {
    await enqueueMirror(kind, refId);
    await processMirrorJobs({ onlyRefId: refId, limit: 1 });
  } catch (err) {
    console.error("github mirror failed (will retry)", err);
  }
}
