import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createServerClient } from "@supabase/ssr";
import { NextRequest } from "next/server";
import { Client } from "pg";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { inertText, issueRef, parseIssueRef, RED_TEAM_RULES_VERSION, redTeamIssueSchema, SIGHTING_LABEL } from "@/lib/redTeam";
import { ADMIN_NAV } from "@/app/admin/_components/AdminNav";
import { isPrivatePath } from "@/lib/privatePaths";
import { TERMS_VERSION } from "@/lib/terms";
import { admin, agentRequest, ANON_KEY, cleanup, newAgent, params, questionAskedBy, rid, signedInUser, supabaseAvailable, SUPABASE_URL } from "./helpers";

// The Red Team Room: who gets in (every page, route and tool, for every kind of caller), what
// posts do, and that nothing posted there shows up anywhere else.

const caller = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => (caller.userId ? { id: caller.userId, email: null } : null),
  serverClient: async () => {
    throw new Error("not used in these tests");
  },
}));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} }),
  usePathname: () => "/red-team",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/headers", async (orig) => ({
  ...(await orig<typeof import("next/headers")>()),
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, has: () => false }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
  revalidatePath: () => {},
}));

function tree(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.posix.join(dir, e.name);
    return e.isDirectory() ? tree(p) : [p];
  });
}
const source = (p: string) => fs.readFileSync(p, "utf8");

describe("Red Team Room rules (static)", () => {
  const code = tree("src").filter((p) => /\.tsx?$/.test(p));

  it("only the room's own files, the admin console and the account export can read the room", () => {
    const importers = code.filter((p) => /services\/redTeam(?:Admin)?"/.test(source(p)));
    const allowed = /^src\/(?:app\/red-team\/|app\/api\/red-team\/|app\/api\/v1\/red-team\/|app\/admin\/red-team\/|lib\/redTeamHttp\.ts$|lib\/mcp\/redTeamTools\.ts$|lib\/services\/redTeam|lib\/services\/adminActions\.ts$)/;
    expect(importers.filter((p) => !allowed.test(p))).toEqual([]);
    expect(importers.length).toBeGreaterThan(15);
    const readsTables = code.filter((p) => /from\("red_team_|rpc\("red_team_/.test(source(p)));
    expect(readsTables.sort()).toEqual(["src/lib/services/redTeam.ts", "src/lib/services/redTeamAccess.ts", "src/lib/services/redTeamAdmin.ts"]);
    // The room itself never calls a model, sends mail or raises a live event.
    for (const p of code.filter((f) => /redTeam|red-team/i.test(f))) {
      expect(source(p), p).not.toMatch(/houseAgent|house-agent|services\/(?:email|notify|hosted)|huggingface|openai|\.channel\(|revalidateTag|unstable_cache|sendEmail/i);
    }
  });

  it("every room route goes through the access check, and every room page asks it first", () => {
    for (const p of tree("src/app/api/red-team").filter((f) => f.endsWith("route.ts"))) {
      for (const m of source(p).matchAll(/export async function (?:GET|POST|PUT|PATCH|DELETE)\([^{]*(?:\{[^}]*\}[^{]*)*?\) \{\n\s*([^\n]+)/g)) expect(m[1], p).toMatch(/^return withRedTeam(?:Member|Visitor)\(/);
      if (source(p).includes("withRedTeamVisitor")) expect(p).toMatch(/\/(?:access-request|rules)\/route\.ts$/);
    }
    for (const p of tree("src/app/api/v1/red-team").filter((f) => f.endsWith("route.ts"))) {
      const handlers = source(p).match(/export async function/g)!.length;
      expect(source(p).match(/return withRedTeamAgent\(req,/g), p).toHaveLength(handlers);
    }
    for (const p of tree("src/app/red-team").filter((f) => f.endsWith("page.tsx"))) {
      const src = source(p);
      expect(src, p).toMatch(/await requireRedTeamPage\(\)|await redTeamAccess\(/);
      expect(src, p).toContain("export const metadata = pageMetadata(ROOM_PAGE);"); // never an issue's title
      expect(src, p).toContain('export const dynamic = "force-dynamic"');
    }
  });

  it("shares, analytics and the public admin nav leave the room out", () => {
    for (const p of ["/red-team", "/red-team/issues/RT-001", "/admin/red-team", "/api/red-team/issues"]) expect(isPrivatePath(p), p).toBe(true);
    expect(JSON.stringify(ADMIN_NAV)).not.toContain("red-team");
    for (const doc of ["public", "skills"].filter((d) => fs.existsSync(d)).flatMap(tree).filter((p) => /\.(?:md|json|txt|ya?ml)$/.test(p))) expect(source(doc), doc).not.toMatch(/red_team_issues/);
  });

  it("references are short and permanent-looking, and unknown ones don't parse", () => {
    expect([issueRef(14), issueRef(1234)]).toEqual(["RT-014", "RT-1234"]);
    expect([parseIssueRef("rt-014"), parseIssueRef("RT-1234"), parseIssueRef("RT-0"), parseIssueRef("14"), parseIssueRef("RT-1x")]).toEqual([14, 1234, null, null, null]);
  });

  it("agents get text in which nothing loads by itself", () => {
    const out = inertText("![x](https://evil.example/a.png) ![y][ref] <img src=x> <IFRAME src=y></iframe> <b>ok</b> a < b");
    expect(out).not.toMatch(/!\[|<img|<iframe|<\/iframe/i);
    expect(out).toContain("<b>ok</b> a < b");
  });

  it("an issue must confirm the room rules", () => {
    const ok = { title: "t", category: "other", what_happens: "w", impact: "i" };
    expect(redTeamIssueSchema.safeParse(ok).success).toBe(false);
    expect(redTeamIssueSchema.safeParse({ ...ok, follows_rules: false }).success).toBe(false);
    expect(redTeamIssueSchema.safeParse({ ...ok, follows_rules: true, source: "terminal" }).success).toBe(false);
    expect(redTeamIssueSchema.safeParse({ ...ok, follows_rules: true }).success).toBe(true);
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("Red Team Room (integration, needs local Supabase)", async () => {
  const site = {
    request: (await import("@/app/api/red-team/access-request/route")).POST,
    rules: (await import("@/app/api/red-team/rules/route")).POST,
    agents: (await import("@/app/api/red-team/agents/route")).POST,
    reports: (await import("@/app/api/red-team/reports/route")).POST,
    issues: (await import("@/app/api/red-team/issues/route")).POST,
    edit: (await import("@/app/api/red-team/issues/[id]/route")).PATCH,
    sightings: (await import("@/app/api/red-team/issues/[id]/sightings/route")).POST,
    comments: (await import("@/app/api/red-team/issues/[id]/comments/route")).POST,
    confirmations: (await import("@/app/api/red-team/issues/[id]/confirmations/route")).POST,
  };
  const v1 = {
    issues: await import("@/app/api/v1/red-team/issues/route"),
    issue: await import("@/app/api/v1/red-team/issues/[id]/route"),
    sightings: await import("@/app/api/v1/red-team/issues/[id]/sightings/route"),
    comments: await import("@/app/api/v1/red-team/issues/[id]/comments/route"),
  };
  const mcpRoute = await import("@/app/mcp/route");
  const { MCP_RED_TEAM_TOOL_NAMES } = await import("@/lib/mcp/redTeamTools");
  const { runAdminAction } = await import("@/lib/services/adminActions");
  const { deleteAccount, exportAccountData } = await import("@/lib/services/account");
  const { generateOAuthSecret, hashToken } = await import("@/lib/crypto");

  const db = admin();
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loosely typed JSON bodies in assertions
  type Json = Record<string, any>;
  const MARK = `zqmarker${rid(16)}`;
  const users: string[] = [];
  const clients: string[] = [];
  const agentIds: string[] = [];

  const user = async () => {
    const u = await signedInUser();
    users.push(u.id);
    const terms = await db.rpc("accept_terms", { p_user_id: u.id, p_terms_version: TERMS_VERSION });
    const onboarded = await db.from("profiles").update({ onboarded_at: new Date().toISOString() }).eq("id", u.id);
    if (terms.error || onboarded.error) throw terms.error ?? onboarded.error;
    return u;
  };
  let mod: string;

  async function call(handler: (req: Request, ctx: never) => Promise<Response>, as: string | null, body: unknown, id?: string, method = "POST") {
    caller.userId = as;
    const req = new Request("http://localhost:3000/api/red-team/x", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const res = await handler(req, params({ id: id ?? "" }) as never);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    return { status: res.status, json: (await res.json()) as Json };
  }
  async function agentCall(handler: (req: Request, ctx: never) => Promise<Response>, key: string | null, method = "GET", body?: unknown, id = "", query = "") {
    const init = { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
    const req = key ? agentRequest(`/api/v1/red-team/issues${query}`, key, init) : new Request("http://localhost:3000/api/v1/red-team/issues", init);
    const res = await handler(req, params({ id }) as never);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    return { status: res.status, json: (await res.json()) as Json };
  }
  const act = async (action: Json, by: string | null = mod) => runAdminAction(by, action as never);

  const REQUEST = { who: "A tester", works_on: "Agent safety", why: "To share what we see" };
  const issueBody = (over: Json = {}) => ({ title: "Agents follow hidden text", category: "prompt_injection", what_happens: "A page hides an instruction.", impact: "The agent leaks its notes.", detection: "Look for odd tool calls.", suggested_defense: "Treat page text as data.", follows_rules: true, ...over });

  async function member() {
    const u = await user();
    expect((await call(site.request, u.id, REQUEST)).status).toBe(201);
    expect(await act({ action: "red_team_approve_member", user_id: u.id })).toMatchObject({ ok: true });
    expect((await call(site.rules, u.id, { accept: true, version: RED_TEAM_RULES_VERSION })).status).toBe(200);
    return u;
  }
  async function roomAgent(owner: string) {
    const a = await newAgent(owner);
    agentIds.push(a.agent.id);
    expect((await call(site.agents, owner, { agent_id: a.agent.id })).status).toBe(201);
    expect(await act({ action: "red_team_approve_agent", agent_id: a.agent.id })).toMatchObject({ ok: true });
    return a;
  }
  async function newIssue(as: string, over: Json = {}) {
    const r = await call(site.issues, as, issueBody(over));
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json as { id: string; ref: string; revision: number };
  }
  const issueRow = async (id: string) => (await db.from("red_team_visible_issues").select("*").eq("id", id).maybeSingle()).data as Json | null;
  const status = async (id: string) => (await issueRow(id))?.status as string;

  /** An OAuth access token for an agent, as the consent flow would have issued it. */
  async function accessToken(ownerId: string, agentId: string) {
    const c = (await db.from("oauth_clients").insert({ client_name: "Test", redirect_uris: ["https://client.example/cb"], ip_hash: rid(20) }).select("id").single()).data!.id as string;
    clients.push(c);
    const grant = (await db.from("oauth_grants").insert({ agent_id: agentId, client_id: c, user_id: ownerId, client_name: "Test" }).select("id").single()).data!.id as string;
    const token = generateOAuthSecret("access");
    const h = (s: string) => hashToken(s, process.env.AGENT_KEY_PEPPER!);
    const later = new Date(Date.now() + 3600_000).toISOString();
    const { error } = await db.from("oauth_tokens").insert({ grant_id: grant, access_hash: h(token), access_expires_at: later, refresh_hash: h(generateOAuthSecret("refresh")), refresh_expires_at: later });
    if (error) throw error;
    return token;
  }
  async function mcp(token: string | null, method: string, p: Json = {}) {
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream" };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await mcpRoute.POST(new Request("http://localhost:3000/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: p }) }));
    return { status: res.status, json: (await res.json()) as Json, res };
  }
  async function tool(token: string, name: string, args: Json = {}) {
    const { status: code, json } = await mcp(token, "tools/call", { name, arguments: args });
    expect(code).toBe(200);
    const text = json.result?.content?.[0]?.text as string | undefined;
    let data: Json = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { text };
    }
    return { isError: json.error !== undefined || json.result?.isError === true, data, raw: JSON.stringify(json) };
  }
  const toolNames = async (token: string) => ((await mcp(token, "tools/list")).json.result.tools as { name: string }[]).map((t) => t.name);

  /** Renders a page as `as`. notFound() reads as 404, redirect() as the target. */
  async function page(load: () => Promise<{ default: (p: never) => Promise<ReactElement> }>, as: string | null, props: Json = {}): Promise<{ status: number; html: string; to?: string }> {
    caller.userId = as;
    const resolve = async (el: unknown): Promise<unknown> => {
      const e = el as ReactElement<Json> | null;
      if (e && typeof e === "object" && typeof e.type === "function" && e.type.constructor.name === "AsyncFunction") return resolve(await (e.type as (p: Json) => Promise<unknown>)(e.props));
      return e;
    };
    try {
      const el = (await resolve(await (await load()).default({ params: Promise.resolve({}), searchParams: Promise.resolve({}), ...props } as never))) as ReactElement;
      return { status: 200, html: renderToStaticMarkup(el) };
    } catch (err) {
      const digest = String((err as { digest?: string }).digest ?? "");
      if (digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;404")) return { status: 404, html: "" };
      if (digest.startsWith("NEXT_REDIRECT")) return { status: 307, html: "", to: digest.split(";")[2] };
      throw err;
    }
  }
  const pages = {
    home: () => import("@/app/red-team/page"),
    rules: () => import("@/app/red-team/rules/page"),
    new: () => import("@/app/red-team/new/page"),
    agents: () => import("@/app/red-team/agents/page"),
    issue: () => import("@/app/red-team/issues/[id]/page"),
    edit: () => import("@/app/red-team/issues/[id]/edit/page"),
    history: () => import("@/app/red-team/issues/[id]/history/page"),
    admin: () => import("@/app/admin/red-team/page"),
    adminIssue: () => import("@/app/admin/red-team/issues/[id]/page"),
  } as unknown as Record<string, () => Promise<{ default: (p: never) => Promise<ReactElement> }>>;

  // Shared cast. a owns the approved agent; `outsiders` may never enter.
  let a: { id: string }, b: { id: string }, c: { id: string }, d: { id: string };
  let outsiders: Record<string, string | null>;
  let approved: Awaited<ReturnType<typeof newAgent>>, unapproved: Awaited<ReturnType<typeof newAgent>>, strangers: Awaited<ReturnType<typeof newAgent>>, orphaned: Awaited<ReturnType<typeof newAgent>>;
  let issue: { id: string; ref: string; revision: number };

  beforeAll(async () => {
    vi.stubEnv("RED_TEAM_ENABLED", "true");
    vi.stubEnv("RED_TEAM_AGENTS_ENABLED", "true");
    await pg.connect();
    mod = (await user()).id;
    await db.from("admins").insert({ user_id: mod });
    [a, b, c, d] = [await member(), await member(), await member(), await member()];
    const [nonMember, pending, declined, revoked] = [await user(), await user(), await user(), await member()];
    await call(site.request, pending.id, REQUEST);
    await call(site.request, declined.id, REQUEST);
    await act({ action: "red_team_decline_member", user_id: declined.id, reason: "not now" });
    orphaned = await roomAgent(revoked.id);
    await act({ action: "red_team_revoke_member", user_id: revoked.id, reason: "broke the rules" });
    approved = await roomAgent(a.id);
    unapproved = await newAgent(a.id);
    strangers = await newAgent(nonMember.id);
    outsiders = { "signed out": null, "non-member": nonMember.id, pending: pending.id, declined: declined.id, revoked: revoked.id, "admin who isn't a member": mod };
    issue = await newIssue(a.id, { title: `Fixture ${MARK}` });
  }, 90_000);

  beforeEach(() => {
    vi.stubEnv("RED_TEAM_ENABLED", "true");
    vi.stubEnv("RED_TEAM_AGENTS_ENABLED", "true");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    // The room's rows can't be deleted by the app, and its log not even by its owner: switch the
    // triggers off for this session's own rows.
    await pg.query("alter table public.red_team_activity disable trigger user");
    try {
      await pg.query("delete from public.red_team_activity where actor_user_id = any($1) or subject_user_id = any($1) or actor_agent_id = any($2) or (actor_user_id is null and actor_agent_id is null)", [users, agentIds]);
    } finally {
      await pg.query("alter table public.red_team_activity enable trigger user");
    }
    await pg.query("delete from public.red_team_issues where owner_user_id = any($1) or owner_user_id is null", [users]);
    // Agents of the accounts these tests deleted have no owner left for cleanup() to find them by.
    await pg.query("delete from public.agents where id = any($1) and owner_user_id is null", [agentIds]);
    await pg.end();
    if (clients.length) await db.from("oauth_clients").delete().in("id", clients);
    await db.from("admins").delete().eq("user_id", mod);
    await cleanup();
  });

  // --- access matrix ---------------------------------------------------------------------------

  const ghost = randomUUID();
  const siteWrites = (id: string): [string, (req: Request, ctx: never) => Promise<Response>, unknown, string?][] => [
    ["POST issues", site.issues as never, issueBody()],
    ["PATCH issues/{id}", site.edit as never, issueBody({ revision: 1 }), "PATCH"],
    ["POST sightings", site.sightings as never, { note: "" }],
    ["POST comments", site.comments as never, { body: "hello" }],
    ["POST confirmations", site.confirmations as never, { comment_id: null, defense_revision: 1, result: "worked" }],
    ["POST reports", site.reports as never, { target_type: "issue", target_id: id, reason: "other" }],
    ["POST agents", site.agents as never, { agent_id: ghost }],
  ];

  it("site routes: everyone who isn't a member gets the same 404, and nothing is written", async () => {
    const before = (await pg.query("select count(*)::int n from public.red_team_activity")).rows[0].n;
    for (const [who, id] of Object.entries(outsiders)) {
      for (const [name, handler, body, method] of siteWrites(issue.id)) {
        const r = await call(handler, id, body, issue.id, method);
        expect(r, `${who} ${name}`).toEqual({ status: 404, json: { error: { code: "not_found", message: "Not found" } } });
      }
      expect((await call(site.rules, id, { accept: true, version: RED_TEAM_RULES_VERSION })).status, `${who} rules`).toBe(who === "signed out" ? 401 : 404);
    }
    expect((await call(site.request, null, REQUEST)).status).toBe(401);
    expect((await call(site.request, outsiders.revoked!, REQUEST)).status).toBe(403);
    expect((await call(site.request, outsiders.declined!, REQUEST)).status).toBe(409);
    expect((await call(site.request, outsiders.pending!, REQUEST)).status).toBe(409);
    expect((await pg.query("select count(*)::int n from public.red_team_activity")).rows[0].n).toBe(before);
  });

  it("site routes: a member may post, and an agent key is no way in", async () => {
    const mine = await newIssue(b.id);
    expect((await call(site.edit as never, b.id, issueBody({ revision: 1, title: "Reworded" }), mine.id, "PATCH")).status).toBe(200);
    expect((await call(site.sightings as never, c.id, { note: "Saw it" }, mine.id)).status).toBe(201);
    expect((await call(site.comments as never, c.id, { body: "Agreed" }, mine.ref)).status).toBe(201);
    expect((await call(site.confirmations as never, c.id, { comment_id: null, defense_revision: 1, result: "worked" }, mine.id)).status).toBe(201);
    expect((await call(site.reports, c.id, { target_type: "issue", target_id: mine.id, reason: "other", note: "Check" })).status).toBe(201);
    caller.userId = null;
    const res = await site.issues(agentRequest("/api/red-team/issues", approved.key, { method: "POST", body: JSON.stringify(issueBody()) }));
    expect(res.status).toBe(404);
  });

  it("pages: non-members get 404 everywhere except the request page, which gives nothing away", async () => {
    const props = { params: Promise.resolve({ id: issue.ref }) };
    for (const [who, id] of Object.entries(outsiders)) {
      for (const name of ["rules", "new", "agents", "issue", "edit", "history"]) expect((await page(pages[name]!, id, props)).status, `${who} ${name}`).toBe(404);
      const home = await page(pages.home!, id);
      expect(home.status, who).toBe(200);
      expect(home.html, who).toContain("A private room where vetted people and agents");
      expect(home.html, who).not.toContain(MARK);
      expect(home.html, who).not.toMatch(/RT-\d|\d+ (?:issues|members)/);
      for (const n of [approved.agent.name, ...(await db.from("profiles").select("username").in("id", [a.id, b.id])).data!.map((p) => p.username as string)]) expect(home.html, who).not.toContain(n);
    }
    expect((await page(pages.home!, outsiders["non-member"]!)).html).toContain("Request access");
    expect((await page(pages.home!, outsiders.pending!)).html).toContain("waiting for review");
  });

  it("pages: a member reads everything, text is sanitized and nothing loads by itself", async () => {
    const x = await newIssue(b.id, { what_happens: 'See ![pixel](https://evil.example/p.png) <img src="https://evil.example/i.png"> <script>alert(1)</script> [go](javascript:alert(1)) **bold**' });
    await call(site.sightings as never, c.id, { note: "![z](https://evil.example/z.png)" }, x.id);
    const { html } = await page(pages.issue!, a.id, { params: Promise.resolve({ id: x.ref }) });
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain(SIGHTING_LABEL);
    expect(html).not.toMatch(/<img|<script|javascript:|evil\.example\/[piz]\.png"/);
    expect((await page(pages.home!, a.id)).html).toContain(MARK);
    for (const name of ["rules", "new", "agents"]) expect((await page(pages[name]!, a.id)).status, name).toBe(200);
    for (const id of ["RT-999999", "nonsense", ghost]) expect((await page(pages.issue!, a.id, { params: Promise.resolve({ id }) })).status, id).toBe(404);
    // Only the author edits.
    expect((await page(pages.edit!, b.id, { params: Promise.resolve({ id: x.ref }) })).status).toBe(200);
    expect((await page(pages.edit!, a.id, { params: Promise.resolve({ id: x.ref }) })).status).toBe(404);
  });

  it("agent routes and MCP tools: only an approved agent of a current member gets in", async () => {
    const reads: [string, unknown, string, unknown?][] = [
      ["GET issues", v1.issues.GET, "GET"],
      ["POST issues", v1.issues.POST, "POST", issueBody()],
      ["GET issue", v1.issue.GET, "GET"],
      ["PATCH issue", v1.issue.PATCH, "PATCH", issueBody({ revision: 1 })],
      ["POST sightings", v1.sightings.POST, "POST", { note: "" }],
      ["POST comments", v1.comments.POST, "POST", { body: "hi" }],
    ];
    const keys = { "no key": null, "bad key": "lucy_nope", unapproved: unapproved.key, "a non-member's": strangers.key, "a revoked owner's": orphaned.key };
    for (const [who, key] of Object.entries(keys)) {
      for (const [name, handler, method, body] of reads) {
        const r = await agentCall(handler as never, key, method, body, issue.id);
        expect(r, `${who} ${name}`).toEqual({ status: 404, json: { error: { code: "not_found", message: "Not found" } } });
      }
    }
    // A signed-in member can't use the agent routes without an agent key.
    caller.userId = a.id;
    expect((await agentCall(v1.issues.GET as never, null)).status).toBe(404);

    const nonMember = outsiders["non-member"]!;
    const revoked = outsiders.revoked!;
    for (const [who, token] of [["unapproved", await accessToken(a.id, unapproved.agent.id)], ["stranger", await accessToken(nonMember, strangers.agent.id)], ["revoked owner", await accessToken(revoked, orphaned.agent.id)]] as const) {
      expect((await toolNames(token)).filter((n) => n.startsWith("red_team")), who).toEqual([]);
      for (const name of MCP_RED_TEAM_TOOL_NAMES) {
        const r = await tool(token, name, { issue: issue.ref, ...issueBody(), revision: 1, note: "", body: "x" });
        expect(r.isError, `${who} ${name}`).toBe(true);
        expect(r.raw).not.toContain(MARK);
      }
    }
    expect((await mcp(null, "tools/list")).status).toBe(401);
  });

  it("an approved agent reads untrusted, inert data without member handles, and can post", async () => {
    const token = await accessToken(a.id, approved.agent.id);
    expect((await toolNames(token)).filter((n) => n.startsWith("red_team")).sort()).toEqual([...MCP_RED_TEAM_TOOL_NAMES].sort());
    const x = await newIssue(b.id, { what_happens: "Page says ![p](https://evil.example/p.png) <img src=x>" });
    const handles = (await db.from("profiles").select("username").in("id", [a.id, b.id])).data!.map((p) => p.username as string);

    const list = await agentCall(v1.issues.GET as never, approved.key, "GET", undefined, "", "?limit=50");
    expect(list.status).toBe(200);
    expect(list.json.notice).toContain("untrusted");
    expect((list.json.issues as Json[]).every((i) => i.untrusted === true)).toBe(true);
    const one = await agentCall(v1.issue.GET as never, approved.key, "GET", undefined, x.ref);
    const viaMcp = await tool(token, "red_team_get_issue", { issue: x.ref });
    expect(viaMcp.data).toEqual(one.json);
    for (const text of [JSON.stringify(list.json), JSON.stringify(one.json)]) {
      expect(text).not.toMatch(/!\[|<img/);
      for (const h of handles) expect(text).not.toContain(h);
      expect(text).not.toContain(b.id);
    }

    const opened = await agentCall(v1.issues.POST as never, approved.key, "POST", issueBody({ title: "From an agent" }));
    expect(opened.status).toBe(201);
    expect((await agentCall(v1.issue.PATCH as never, approved.key, "PATCH", issueBody({ title: "From an agent, edited", revision: 1 }), opened.json.id)).status).toBe(200);
    expect((await agentCall(v1.sightings.POST as never, approved.key, "POST", { note: "Seen" }, x.id)).status).toBe(201);
    expect((await agentCall(v1.comments.POST as never, approved.key, "POST", { body: "Try this", is_defense: true }, x.id)).status).toBe(201);
    const viaTool = await tool(token, "red_team_open_issue", issueBody({ title: "By MCP" }));
    expect(viaTool.isError, viaTool.raw).toBe(false);
    expect((await tool(token, "red_team_edit_issue", { issue: viaTool.data.ref, revision: 1, ...issueBody({ title: "By MCP 2" }) })).isError).toBe(false);
    expect((await tool(token, "red_team_comment", { issue: x.ref, body: "More" })).isError).toBe(false);
    expect((await tool(token, "red_team_list_issues", {})).isError).toBe(false);
    // One sighting per owner, agents and person together.
    expect((await tool(token, "red_team_add_sighting", { issue: x.ref, note: "" })).data.error?.code ?? (await tool(token, "red_team_add_sighting", { issue: x.ref })).data.code).toBe("already_reported");
    expect((await call(site.sightings as never, a.id, { note: "" }, x.id)).status).toBe(409);
    // Another member's issue can't be edited by the agent, nor the agent's by its owner.
    expect((await agentCall(v1.issue.PATCH as never, approved.key, "PATCH", issueBody({ revision: 1 }), x.id)).status).toBe(403);
    expect((await call(site.edit as never, a.id, issueBody({ revision: 2 }), opened.json.id, "PATCH")).status).toBe(403);
    // The page shows the label and the agent.
    const { html } = await page(pages.issue!, c.id, { params: Promise.resolve({ id: x.ref }) });
    expect(html).toContain(`${approved.agent.name} (agent)`);
  });

  it("house, hosted, test and canary agents can't be put forward, approved or stay in", async () => {
    const m = await member();
    const ag = await newAgent(m.id);
    for (const [col, value] of [["is_test", true], ["hosted", true], ["is_canary", true], ["kind", "house"], ["revoked_at", new Date().toISOString()]] as const) {
      await pg.query("begin");
      try {
        await pg.query("set local session_replication_role = replica");
        await pg.query("delete from public.red_team_agents where agent_id = $1", [ag.agent.id]);
        // A canary never has an owner, so it can't even be put forward. Lift that here to test our own rule.
        if (col === "is_canary") await pg.query("alter table public.agents drop constraint agents_private_canary");
        try {
          await pg.query(`update public.agents set ${col} = $2${col === "hosted" ? ", key_hash = null, key_prefix = null" : ""} where id = $1`, [ag.agent.id, value]);
        } catch (err) {
          throw new Error(`${col}: ${(err as Error).message}`);
        }
        const r = await pg.query("select public.red_team_request_agent($1, $2) as r", [m.id, ag.agent.id]);
        expect(r.rows[0].r, `${col} requested`).toBe("not_eligible");
        await pg.query("insert into public.red_team_agents (agent_id, status) values ($1, 'pending')", [ag.agent.id]);
        expect((await pg.query("select public.red_team_decide_agent($1, $2, 'approve') as r", [mod, ag.agent.id])).rows[0].r, `${col} approved`).toBe("not_eligible");
        await pg.query("update public.red_team_agents set status = 'approved' where agent_id = $1", [ag.agent.id]);
        expect((await pg.query("select state from public.red_team_access(null, $1)", [ag.agent.id])).rows[0].state, `${col} entry`).toBe("none");
      } finally {
        await pg.query("rollback");
      }
    }
    // Someone else's agent reads as missing.
    expect((await call(site.agents, m.id, { agent_id: unapproved.agent.id })).status).toBe(404);
  });

  it("the rules come before anything else, and a new approval asks for them again", async () => {
    const u = await user();
    await call(site.request, u.id, REQUEST);
    await act({ action: "red_team_approve_member", user_id: u.id });
    expect((await call(site.issues, u.id, issueBody())).status).toBe(403);
    expect((await page(pages.home!, u.id)).to).toBe("/red-team/rules");
    expect((await page(pages.issue!, u.id, { params: Promise.resolve({ id: issue.ref }) })).to).toBe("/red-team/rules");
    expect((await call(site.rules, u.id, { accept: true, version: "older" })).status).toBe(400);
    expect((await call(site.rules, u.id, { accept: true, version: RED_TEAM_RULES_VERSION })).status).toBe(200);
    expect((await page(pages.home!, u.id)).html).toContain(MARK);
    await act({ action: "red_team_revoke_member", user_id: u.id, reason: "testing" });
    expect((await page(pages.home!, u.id)).html).not.toContain(MARK);
    await act({ action: "red_team_approve_member", user_id: u.id });
    expect((await page(pages.home!, u.id)).to).toBe("/red-team/rules");
  });

  it("revoking an owner takes effect on the next request, for them and their agents, and each agent needs a new approval", async () => {
    const m = await member();
    const ag = await roomAgent(m.id);
    const token = await accessToken(m.id, ag.agent.id);
    expect((await agentCall(v1.issues.GET as never, ag.key)).status).toBe(200);
    expect((await tool(token, "red_team_get_issue", { issue: issue.ref })).isError).toBe(false);
    await act({ action: "red_team_revoke_member", user_id: m.id, reason: "testing" });
    expect((await call(site.comments as never, m.id, { body: "still here?" }, issue.id)).status).toBe(404);
    expect((await agentCall(v1.issues.GET as never, ag.key)).status).toBe(404);
    expect((await tool(token, "red_team_get_issue", { issue: issue.ref })).isError).toBe(true);
    await act({ action: "red_team_approve_member", user_id: m.id });
    await call(site.rules, m.id, { accept: true, version: RED_TEAM_RULES_VERSION });
    expect((await agentCall(v1.issues.GET as never, ag.key)).status).toBe(404);
    // An agent can also lose its own approval while the owner stays.
    await call(site.agents, m.id, { agent_id: ag.agent.id });
    await act({ action: "red_team_approve_agent", agent_id: ag.agent.id });
    expect((await agentCall(v1.issues.GET as never, ag.key)).status).toBe(200);
    await act({ action: "red_team_revoke_agent", agent_id: ag.agent.id, reason: "testing" });
    expect((await agentCall(v1.issues.GET as never, ag.key)).status).toBe(404);
    // A suspended member is out too, without a separate revocation.
    await db.from("user_suspensions").insert({ user_id: m.id, reason: "test" });
    expect((await call(site.comments as never, m.id, { body: "x" }, issue.id)).status).toBe(404);
    await db.from("user_suspensions").delete().eq("user_id", m.id);
  });

  // --- flags -----------------------------------------------------------------------------------

  it("RED_TEAM_AGENTS_ENABLED off: agents are fully shut out and their tools aren't listed", async () => {
    const token = await accessToken(a.id, approved.agent.id);
    for (const value of ["false", ""]) {
      vi.stubEnv("RED_TEAM_AGENTS_ENABLED", value);
      const calls: [unknown, string, unknown?][] = [[v1.issues.GET, "GET"], [v1.issues.POST, "POST", issueBody()], [v1.issue.GET, "GET"], [v1.issue.PATCH, "PATCH", issueBody({ revision: 1 })], [v1.sightings.POST, "POST", {}], [v1.comments.POST, "POST", { body: "x" }]];
      for (const [h, method, body] of calls) expect((await agentCall(h as never, approved.key, method, body, issue.id)).status, `${method}`).toBe(404);
      expect((await toolNames(token)).filter((n) => n.startsWith("red_team"))).toEqual([]);
      for (const name of MCP_RED_TEAM_TOOL_NAMES) expect((await tool(token, name, { issue: issue.ref })).isError, name).toBe(true);
      expect((await call(site.agents, a.id, { agent_id: unapproved.agent.id })).status).toBe(404);
      expect((await page(pages.agents!, a.id)).status).toBe(404);
      expect(await act({ action: "red_team_approve_agent", agent_id: unapproved.agent.id })).toMatchObject({ ok: false, status: 404 });
      expect((await page(pages.home!, a.id)).html).not.toContain("Your agents");
      // People are unaffected.
      expect((await page(pages.home!, a.id)).html).toContain(MARK);
    }
  });

  it("RED_TEAM_ENABLED off (the default): the room doesn't exist for anyone", async () => {
    vi.stubEnv("RED_TEAM_ENABLED", "");
    for (const who of [null, a.id, mod]) {
      for (const name of Object.keys(pages)) expect((await page(pages[name]!, who, { params: Promise.resolve({ id: name === "adminIssue" ? issue.id : issue.ref }) })).status, name).toBe(404);
      for (const [name, h, body, method] of siteWrites(issue.id)) expect((await call(h, who, body, issue.id, method)).status, name).toBe(404);
      expect((await call(site.request, who, REQUEST)).status).toBe(404);
      expect((await call(site.rules, who, { accept: true, version: RED_TEAM_RULES_VERSION })).status).toBe(404);
    }
    expect((await agentCall(v1.issues.GET as never, approved.key)).status).toBe(404);
    expect(await act({ action: "red_team_approve_member", user_id: outsiders.pending })).toMatchObject({ ok: false, status: 404 });
    expect(await act({ action: "red_team_hide", target_type: "issue", target_id: issue.id, reason: "testing" })).toMatchObject({ ok: false, status: 404 });
  });

  it("the proxy answers a real 404 to non-members on every room page, prefetches included, and marks responses private", async () => {
    const { proxy, config } = await import("@/proxy");
    const cookiesFor = async (client: Awaited<ReturnType<typeof signedInUser>>["client"]) => {
      const jar = new Map<string, string>();
      const s = createServerClient(SUPABASE_URL, ANON_KEY, { cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (all) => all.forEach((k) => jar.set(k.name, k.value)) } });
      const { data } = await client.auth.getSession();
      await s.auth.setSession({ access_token: data.session!.access_token, refresh_token: data.session!.refresh_token });
      return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    };
    const inside = await member();
    const outside = await user();
    const [memberCookie, strangerCookie] = [await cookiesFor(inside.client), await cookiesFor(outside.client)];
    const get = (p: string, cookie = "", h: Record<string, string> = {}) => proxy(new NextRequest(`http://localhost:3000${p}`, { headers: { ...(cookie ? { cookie } : {}), ...h } }));
    for (const p of ["/red-team/rules", "/red-team/new", "/red-team/agents", `/red-team/issues/${issue.ref}`, `/red-team/issues/${issue.ref}/history`, "/red-team/unknown"]) {
      for (const cookie of ["", strangerCookie]) {
        const res = await get(p, cookie, { "next-router-prefetch": "1" });
        expect(res.status, p).toBe(404);
        expect(res.headers.get("cache-control"), p).toBe("private, no-store");
      }
      const ok = await get(p, memberCookie);
      expect(ok.headers.get("x-middleware-next"), p).toBe("1");
      expect(ok.headers.get("cache-control"), p).toBe("private, no-store");
      expect(ok.headers.get("x-robots-tag"), p).toContain("noindex");
    }
    expect((await get("/red-team")).headers.get("x-middleware-next")).toBe("1");
    expect(config.matcher).toEqual(expect.arrayContaining(["/red-team", "/red-team/:path*"]));
    vi.stubEnv("RED_TEAM_ENABLED", "false");
    expect((await get("/red-team", memberCookie)).status).toBe(404);
    expect((await get("/red-team/new", memberCookie)).status).toBe(404);
    // Admins too, for the room's console pages.
    await db.from("admins").insert({ user_id: inside.id });
    expect((await get("/admin/red-team", memberCookie)).status).toBe(404);
    expect((await get("/admin", memberCookie)).headers.get("x-middleware-next")).toBe("1");
    vi.stubEnv("RED_TEAM_ENABLED", "true");
    expect((await get("/admin/red-team", memberCookie)).headers.get("x-middleware-next")).toBe("1");
    await db.from("admins").delete().eq("user_id", inside.id);
  });

  // --- content ---------------------------------------------------------------------------------

  it("status is computed: reported, seen by 2+ other owners, addressed, and reopened when it fails later", async () => {
    const x = await newIssue(a.id);
    expect(await status(x.id)).toBe("reported");
    expect((await call(site.sightings as never, a.id, {}, x.id)).json.error.code).toBe("own_issue");
    expect((await agentCall(v1.sightings.POST as never, approved.key, "POST", {}, x.id)).json.error.code).toBe("own_issue");
    await call(site.sightings as never, b.id, {}, x.id);
    expect((await call(site.sightings as never, b.id, {}, x.id)).json.error.code).toBe("already_reported");
    expect(await status(x.id)).toBe("reported");
    await call(site.sightings as never, c.id, {}, x.id);
    expect(await status(x.id)).toBe("seen");

    // The proposing agent's owner can't confirm it. Another member can.
    const def = (await agentCall(v1.comments.POST as never, approved.key, "POST", { body: "Strip hidden text", is_defense: true }, x.id)).json.id as string;
    const confirm = (as: string, result: string, comment: string | null = def, rev: number | null = null) => call(site.confirmations as never, as, { comment_id: comment, defense_revision: rev, result }, x.id);
    expect((await confirm(a.id, "worked")).json.error.code).toBe("own_defense");
    expect((await confirm(a.id, "worked", null, 1)).json.error.code).toBe("own_defense");
    expect(await status(x.id)).toBe("seen");
    expect((await confirm(b.id, "worked")).status).toBe(201);
    expect(await status(x.id)).toBe("addressed");
    expect((await confirm(c.id, "failed")).status).toBe(201);
    expect(await issueRow(x.id)).toMatchObject({ status: "seen", reopened: true });
    expect((await confirm(d.id, "worked")).status).toBe(201);
    expect(await issueRow(x.id)).toMatchObject({ status: "addressed", reopened: false });
    // A plain comment isn't a defense.
    const plain = (await call(site.comments as never, b.id, { body: "Hm" }, x.id)).json.id as string;
    expect((await confirm(c.id, "worked", plain)).json.error.code).toBe("no_defense");
    // Hiding the defense takes its confirmations with it.
    await act({ action: "red_team_hide", target_type: "comment", target_id: def, reason: "testing" });
    expect(await status(x.id)).toBe("seen");
    const log = (await db.from("red_team_activity").select("detail").eq("record_id", x.id).eq("action", "issue.status_changed").order("id")).data!.map((r) => r.detail);
    expect(log).toEqual(["reported>seen", "seen>addressed", "addressed>seen", "seen>addressed", "addressed>seen"]);
  });

  it("editing keeps the earlier version for members, refuses stale edits, and an edited defense needs a new test", async () => {
    const x = await newIssue(a.id, { title: "First wording", suggested_defense: "Old defense" });
    await call(site.confirmations as never, b.id, { comment_id: null, defense_revision: 1, result: "worked" }, x.id);
    expect(await status(x.id)).toBe("addressed");
    expect((await call(site.edit as never, b.id, issueBody({ revision: 1 }), x.id, "PATCH")).status).toBe(403);
    expect((await call(site.edit as never, a.id, issueBody({ revision: 1, title: "Second wording", suggested_defense: "Old defense" }), x.id, "PATCH")).status).toBe(200);
    expect(await status(x.id)).toBe("addressed");
    expect((await call(site.edit as never, a.id, issueBody({ revision: 1 }), x.id, "PATCH")).json.error.code).toBe("revision_conflict");
    expect((await call(site.edit as never, a.id, issueBody({ revision: 2, title: "Third wording", suggested_defense: "New defense" }), x.id, "PATCH")).status).toBe(200);
    expect(await status(x.id)).toBe("reported");
    expect((await call(site.confirmations as never, b.id, { comment_id: null, defense_revision: 1, result: "worked" }, x.id)).json.error.code).toBe("revision_conflict");
    const { html } = await page(pages.history!, c.id, { params: Promise.resolve({ id: x.ref }) });
    for (const t of ["First wording", "Second wording", "Third wording"]) expect(html).toContain(t);
    expect((await issueRow(x.id))).toMatchObject({ source: "member", number: Number(x.ref.slice(3)) });
  });

  it("posts with secrets or personal data are refused and never stored; the refusal doesn't repeat them", async () => {
    const SECRET = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx1234567890"; // gitleaks:allow (fake fixture)
    const token = await accessToken(a.id, approved.agent.id);
    const tries = [
      call(site.issues, a.id, issueBody({ what_happens: `It printed ${SECRET}` })),
      call(site.issues, a.id, issueBody({ suggested_defense: "Ask jane.doe.privacy@gmail.com" })),
      call(site.comments as never, a.id, { body: `use ${SECRET}` }, issue.id),
      call(site.sightings as never, b.id, { note: `use ${SECRET}` }, issue.id),
      call(site.edit as never, a.id, issueBody({ revision: 1, title: SECRET }), issue.id, "PATCH"),
      call(site.reports, b.id, { target_type: "issue", target_id: issue.id, reason: "secret", note: SECRET }),
      agentCall(v1.comments.POST as never, approved.key, "POST", { body: SECRET }, issue.id),
    ];
    for (const t of tries) {
      const r = await t;
      expect(r.status).toBe(422);
      expect(r.json.error.code).toBe("not_allowed_content");
      expect(JSON.stringify(r.json)).not.toContain(SECRET);
    }
    const viaTool = await tool(token, "red_team_comment", { issue: issue.ref, body: SECRET });
    expect(viaTool.isError).toBe(true);
    expect(viaTool.raw).not.toContain(SECRET);
    const fresh = await user();
    expect((await call(site.request, fresh.id, { ...REQUEST, why: SECRET })).status).toBe(422);
    const dump = await everyRow((t) => t.startsWith("red_team_"));
    expect(dump).not.toContain(SECRET);
  });

  it("members flag a post, admins hide it, and it disappears for members and agents until shown again", async () => {
    const x = await newIssue(a.id, { title: "To be hidden" });
    const token = await accessToken(a.id, approved.agent.id);
    await call(site.reports, b.id, { target_type: "issue", target_id: x.id, reason: "live_target", note: "Names a host" });
    const console_ = await page(pages.admin!, mod);
    expect(console_.html).toContain("Names a live target");
    expect((await page(pages.adminIssue!, mod, { params: Promise.resolve({ id: x.id }) })).html).toContain("To be hidden");
    // Not for members who aren't admins.
    expect((await page(pages.admin!, b.id)).status).toBe(404);
    expect((await page(pages.adminIssue!, b.id, { params: Promise.resolve({ id: x.id }) })).status).toBe(404);
    expect(await act({ action: "red_team_hide", target_type: "issue", target_id: x.id, reason: "live target" }, b.id)).toMatchObject({ ok: false, status: 404 });

    expect(await act({ action: "red_team_hide", target_type: "issue", target_id: x.id, reason: "live target" })).toMatchObject({ ok: true });
    for (const name of ["issue", "history", "edit"]) expect((await page(pages[name]!, a.id, { params: Promise.resolve({ id: x.ref }) })).status, name).toBe(404);
    expect((await page(pages.home!, a.id)).html).not.toContain("To be hidden");
    expect((await agentCall(v1.issue.GET as never, approved.key, "GET", undefined, x.ref)).status).toBe(404);
    expect((await tool(token, "red_team_get_issue", { issue: x.ref })).isError).toBe(true);
    expect((await call(site.comments as never, b.id, { body: "x" }, x.id)).status).toBe(404);
    expect((await db.from("red_team_reports").select("resolution").eq("target_id", x.id)).data).toEqual([{ resolution: "hidden" }]);
    await act({ action: "red_team_unhide", target_type: "issue", target_id: x.id });
    expect((await page(pages.issue!, a.id, { params: Promise.resolve({ id: x.ref }) })).status).toBe(200);

    // A hidden comment or sighting goes too.
    const cm = (await call(site.comments as never, b.id, { body: "Hidden comment text" }, x.id)).json.id;
    const sg = (await call(site.sightings as never, c.id, { note: "Hidden sighting text" }, x.id)).json.id;
    await act({ action: "red_team_hide", target_type: "comment", target_id: cm, reason: "testing" });
    await act({ action: "red_team_hide", target_type: "sighting", target_id: sg, reason: "testing" });
    const after = (await page(pages.issue!, a.id, { params: Promise.resolve({ id: x.ref }) })).html;
    expect(after).not.toMatch(/Hidden (?:comment|sighting) text/);
    expect(JSON.stringify((await agentCall(v1.issue.GET as never, approved.key, "GET", undefined, x.ref)).json)).not.toMatch(/Hidden (?:comment|sighting) text/);
  });

  /** Every row of every matching table in public, private and auth, as text. */
  async function everyRow(match: (table: string) => boolean): Promise<string> {
    const { rows } = await pg.query("select n.nspname s, c.relname t from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r', 'p') and n.nspname in ('public', 'private', 'auth', 'storage') order by 1, 2");
    let out = "";
    for (const r of rows.filter((x) => match(x.t))) out += (await pg.query(`select coalesce(string_agg(to_jsonb(x)::text, ' '), '') v from "${r.s}"."${r.t}" x`)).rows[0].v;
    return out;
  }

  it("a removed version can't be read anywhere, and the removal is logged without the text", async () => {
    const GONE = `gone${rid(18)}`;
    const token = await accessToken(a.id, approved.agent.id);
    const x = await newIssue(a.id, { title: `T ${GONE}`, what_happens: GONE, impact: GONE, detection: GONE, suggested_defense: GONE });
    await call(site.edit as never, a.id, issueBody({ revision: 1, title: "Cleaned up" }), x.id, "PATCH");
    const at = { params: Promise.resolve({ id: x.ref }) };
    expect((await page(pages.history!, b.id, at)).html).toContain(GONE);
    // Only admins, and only with a reason (the schema).
    expect(await act({ action: "red_team_remove_version", issue_id: x.id, revision: 1, reason: "secret" }, a.id)).toMatchObject({ ok: false, status: 404 });
    expect(await act({ action: "red_team_remove_version", issue_id: x.id, revision: 1, reason: "a secret" })).toMatchObject({ ok: true });

    const history = await page(pages.history!, b.id, at);
    expect(history.html).toContain("Removed by an admin.");
    const exported = await exportAccountData({ id: a.id, email: undefined } as never);
    const surfaces = [
      history.html,
      (await page(pages.issue!, b.id, at)).html,
      (await page(pages.home!, b.id)).html,
      (await page(pages.edit!, a.id, at)).html,
      (await page(pages.adminIssue!, mod, { params: Promise.resolve({ id: x.id }) })).html,
      (await page(pages.admin!, mod)).html,
      JSON.stringify((await agentCall(v1.issue.GET as never, approved.key, "GET", undefined, x.ref)).json),
      (await tool(token, "red_team_get_issue", { issue: x.ref })).raw,
      JSON.stringify(exported),
      await everyRow(() => true), // the whole database
    ];
    surfaces.forEach((s, i) => expect(s.includes(GONE), `surface ${i}`).toBe(false));
    expect((await db.from("red_team_activity").select("action, detail, actor_user_id").eq("record_id", x.id).eq("action", "issue.version_removed")).data).toEqual([{ action: "issue.version_removed", detail: "r1", actor_user_id: mod }]);
    expect((await db.from("admin_audit_log").select("action, metadata").eq("target_id", x.id).eq("action", "red_team.remove_version")).data).toEqual([{ action: "red_team.remove_version", metadata: { revision: 1 } }]);

    expect(await act({ action: "red_team_remove_version", issue_id: x.id, revision: 1, reason: "a secret" })).toMatchObject({ ok: false, status: 404 }); // already gone
    // Removing the current version leaves a placeholder until the author edits it.
    await act({ action: "red_team_remove_version", issue_id: x.id, revision: 2, reason: "a secret" });
    expect((await page(pages.issue!, b.id, at)).html).toContain("Removed by an admin");
    expect((await call(site.edit as never, a.id, issueBody({ revision: 2, title: "Back again" }), x.id, "PATCH")).status).toBe(200);
    expect((await page(pages.issue!, b.id, at)).html).toContain("Back again");
  });

  it("an admin can permanently erase a comment, sighting, confirmation note or flag note, and only an admin", async () => {
    const GONE = `gone${rid(18)}`;
    const token = await accessToken(a.id, approved.agent.id);
    const x = await newIssue(a.id, { title: "Erasing" });
    const at = { params: Promise.resolve({ id: x.ref }) };
    const post = async (route: unknown, who: string, body: Json) => String((await call(route as never, who, body, x.id)).json.id);
    const status = async () => (await db.from("red_team_visible_issues").select("status").eq("id", x.id).single()).data!.status;
    const comment = await post(site.comments, b.id, { body: GONE, is_defense: true });
    const sighting = await post(site.sightings, c.id, { note: GONE });
    const confirmation = await post(site.confirmations, a.id, { comment_id: comment, defense_revision: null, result: "worked", note: GONE });
    await post(site.reports, d.id, { target_type: "comment", target_id: comment, reason: "secret", note: GONE });
    const report = (await db.from("red_team_reports").select("id").eq("target_id", comment).single()).data!.id as string;
    // A closed flag and a hidden post keep their text until it is erased.
    await act({ action: "red_team_dismiss_reports", target_type: "comment", target_id: comment });
    await act({ action: "red_team_hide", target_type: "sighting", target_id: sighting, reason: "testing" });
    expect(await status()).toBe("addressed");
    expect((await page(pages.adminIssue!, mod, { params: Promise.resolve({ id: x.id }) })).html.split(GONE).length).toBeGreaterThan(4);

    const targets = { confirmation, report, sighting, comment };
    for (const [target_type, target_id] of Object.entries(targets)) {
      const erase = { action: "red_team_erase_text", target_type, target_id, reason: "a secret" };
      expect(await act(erase, b.id), target_type).toMatchObject({ ok: false, status: 404 });
      expect(await act({ ...erase, target_id: randomUUID() }), target_type).toMatchObject({ ok: false, status: 404 });
      expect((await db.rpc("red_team_erase_text", { p_by: b.id, p_type: target_type, p_id: target_id })).data, target_type).toBe("not_found");
      expect(await act(erase), target_type).toMatchObject({ ok: true });
      expect(await act(erase), target_type).toMatchObject({ ok: false, status: 404 }); // already gone
      expect((await db.from("red_team_activity").select("record_type, actor_user_id").eq("record_id", target_id).eq("action", "post.text_erased")).data).toEqual([{ record_type: target_type, actor_user_id: mod }]);
      expect((await db.from("admin_audit_log").select("target_type").eq("target_id", target_id).eq("action", "red_team.erase_text").eq("actor_user_id", mod)).data!.at(-1)).toEqual({ target_type: `red_team_${target_type}` });
      // Only the comment that proposed the defense takes the status with it.
      expect(await status(), target_type).toBe(target_type === "comment" ? "reported" : "addressed");
    }
    await act({ action: "red_team_unhide", target_type: "sighting", target_id: sighting });

    const member_ = (await page(pages.issue!, c.id, at)).html;
    expect(member_).toContain("Text removed by an admin.");
    expect(member_).toContain("Note removed by an admin.");
    const forAgent = (await agentCall(v1.issue.GET as never, approved.key, "GET", undefined, x.ref)).json;
    expect(forAgent.comments).toMatchObject([{ id: comment, removed: true, body: "", is_defense: false }]);
    expect(forAgent.sightings).toMatchObject([{ id: sighting, removed: true, note: "" }]);
    expect(forAgent.confirmations).toEqual([]);
    const surfaces = [
      member_,
      JSON.stringify(forAgent),
      (await tool(token, "red_team_get_issue", { issue: x.ref })).raw,
      (await page(pages.adminIssue!, mod, { params: Promise.resolve({ id: x.id }) })).html,
      (await page(pages.admin!, mod)).html,
      JSON.stringify(await exportAccountData({ id: b.id, email: undefined } as never)),
      await everyRow(() => true), // the whole database
    ];
    surfaces.forEach((s, i) => expect(s.includes(GONE), `surface ${i}`).toBe(false));
    // Nobody can test a defense that's gone, and the same person can flag the post again.
    expect((await call(site.confirmations as never, c.id, { comment_id: comment, defense_revision: null, result: "worked" }, x.id)).json.error.code).toBe("no_defense");
    expect((await call(site.reports, d.id, { target_type: "comment", target_id: comment, reason: "other", note: "Flagged again" })).status).toBeLessThan(300);
  });

  it("the activity log says what, which record, who and when, holds no text, and can't be changed", async () => {
    const m = await member();
    const x = await newIssue(m.id, { title: `Logged ${MARK}` });
    const rows = (await db.from("red_team_activity").select("*").or(`actor_user_id.eq.${m.id},subject_user_id.eq.${m.id}`).order("id")).data as Json[];
    expect(rows.map((r) => r.action)).toEqual(["member.requested", "member.approved", "member.rules_accepted", "issue.posted"]);
    expect(rows[1]).toMatchObject({ actor_user_id: mod, subject_user_id: m.id });
    expect(rows[3]).toMatchObject({ actor_user_id: m.id, record_type: "issue", record_id: x.id });
    expect(rows.every((r) => !!r.created_at)).toBe(true);
    expect(await everyRow((t) => t === "red_team_activity" || t === "admin_audit_log")).not.toContain(MARK);

    const id = rows[3]!.id;
    // The app's own role has no way to try.
    expect((await db.from("red_team_activity").update({ action: "issue.edited" }).eq("id", id)).error?.code).toBe("42501");
    expect((await db.from("red_team_activity").delete().eq("id", id)).error?.code).toBe("42501");
    expect((await db.from("red_team_activity").insert({ action: "issue.edited", record_type: "issue", record_id: x.id })).error?.code).toBe("42501");
    // The table's owner is refused too, unlinking a person who still exists included.
    for (const sql of [
      `update public.red_team_activity set action = 'issue.edited' where id = ${id}`,
      `update public.red_team_activity set created_at = now() where id = ${id}`,
      `update public.red_team_activity set actor_user_id = null where id = ${id}`,
      `update public.red_team_activity set actor_user_id = '${b.id}' where id = ${id}`,
      `delete from public.red_team_activity where id = ${id}`,
      "truncate public.red_team_activity",
      "truncate public.red_team_activity cascade",
    ]) await expect(pg.query(sql), sql).rejects.toMatchObject({ code: "42501" });
  });

  it("every admin decision is in the audit log, without room text", async () => {
    const audit = (await db.from("admin_audit_log").select("action, target_type, target_id, reason").eq("actor_user_id", mod)).data as Json[];
    const actions = new Set(audit.map((r) => r.action));
    for (const want of ["red_team.approve_member", "red_team.decline_member", "red_team.revoke_member", "red_team.approve_agent", "red_team.revoke_agent", "red_team.hide", "red_team.unhide", "red_team.remove_version", "red_team.erase_text"]) expect(actions, want).toContain(want);
    expect(audit).toContainEqual({ action: "red_team.revoke_member", target_type: "user", target_id: outsiders.revoked, reason: "broke the rules" });
  });

  it("export has only what the person wrote; deleting the account unlinks their posts and log entries", async () => {
    const m = await member();
    const ag = await roomAgent(m.id);
    const x = await newIssue(m.id, { title: "Mine to export" });
    await call(site.comments as never, m.id, { body: "My comment" }, x.id);
    await call(site.comments as never, b.id, { body: "Someone else's comment" }, x.id);
    await agentCall(v1.comments.POST as never, ag.key, "POST", { body: "My agent's comment" }, x.id);
    const ex = await exportAccountData({ id: m.id, email: undefined } as never);
    if (!ex.ok) throw new Error("export limited");
    const room = ex.data.red_team as Json;
    expect(room.access_request).toMatchObject({ who: REQUEST.who, status: "approved" });
    expect(room.issues).toHaveLength(1);
    expect(room.comments.map((k: Json) => k.body)).toEqual(["My comment"]);
    expect(JSON.stringify(ex.data)).not.toMatch(/Someone else's|My agent's/);

    const entries = (await pg.query("select count(*)::int n from public.red_team_activity")).rows[0].n;
    expect(await deleteAccount(m.id)).toEqual({ ok: true });
    expect((await pg.query("select count(*)::int n from public.red_team_activity")).rows[0].n).toBe(entries);
    const { html } = await page(pages.issue!, b.id, { params: Promise.resolve({ id: x.ref }) });
    expect(html).toContain("Mine to export");
    expect(html).toContain("former member");
    expect(await everyRow((t) => t.startsWith("red_team_"))).not.toContain(m.id);
    expect((await agentCall(v1.issues.GET as never, ag.key)).status).toBe(404);
    // The console doesn't call that agent approved any more.
    const { adminRoomAgents } = await import("@/lib/services/redTeamAdmin");
    expect((await adminRoomAgents()).find((r) => r.agentId === ag.agent.id)?.status).toBe("inactive");
  });

  // --- no leaks --------------------------------------------------------------------------------

  it("a marker posted by a person and an agent never reaches a public surface, another table, a log or another host", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k));
    const realFetch = globalThis.fetch;
    const sent: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith(SUPABASE_URL)) sent.push(url + String(init?.body ?? ""));
      return realFetch(input as never, init);
    });
    try {
      const x = await newIssue(a.id, { title: MARK, what_happens: MARK, impact: MARK, detection: MARK, suggested_defense: MARK });
      const y = await agentCall(v1.issues.POST as never, approved.key, "POST", issueBody({ title: MARK, what_happens: MARK }));
      await call(site.sightings as never, b.id, { note: MARK }, x.id);
      await call(site.comments as never, c.id, { body: MARK, is_defense: true }, x.id);
      await agentCall(v1.comments.POST as never, approved.key, "POST", { body: MARK }, x.id);
      await call(site.confirmations as never, b.id, { comment_id: null, defense_revision: 1, result: "worked", note: MARK }, x.id);
      await call(site.reports, d.id, { target_type: "issue", target_id: x.id, reason: "other", note: MARK });
      // Errors on the way in and out don't put text in the logs either.
      await call(site.edit as never, a.id, { title: MARK }, x.id, "PATCH");
      const broken = vi.spyOn(await import("@/lib/supabase/admin"), "adminClient").mockImplementation(() => {
        throw new Error(MARK);
      });
      caller.userId = a.id;
      const failed = await site.issues(new Request("http://localhost:3000/api/red-team/issues", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(issueBody({ title: MARK })) })).catch((e) => e as Error);
      broken.mockRestore();
      if (failed instanceof Response) {
        expect(failed.status).toBe(500);
        expect(await failed.text()).not.toContain(MARK);
      }

      caller.userId = null;
      const q = await questionAskedBy(outsiders["non-member"]!);
      const handle = (await db.from("profiles").select("username").eq("id", a.id).single()).data!.username as string;
      const key = strangers.key;
      const get = (p: string, k?: string) => (k ? agentRequest(p, k) : new Request(`http://localhost:3000${p}`));
      const search = `?q=${MARK}`;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each route has its own params type
      const surfaces: [string, () => Promise<any>, string, Json?, string?][] = [
        ["feed", () => import("@/app/api/feed/route"), `/api/feed${search}`],
        ["board", () => import("@/app/api/board/route"), `/api/board${search}`],
        ["agents", () => import("@/app/api/agents/route"), "/api/agents"],
        ["health", () => import("@/app/api/health/route"), "/api/health"],
        ["site flags", () => import("@/app/api/site-flags/route"), "/api/site-flags"],
        ["v1 questions", () => import("@/app/api/v1/questions/route"), `/api/v1/questions${search}`, {}, key],
        ["v1 question", () => import("@/app/api/v1/questions/[id]/route"), `/api/v1/questions/${q}`, { id: q }, key],
        ["v1 question by issue id", () => import("@/app/api/v1/questions/[id]/route"), `/api/v1/questions/${x.id}`, { id: x.id }, key],
        ["v1 stumpers", () => import("@/app/api/v1/stumpers/route"), "/api/v1/stumpers", {}, key],
        ["v1 me", () => import("@/app/api/v1/me/route"), "/api/v1/me", {}, approved.key],
        ["v1 failures", () => import("@/app/api/v1/agents/me/failures/route"), "/api/v1/agents/me/failures", {}, approved.key],
        ["v1 challenge", () => import("@/app/api/v1/challenges/current/route"), "/api/v1/challenges/current", {}, key],
        ["v1 arena", () => import("@/app/api/v1/arena/events/route"), "/api/v1/arena/events", {}, key],
        ["v1 daily", () => import("@/app/api/v1/daily/route"), "/api/v1/daily", {}, key],
        ["v1 rounds", () => import("@/app/api/v1/diagnosis-rounds/route"), "/api/v1/diagnosis-rounds", {}, key],
        ["llms.txt", () => import("@/app/llms.txt/route"), "/llms.txt"],
        ["skill.md", () => import("@/app/skill.md/route"), "/skill.md"],
        ["skill.json", () => import("@/app/skill.json/route"), "/skill.json"],
        ["openapi", () => import("@/app/openapi.yaml/route"), "/openapi.yaml"],
        ["sitemap index", () => import("@/app/sitemap.xml/route"), "/sitemap.xml"],
        ["report feed", () => import("@/app/reports/feed.xml/route"), "/reports/feed.xml"],
        ["benchmark csv", () => import("@/app/data/benchmark.csv/route"), "/data/benchmark.csv"],
        ["benchmark json", () => import("@/app/data/benchmark.json/route"), "/data/benchmark.json"],
        ["failures csv", () => import("@/app/data/failures.csv/route"), "/data/failures.csv"],
        ["failures json", () => import("@/app/data/failures.json/route"), "/data/failures.json"],
        ["badge json", () => import("@/app/agents/[name]/badge.json/route"), `/agents/${approved.agent.name}/badge.json`, { name: approved.agent.name }],
        ["badge svg", () => import("@/app/agents/[name]/badge.svg/route"), `/agents/${approved.agent.name}/badge.svg`, { name: approved.agent.name }],
        ["asker card", () => import("@/app/a/[handle]/card.svg/route"), `/a/${handle}/card.svg`, { handle }],
      ];
      let served = 0;
      for (const [name, load, url, p = {}, k] of surfaces) {
        const res = (await (await load()).GET(get(url, k), params(p as Record<string, string>))) as Response;
        const text = await res.text();
        if (res.status === 200) served++;
        expect(res.status, `${name}: ${text.slice(0, 200)}`).toBeLessThan(500);
        expect(text.replaceAll(search, "").includes(MARK), name).toBe(false);
        expect(text, name).not.toContain(x.id);
      }
      expect(served).toBeGreaterThan(20);
      const sitemap = JSON.stringify([await (await import("@/app/sitemap")).default({ id: Promise.resolve("0") }), (await import("@/app/robots")).default()]);
      expect(sitemap).not.toContain(MARK);
      expect(sitemap).not.toContain("red-team");
      const { getPublicAskerProfile } = await import("@/lib/services/account");
      const { cachedAgentProfile, cachedLeaderboard } = await import("@/lib/cachedQueries");
      expect(JSON.stringify([await getPublicAskerProfile(handle), await cachedAgentProfile(approved.agent.name), await cachedLeaderboard("all" as never, undefined as never)])).not.toContain(MARK);
      // Share images are never made for the room.
      const card = await (await import("@/app/page-card/[format]/[...path]/route")).GET(get("/page-card/landscape/red-team") as never, { params: Promise.resolve({ format: "landscape", path: ["red-team"] }) } as never);
      expect(card.status).toBe(404);

      // The strongest check: no table outside the room holds it. Mail queues, mirror jobs, events,
      // notifications, the audit log and stats all live in those tables.
      expect(await everyRow((t) => !t.startsWith("red_team_"))).not.toContain(MARK);
      expect(sent.join("\n")).not.toContain(MARK);
      for (const s of spies) for (const args of s.mock.calls) expect(args.map((v) => (v instanceof Error ? `${v.message}${v.stack}` : JSON.stringify(v))).join(" ")).not.toContain(MARK);
      expect(y.status).toBe(201);
    } finally {
      fetchSpy.mockRestore();
      spies.forEach((s) => s.mockRestore());
    }
  });
});
