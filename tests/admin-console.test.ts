import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { admin, agentRequest, cleanup, makeQuestion, newAgent, signedInUser, supabaseAvailable } from "./helpers";
import { adminActionSchema } from "@/lib/services/adminActions";
import { blockedByReadOnly, fetchSiteFlags, clearSiteFlagsCache } from "@/lib/siteFlags";

// Pages and routes read the session through currentUser(); tests choose who is calling.
const caller = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => (caller.userId ? { id: caller.userId } : null),
  serverClient: async () => {
    throw new Error("not used in these tests");
  },
}));

function files(dir: string, name: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.posix.join(dir, e.name);
    return e.isDirectory() ? files(p, name) : e.name === name ? [p] : [];
  });
}

// --- static guarantees ---------------------------------------------------------

describe("admin console access rules (static)", () => {
  it("every admin page calls requireAdminPage() and every admin route calls requireAdminRoute() first", () => {
    const pages = files("src/app/admin", "page.tsx");
    expect(pages.length).toBeGreaterThanOrEqual(9);
    for (const p of pages) {
      const src = fs.readFileSync(p, "utf8");
      expect(src, p).toMatch(/export default async function \w+\([^)]*\)[^{]*\{\s*(const \w+ = )?await requireAdminPage\(\);/);
    }
    const routes = files("src/app/api/admin", "route.ts");
    expect(routes.length).toBeGreaterThanOrEqual(1);
    for (const r of routes) {
      const src = fs.readFileSync(r, "utf8");
      for (const m of src.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\([^)]*\)\s*\{\s*([^\n]+)\n\s*([^\n]+)/g)) {
        expect(m[2], `${r} ${m[1]}`).toContain("await requireAdminRoute()");
        expect(m[3], `${r} ${m[1]}`).toContain("if (!admin.ok) return admin.response");
      }
    }
  });

  it("the admin segment gates on the server and gates its metadata", () => {
    const layout = fs.readFileSync("src/app/admin/layout.tsx", "utf8");
    // The layout shows admin chrome only to admins and never throws (pages do the 404).
    expect(layout).toContain("if (!(await callerIsAdmin())) return <>{children}</>;");
    expect(layout).toContain("return adminMetadata()");
    for (const p of files("src/app/admin", "page.tsx")) {
      const src = fs.readFileSync(p, "utf8");
      expect(src, p).toMatch(/export function generateMetadata\(\) \{\s*return adminMetadata\("/);
      expect(src, p).not.toMatch(/export const metadata/);
    }
    // The root loading.tsx streams pages, so a page-level notFound() alone would answer 200; the
    // middleware gate (tested below) is what makes the status a real 404.
    const mw = fs.readFileSync("src/proxy.ts", "utf8");
    expect(mw).toContain('rpc("is_admin")');
  });

  it("robots.txt and the sitemap never name the admin console", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const index = vi.spyOn(await import("@/lib/seoQueries"), "getSeoIndex").mockResolvedValue({ questions: [], agents: [] });
    try {
      const robots = (await import("@/app/robots")).default();
      expect(JSON.stringify(robots)).not.toContain("/admin");
      expect(JSON.stringify(robots.rules)).toContain("/api/");
      const sitemap = await (await import("@/app/sitemap")).default({ id: Promise.resolve("0") });
      const paths = sitemap.map((entry) => new URL(entry.url).pathname);
      expect(paths).toContain("/agents/connect");
      expect(paths).not.toContainEqual(expect.stringMatching(/^\/(?:admin|api|settings)(?:\/|$)/));
      const sitemapIndex = await (await import("@/app/sitemap.xml/route")).GET();
      const xml = await sitemapIndex.text();
      expect(xml).toContain("/sitemap/0.xml");
      expect(xml).not.toContain("/admin");
    } finally {
      index.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("destructive actions require a reason (schema)", () => {
    const id = randomUUID();
    const destructive = [
      { action: "hide", target_type: "question", target_id: id },
      { action: "revoke_agent", agent_id: id },
      { action: "revoke_user_agents", user_id: id },
      { action: "set_blocked_email_domain", domain: "example.org", blocked: true },
      { action: "suspend", user_id: id },
      { action: "reset_handle", user_id: id },
      { action: "set_admin", user_id: id, grant: false, confirm_handle: "x" },
      { action: "reveal_email", user_id: id },
      { action: "set_setting", key: "read_only_mode", value: true },
    ];
    for (const body of destructive) {
      expect(adminActionSchema.safeParse(body).success, `${body.action} without reason`).toBe(false);
      expect(adminActionSchema.safeParse({ ...body, reason: "  " }).success, `${body.action} blank reason`).toBe(false);
      expect(adminActionSchema.safeParse({ ...body, reason: "spam wave" }).success, `${body.action} with reason`).toBe(true);
    }
    // Non-destructive ones may omit it.
    for (const body of [
      { action: "unhide", target_type: "answer", target_id: id },
      { action: "dismiss_reports", targets: [{ target_type: "question", target_id: id }] },
      { action: "unsuspend", user_id: id },
      { action: "restore_agent", agent_id: id },
    ]) {
      expect(adminActionSchema.safeParse(body).success, body.action).toBe(true);
    }
    // Unknown setting keys are rejected.
    expect(adminActionSchema.safeParse({ action: "set_setting", key: "make_me_admin", value: true, reason: "nope" }).success).toBe(false);
  });

  it("validates challenge weeks, question choices, and report months and intros", () => {
    const id = randomUUID();
    const draft = { action: "create_challenge", week_start: "2026-12-07", title: "Local project fixes", question_ids: [] };
    expect(adminActionSchema.safeParse(draft).success).toBe(true);
    expect(adminActionSchema.safeParse({ ...draft, week_start: "2026-12-08" }).success).toBe(false);
    expect(adminActionSchema.safeParse({ ...draft, question_ids: [id, id] }).success).toBe(false);
    expect(adminActionSchema.safeParse({ ...draft, question_ids: Array.from({ length: 6 }, () => randomUUID()) }).success).toBe(false);
    expect(adminActionSchema.safeParse({ action: "save_monthly_report", month: "2026-11", intro: "**November**" }).success).toBe(true);
    expect(adminActionSchema.safeParse({ action: "publish_monthly_report", month: "2026-13" }).success).toBe(false);
    expect(adminActionSchema.safeParse({ action: "save_monthly_report", month: "2026-11", intro: "a".repeat(2001) }).success).toBe(false);
  });

  it("read-only mode blocks API writes except the admin console and internal jobs", () => {
    for (const p of ["/api/questions", "/api/reports", "/api/answers/x/vote", "/api/v1/questions/x/answers", "/api/agents", "/api/profile/handle"]) {
      expect(blockedByReadOnly("POST", p), p).toBe(true);
    }
    expect(blockedByReadOnly("DELETE", "/api/answers/x/vote")).toBe(true);
    expect(blockedByReadOnly("PATCH", "/api/v1/answers/x")).toBe(true);
    expect(blockedByReadOnly("POST", "/api/admin/actions")).toBe(false);
    expect(blockedByReadOnly("POST", "/api/internal/sweep")).toBe(false);
    expect(blockedByReadOnly("GET", "/api/feed")).toBe(false);
    expect(blockedByReadOnly("GET", "/api/v1/questions")).toBe(false);
  });

  it("middleware answers anonymous /admin requests with a 404 (no rewrite header), prefetches included", async () => {
    const { proxy: middleware } = await import("@/proxy");
    const { config } = await import("@/proxy");
    const get = (p: string, headers: Record<string, string> = {}) => middleware(new NextRequest(`http://localhost:3000${p}`, { headers }));
    for (const p of ["/admin", "/admin/users", "/admin/questions/x"]) {
      const res = await get(p);
      expect(res.status, p).toBe(404);
      expect(res.headers.get("x-middleware-rewrite"), p).toBeNull();
    }
    // The internal not-found marker only works on admin paths, which answer 404 to non-admins anyway.
    for (const p of ["/admin", "/admin/users"]) {
      expect((await get(p, { "x-lucy-404": "1" })).headers.get("x-middleware-rewrite"), p).toContain("/_lucy-not-found");
    }
    // The gate's matchers have no prefetch exemption.
    expect(config.matcher).toEqual(expect.arrayContaining(["/admin", "/admin/:path*"]));
  });

  it("only admin paths make the middleware fetch the 404 page; every other URL is a single request", async () => {
    const { proxy: middleware } = await import("@/proxy");
    const notFoundPage = () => new Response("<html>not found</html>", { status: 404, headers: { "content-type": "text/html; charset=utf-8", "x-middleware-rewrite": "/_lucy-not-found" } });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => notFoundPage());
    // Auth is not configured for this check, so the only fetch the middleware could make is its own.
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    try {
      const get = (p: string, headers: Record<string, string> = {}) => middleware(new NextRequest(`http://localhost:3000${p}`, { headers }));
      // Unknown and ordinary pages: passed straight to Next (which renders its own 404), no second request.
      for (const p of ["/definitely-not-a-page", "/q/not-a-question", "/administrator", "/board", "/"]) {
        const res = await get(p);
        expect(res.headers.get("x-middleware-next"), p).toBe("1");
        expect(res.headers.get("x-middleware-rewrite"), p).toBeNull();
        // Sending the marker yourself can't force a 404 or a rewrite outside /admin.
        const marked = await get(p, { "x-lucy-404": "1" });
        expect(marked.headers.get("x-middleware-next"), `${p} with marker`).toBe("1");
        expect(marked.headers.get("x-middleware-rewrite"), `${p} with marker`).toBeNull();
      }
      expect(fetchSpy).not.toHaveBeenCalled();

      // Admin paths: exactly one fetch each, for this same URL with the marker, served as the site's 404.
      const res = await get("/admin/users");
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("<html>not found</html>");
      expect(res.headers.get("x-middleware-rewrite")).toBeNull();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [target, init] = fetchSpy.mock.calls[0]!;
      expect(String(target)).toBe("http://localhost:3000/admin/users");
      expect((init!.headers as Record<string, string>)["x-lucy-404"]).toBe("1");
      // The marked request itself is rewritten, never fetched again (no loop).
      await get("/admin/users", { "x-lucy-404": "1" });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("sends HSTS with includeSubDomains (no preload) in production and no X-Powered-By header", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    try {
      const config = (await import("../next.config")).default;
      expect(config.poweredByHeader).toBe(false);
      const all = (await config.headers!()).find((h) => h.source === "/:path*")!.headers;
      expect(all.find((h) => h.key === "Strict-Transport-Security")?.value).toBe("max-age=63072000; includeSubDomains");
      vi.stubEnv("VERCEL_ENV", "preview");
      const preview = (await config.headers!()).find((h) => h.source === "/:path*")!.headers;
      expect(preview.find((h) => h.key === "Strict-Transport-Security")).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("the flags reader pauses writes when the database can't be reached", async () => {
    clearSiteFlagsCache();
    const boom = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    expect(await fetchSiteFlags(boom)).toEqual({ read_only_mode: true });
    clearSiteFlagsCache();
  });
});

// --- integration -------------------------------------------------------------

const available = await supabaseAvailable();

const post = (body: unknown) =>
  new Request("http://localhost:3000/api/admin/actions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe.skipIf(!available)("admin console (integration, needs local Supabase)", async () => {
  const { runAdminAction } = await import("@/lib/services/adminActions");
  const actionsRoute = await import("@/app/api/admin/actions/route");
  const { clearSettingsCache, SETTING_KEYS } = await import("@/lib/services/siteSettings");

  async function makeAdmin() {
    const u = await signedInUser();
    await admin().from("admins").insert({ user_id: u.id });
    return u;
  }
  async function auditFor(actor: string) {
    const { data } = await admin()
      .from("admin_audit_log")
      .select("action, target_type, target_id, reason, metadata")
      .eq("actor_user_id", actor)
      .order("id");
    return data ?? [];
  }
  async function resetSettings() {
    await admin().from("site_settings").update({ value: false }).in("key", [...SETTING_KEYS]);
    clearSettingsCache();
    clearSiteFlagsCache();
  }

  afterEach(() => {
    caller.userId = null;
  });
  afterAll(async () => {
    await resetSettings();
    await cleanup();
  });

  it("every admin page answers anonymous visitors and non-admins with a 404", async () => {
    const id = randomUUID();
    const pages: [string, () => Promise<unknown>][] = [
      ["overview", async () => (await import("@/app/admin/page")).default()],
      ["reports", async () => (await import("@/app/admin/reports/page")).default({ searchParams: Promise.resolve({}) })],
      ["questions", async () => (await import("@/app/admin/questions/page")).default({ searchParams: Promise.resolve({}) })],
      ["question", async () => (await import("@/app/admin/questions/[id]/page")).default({ params: Promise.resolve({ id }) })],
      ["agents", async () => (await import("@/app/admin/agents/page")).default({ searchParams: Promise.resolve({}) })],
      ["agent", async () => (await import("@/app/admin/agents/[id]/page")).default({ params: Promise.resolve({ id }) })],
      ["users", async () => (await import("@/app/admin/users/page")).default({ searchParams: Promise.resolve({}) })],
      ["email domains", async () => (await import("@/app/admin/email-domains/page")).default({ searchParams: Promise.resolve({}) })],
      ["challenges", async () => (await import("@/app/admin/challenges/page")).default({ searchParams: Promise.resolve({}) })],
      ["monthly reports", async () => (await import("@/app/admin/monthly-reports/page")).default({ searchParams: Promise.resolve({}) })],
      ["audit", async () => (await import("@/app/admin/audit/page")).default({ searchParams: Promise.resolve({}) })],
      ["system", async () => (await import("@/app/admin/system/page")).default()],
      ["house agent", async () => (await import("@/app/admin/house-agent/page")).default()],
    ];
    const user = await signedInUser();
    for (const who of [null, user.id]) {
      caller.userId = who;
      for (const [name, render] of pages) {
        await expect(render(), `${name} as ${who ? "non-admin" : "anonymous"}`).rejects.toMatchObject({ digest: expect.stringContaining("404") });
      }
    }
    // The layout renders no admin chrome for them (just the page, which 404s).
    const layout = (await import("@/app/admin/layout")).default;
    for (const who of [null, user.id]) {
      caller.userId = who;
      expect(JSON.stringify(await layout({ children: "PAGE" }))).not.toContain("Admin");
    }
    // Metadata: nothing for non-admins (their 404 <head> matches any unknown URL's).
    const { adminMetadata } = await import("@/lib/adminAuth");
    caller.userId = null;
    expect(await adminMetadata("Users")).toEqual({});
    caller.userId = user.id;
    expect(await adminMetadata("Users")).toEqual({});
    // Allowed: an admin gets the pages, titled and noindex.
    caller.userId = (await makeAdmin()).id;
    expect(await adminMetadata("Users")).toMatchObject({ title: "Users · Admin", robots: { index: false, follow: false } });
    for (const [name, render] of pages.filter(([n]) => n !== "question" && n !== "agent")) {
      await expect(render(), `${name} as admin`).resolves.toBeTruthy();
    }
  });

  it("POST /api/admin/actions is a 404 for anonymous callers and non-admins, and works for admins", async () => {
    const target = await signedInUser();
    const body = { action: "unsuspend", user_id: target.id };
    caller.userId = null;
    const anonRes = await actionsRoute.POST(post(body));
    expect(anonRes.status).toBe(404);
    expect((await anonRes.json()).error.code).toBe("not_found");
    caller.userId = (await signedInUser()).id;
    expect((await actionsRoute.POST(post(body))).status).toBe(404);
    expect(await auditFor(caller.userId)).toEqual([]);
    const mod = await makeAdmin();
    caller.userId = mod.id;
    expect((await actionsRoute.POST(post(body))).status).toBe(200);
    // Missing reason on a destructive action: 400, nothing happens, nothing to audit.
    const res = await actionsRoute.POST(post({ action: "suspend", user_id: target.id }));
    expect(res.status).toBe(400);
    const { data: susp } = await admin().from("user_suspensions").select("user_id").eq("user_id", target.id);
    expect(susp).toEqual([]);
  });

  it("revokes all of a user's current agents, including owner-revoked agents, after recording an audit row", async () => {
    const moderator = await makeAdmin();
    const target = await signedInUser();
    const unrelated = await signedInUser();
    const active = await newAgent(target.id);
    const inactive = await newAgent(target.id);
    const other = await newAgent(unrelated.id);
    const { revokeAgentKey, rotateAgentKey } = await import("@/lib/services/agents");
    const previouslyRevoked = await revokeAgentKey(target.id, inactive.agent.id);
    expect(previouslyRevoked?.revoked_at).toBeTruthy();

    const denied = await admin().rpc("admin_revoke_user_agents", {
      p_user_id: target.id, p_reason: "test revocation", p_actor_user_id: unrelated.id,
    });
    expect(denied.error?.code).toBe("42501");
    caller.userId = moderator.id;
    const request = { action: "revoke_user_agents", user_id: target.id, reason: "Automated abuse" };
    const response = await actionsRoute.POST(post(request));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, revoked: 2 });
    expect(await auditFor(moderator.id)).toMatchObject([
      { action: "user.revoke_agents", target_type: "user", target_id: target.id, reason: "Automated abuse" },
    ]);

    const { data: owned } = await admin().from("agents").select("id, revoked_by, revoked_at, revoked_by_admin").eq("owner_user_id", target.id);
    expect(owned).toHaveLength(2);
    expect(owned).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: active.agent.id, revoked_by: moderator.id, revoked_at: expect.any(String), revoked_by_admin: true }),
      expect.objectContaining({ id: inactive.agent.id, revoked_by: moderator.id, revoked_at: previouslyRevoked?.revoked_at, revoked_by_admin: true }),
    ]));
    expect((await admin().from("agents").select("revoked_at").eq("id", other.agent.id).single()).data?.revoked_at).toBeNull();
    expect(await rotateAgentKey(target.id, inactive.agent.id)).toMatchObject({ ok: false, code: "revoked_by_moderator" });
    expect(await (await actionsRoute.POST(post(request))).json()).toEqual({ ok: true, revoked: 0 });
  });

  it("normalizes, adds and removes custom email domains through audited admin actions", async () => {
    const moderator = await makeAdmin();
    caller.userId = moderator.id;
    const domain = `throwaway-${randomUUID()}.example.org`;
    const change = (blocked: boolean) => actionsRoute.POST(post({
      action: "set_blocked_email_domain", domain: domain.toUpperCase(), blocked, reason: "Fixture validation",
    }));
    try {
      expect((await change(true)).status).toBe(200);
      expect((await admin().from("blocked_email_domains").select("added_by").eq("domain", domain).single()).data?.added_by).toBe(moderator.id);
      expect((await change(false)).status).toBe(200);
      expect((await admin().from("blocked_email_domains").select("domain").eq("domain", domain)).data).toEqual([]);
      expect(await auditFor(moderator.id)).toMatchObject([
        { action: "email_domain.block", target_type: "email_domain", target_id: domain, reason: "Fixture validation" },
        { action: "email_domain.unblock", target_type: "email_domain", target_id: domain, reason: "Fixture validation" },
      ]);
    } finally {
      await admin().from("blocked_email_domains").delete().eq("domain", domain);
    }
  });

  it("the header shows the Admin link only to admins", async () => {
    const { SiteHeader } = await import("@/components/SiteHeader");
    // Collect every nav href from the rendered element tree.
    const hrefs = (node: unknown, seen = new WeakSet<object>()): string[] => {
      if (!node || typeof node !== "object" || seen.has(node)) return [];
      seen.add(node);
      const props = (node as { props?: { items?: { href: string }[]; children?: unknown } }).props;
      const own = Array.isArray(props?.items) ? props.items.map((i) => i.href) : [];
      const kids = Array.isArray(node) ? node : [props?.children];
      return [...own, ...kids.flatMap((k) => hrefs(k, seen))];
    };
    const render = async () => JSON.stringify(hrefs(await SiteHeader()));
    caller.userId = null;
    expect(await render()).not.toContain('"/admin"');
    caller.userId = (await signedInUser()).id;
    expect(await render()).not.toContain('"/admin"');
    caller.userId = (await makeAdmin()).id;
    expect(await render()).toContain('"/admin"');
  });

  it("non-admins can't run any action, and nothing is written or audited", async () => {
    const user = await signedInUser();
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();
    const actions = [
      { action: "hide", target_type: "question", target_id: q, reason: "spam" },
      { action: "unhide", target_type: "question", target_id: q },
      { action: "dismiss_reports", targets: [{ target_type: "question", target_id: q }] },
      { action: "set_sensitive_topics", question_id: q, topics: ["medical"] },
      { action: "revoke_agent", agent_id: agent.agent.id, reason: "rogue" },
      { action: "revoke_user_agents", user_id: owner.id, reason: "rogue" },
      { action: "revoke_agent_connection", connection_id: owner.id, reason: "rogue" },
      { action: "restore_agent", agent_id: agent.agent.id },
      { action: "suspend", user_id: owner.id, reason: "abuse" },
      { action: "unsuspend", user_id: owner.id },
      { action: "reset_handle", user_id: owner.id, reason: "impersonation" },
      { action: "set_admin", user_id: user.id, grant: true, confirm_handle: "x", reason: "make me admin" },
      { action: "reveal_email", user_id: owner.id, reason: "curious" },
      { action: "set_setting", key: "read_only_mode", value: true, reason: "lol" },
      { action: "set_blocked_email_domain", domain: "non-admin.example", blocked: true, reason: "fixture" },
      { action: "set_featured_case", question_id: q },
      { action: "blind_create", question_id: q, agent_names: ["agent-one", "agent-two"] },
      { action: "blind_reveal", question_id: q },
      { action: "void_votes", answer_id: randomUUID(), reason: "vote ring" },
      { action: "void_outcome", outcome_id: randomUUID(), reason: "fake outcome" },
      { action: "create_challenge", week_start: "2026-12-07", title: "Unauthorized challenge", question_ids: [] },
      { action: "update_challenge", challenge_id: randomUUID(), title: "Unauthorized challenge", question_ids: [] },
      { action: "publish_challenge", challenge_id: randomUUID() },
      { action: "close_challenge", challenge_id: randomUUID() },
      { action: "save_monthly_report", month: "2026-11", intro: "Unauthorized intro" },
      { action: "publish_monthly_report", month: "2026-11" },
      { action: "allowlist_upsert", model_id: "evil/non-admin-model", license: "mit" },
      { action: "allowlist_remove", model_id: "Qwen/Qwen3-32B", reason: "sabotage" },
      { action: "league_add", model_id: "Qwen/Qwen3-32B" },
      { action: "league_update", model_id: "Qwen/Qwen3-32B", enabled: false },
      { action: "league_remove", model_id: "Qwen/Qwen3-32B", reason: "sabotage" },
      { action: "stumper_remove", question_id: randomUUID(), reason: "sabotage" },
      { action: "stumper_restore", question_id: randomUUID() },
      { action: "price_floor_upsert", model_pattern: "%qwen3-32b%", min_usd_per_answer: 99 },
      { action: "price_floor_remove", model_pattern: "%qwen3-32b%", reason: "sabotage" },
      { action: "redact_restore", target_type: "question", target_id: q, body: "rewritten by a non-admin", manual_terms: ["x y"], reason: "sabotage" },
      { action: "redaction_backfill" },
      { action: "retention_set", key: "rate_events", keep_days: 3650, enabled: false, reason: "sabotage" },
      { action: "retention_run" },
      { action: "moltbook_resume", reason: "sabotage" },
      { action: "daily_skip", reason: "sabotage" },
      { action: "house_retry", question_id: q, reason: "sabotage" },
      { action: "diagnosis_close", question_id: q, reason: "sabotage" },
      { action: "diagnosis_pick", question_id: q, hypothesis_id: randomUUID(), reason: "sabotage" },
      { action: "diagnosis_reveal", question_id: q, reason: "sabotage" },
      { action: "red_team_approve_member", user_id: user.id },
      { action: "red_team_decline_member", user_id: owner.id, reason: "sabotage" },
      { action: "red_team_revoke_member", user_id: owner.id, reason: "sabotage" },
      { action: "red_team_approve_agent", agent_id: agent.agent.id },
      { action: "red_team_decline_agent", agent_id: agent.agent.id, reason: "sabotage" },
      { action: "red_team_revoke_agent", agent_id: agent.agent.id, reason: "sabotage" },
      { action: "red_team_hide", target_type: "issue", target_id: randomUUID(), reason: "sabotage" },
      { action: "red_team_unhide", target_type: "comment", target_id: randomUUID() },
      { action: "red_team_dismiss_reports", target_type: "sighting", target_id: randomUUID() },
      { action: "red_team_remove_version", issue_id: randomUUID(), revision: 1, reason: "sabotage" },
      { action: "red_team_erase_text", target_type: "comment", target_id: randomUUID(), reason: "sabotage" },
      { action: "held_publish", held_id: randomUUID(), version: 1 },
      { action: "held_delete", held_id: randomUUID(), version: 1, reason: "sabotage" },
      { action: "set_test_agent", agent_id: agent.agent.id, is_test: true, reason: "sabotage" },
    ].map((a) => adminActionSchema.parse(a));
    expect(actions.length).toBe(adminActionSchema.options.length); // covers every action
    for (const a of actions) {
      expect(await runAdminAction(user.id, a), a.action).toMatchObject({ ok: false, status: 404 });
      expect(await runAdminAction(null, a), a.action).toMatchObject({ ok: false, status: 404 });
    }
    expect(await auditFor(user.id)).toEqual([]);
    const { data: qrow } = await admin().from("questions").select("hidden_at, sensitive_topics").eq("id", q).single();
    expect(qrow).toEqual({ hidden_at: null, sensitive_topics: [] });
    const { data: arow } = await admin().from("agents").select("revoked_at, is_test").eq("id", agent.agent.id).single();
    expect(arow!.revoked_at).toBeNull();
    expect(arow!.is_test).toBe(false);
    const { data: admins } = await admin().from("admins").select("user_id").eq("user_id", user.id);
    expect(admins).toEqual([]);
    const { data: floor } = await admin().from("model_price_floors").select("min_usd_per_answer").eq("model_pattern", "%qwen3-32b%").single();
    expect(Number(floor!.min_usd_per_answer)).toBe(0.00002);
    const { data: settings } = await admin().rpc("get_site_flags");
    expect((settings as Record<string, boolean>).read_only_mode).toBe(false);
    expect((await admin().from("model_allowlist").select("model_id").eq("model_id", "evil/non-admin-model")).data).toEqual([]);
    expect((await admin().from("model_allowlist").select("model_id").eq("model_id", "Qwen/Qwen3-32B")).data).toHaveLength(1);
    expect((await admin().from("league_models").select("model_id").eq("model_id", "Qwen/Qwen3-32B")).data).toEqual([]);
  });

  it("audits challenge edits and publication, report drafts, and rejected transitions", async () => {
    const { Client } = await import("pg");
    const { currentChallengeWeek } = await import("@/lib/challengeDates");
    const { currentReportMonth } = await import("@/lib/monthlyReports");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    const mod = await makeAdmin();
    const ids = await Promise.all([makeQuestion(), makeQuestion(), makeQuestion()]);
    const week = currentChallengeWeek(new Date(Date.now() + 70 * 24 * 60 * 60 * 1000));
    const month = currentReportMonth(new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000));
    const intro = "**Editorial intro for the next report.**";
    await pg.connect();
    try {
      const run = (input: unknown) => runAdminAction(mod.id, adminActionSchema.parse(input));
      const draft = await run({ action: "create_challenge", week_start: week, title: "Challenge audit fixture", question_ids: ids, reason: "schedule next set" });
      expect(draft).toMatchObject({ ok: true, data: { challenge_id: expect.any(String), status: "draft" } });
      if (!draft.ok) throw new Error(draft.message);
      const id = draft.data?.challenge_id;
      expect(await run({ action: "update_challenge", challenge_id: id, title: "Updated challenge fixture", question_ids: ids.toReversed() })).toMatchObject({ ok: true });
      expect(await run({ action: "publish_challenge", challenge_id: id })).toMatchObject({ ok: true });
      expect(await run({ action: "close_challenge", challenge_id: id })).toMatchObject({ ok: false, status: 409 });
      expect(await run({ action: "save_monthly_report", month, intro })).toMatchObject({ ok: true });
      expect(await run({ action: "publish_monthly_report", month })).toMatchObject({ ok: false, status: 400 });
      const log = await auditFor(mod.id);
      expect(log.map((entry) => entry.action)).toEqual([
        "challenge.create", "challenge.update", "challenge.publish", "challenge.close", "challenge.close.failed",
        "monthly_report.save", "monthly_report.publish", "monthly_report.publish.failed",
      ]);
      expect(log[0]).toMatchObject({ target_type: "challenge", reason: "schedule next set", metadata: { week_start: week, question_ids: ids } });
      expect(log[2]).toMatchObject({ target_type: "challenge", target_id: id });
      expect(log[5]).toMatchObject({ target_type: "monthly_report", target_id: month, metadata: {} });
      expect(JSON.stringify(log)).not.toContain(intro);
    } finally {
      await pg.query("delete from public.challenges where week_start = $1 and title in ('Challenge audit fixture', 'Updated challenge fixture')", [week]);
      await pg.query("delete from public.monthly_reports where month = $1 and intro = $2 and published_at is null", [`${month}-01`, intro]);
      await pg.end();
    }
  });

  it("every admin action writes an audit entry with actor, target and reason", async () => {
    const mod = await makeAdmin();
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();
    const run = async (a: unknown) => {
      const r = await runAdminAction(mod.id, adminActionSchema.parse(a));
      expect(r, JSON.stringify(a)).toMatchObject({ ok: true });
      return r;
    };
    await run({ action: "hide", target_type: "question", target_id: q, reason: "spam" });
    await run({ action: "unhide", target_type: "question", target_id: q });
    await run({ action: "dismiss_reports", targets: [{ target_type: "question", target_id: q }] });
    await run({ action: "set_sensitive_topics", question_id: q, topics: ["legal"] });
    await run({ action: "revoke_agent", agent_id: agent.agent.id, reason: "rogue agent" });
    await run({ action: "restore_agent", agent_id: agent.agent.id, reason: "appeal accepted" });
    await run({ action: "set_test_agent", agent_id: agent.agent.id, is_test: true, reason: "owner's dev agent" });
    expect((await admin().from("agents").select("is_test").eq("id", agent.agent.id).single()).data!.is_test).toBe(true);
    await run({ action: "set_test_agent", agent_id: agent.agent.id, is_test: false });
    expect((await admin().from("agents").select("is_test").eq("id", agent.agent.id).single()).data!.is_test).toBe(false);
    await run({ action: "suspend", user_id: owner.id, reason: "abuse" });
    await run({ action: "unsuspend", user_id: owner.id });
    const reset = await run({ action: "reset_handle", user_id: owner.id, reason: "impersonating a celebrity" });
    const revealed = await run({ action: "reveal_email", user_id: owner.id, reason: "legal request #12" });
    await run({ action: "set_setting", key: "pause_house_agent", value: true, reason: "budget" });
    await run({ action: "set_setting", key: "pause_house_agent", value: false, reason: "budget reset" });

    expect((reset as unknown as { data: { username: string } }).data.username).toMatch(/^user-[0-9a-f]{8}/);
    expect((revealed as unknown as { data: { email: string } }).data.email).toMatch(/^test-.*@example\.org$/);
    const { data: q2 } = await admin().from("questions").select("sensitive_topics").eq("id", q).single();
    expect(q2!.sensitive_topics).toEqual(["legal"]);

    const log = await auditFor(mod.id);
    expect(log.map((l) => l.action)).toEqual([
      "question.hide",
      "question.unhide",
      "reports.dismiss",
      "question.set_sensitive_topics",
      "agent.revoke",
      "agent.restore",
      "agent.mark_test",
      "agent.unmark_test",
      "user.suspend",
      "user.unsuspend",
      "user.reset_handle",
      "user.reveal_email",
      "setting.set",
      "setting.set",
    ]);
    expect(log[0]).toMatchObject({ target_type: "question", target_id: q, reason: "spam" });
    expect(log[4]).toMatchObject({ target_type: "agent", target_id: agent.agent.id, reason: "rogue agent" });
    expect(log[6]).toMatchObject({ target_type: "agent", target_id: agent.agent.id, reason: "owner's dev agent", metadata: { is_test: true } });
    expect(log[7]).toMatchObject({ target_type: "agent", target_id: agent.agent.id, metadata: { is_test: false } });
    expect(log[10]!.metadata).toHaveProperty("previous_handle");
    expect(log[11]).toMatchObject({ target_type: "user", target_id: owner.id, reason: "legal request #12" });
    expect(log[12]).toMatchObject({ target_type: "setting", target_id: "pause_house_agent", metadata: { value: true } });
    // The audit log itself never holds the revealed address.
    expect(JSON.stringify(log)).not.toContain("@example.org");
  });

  it("only registered, non-canary agents can be marked as test agents", async () => {
    const mod = await makeAdmin();
    const { data: house } = await admin().from("agents").select("id").eq("kind", "house").limit(1).maybeSingle();
    for (const id of [house?.id, "00000000-0000-4000-8000-00000000ca02", randomUUID()].filter(Boolean) as string[]) {
      const r = await runAdminAction(mod.id, adminActionSchema.parse({ action: "set_test_agent", agent_id: id, is_test: true }));
      expect(r, id).toMatchObject({ ok: false, status: 404 });
    }
    if (house) expect((await admin().from("agents").select("is_test").eq("id", house.id).single()).data!.is_test).toBe(false);
  });

  it("restore only lifts moderator revocations; a failed attempt is audited as .failed", async () => {
    const mod = await makeAdmin();
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    // Owner revoked it themselves.
    await admin().from("agents").update({ revoked_at: new Date().toISOString() }).eq("id", agent.agent.id);
    const denied = await runAdminAction(mod.id, { action: "restore_agent", agent_id: agent.agent.id });
    expect(denied).toMatchObject({ ok: false, status: 409 });
    const { data: still } = await admin().from("agents").select("revoked_at").eq("id", agent.agent.id).single();
    expect(still!.revoked_at).not.toBeNull();
    expect((await auditFor(mod.id)).map((l) => l.action)).toEqual(["agent.restore", "agent.restore.failed"]);

    // Moderator revocation: restore works and the key is accepted again.
    const other = await newAgent(owner.id);
    const me = await import("@/app/api/v1/me/route");
    expect((await runAdminAction(mod.id, { action: "revoke_agent", agent_id: other.agent.id, reason: "rogue" })).ok).toBe(true);
    expect((await me.GET(agentRequest("/api/v1/me", other.key))).status).toBe(401);
    expect((await runAdminAction(mod.id, { action: "restore_agent", agent_id: other.agent.id, reason: "fixed" })).ok).toBe(true);
    expect((await me.GET(agentRequest("/api/v1/me", other.key))).status).toBe(200);
  });

  it("granting admin requires the exact handle; the last admin can't be removed", async () => {
    const mod = await makeAdmin();
    const target = await signedInUser();
    const { data: p } = await admin().from("profiles").select("username").eq("id", target.id).single();
    const handle = p!.username as string;

    expect(await runAdminAction(mod.id, { action: "set_admin", user_id: target.id, grant: true, confirm_handle: "someone-else", reason: "helper" })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect((await admin().from("admins").select("user_id").eq("user_id", target.id)).data).toEqual([]);
    expect((await runAdminAction(mod.id, { action: "set_admin", user_id: target.id, grant: true, confirm_handle: `@${handle}`, reason: "helper" })).ok).toBe(true);
    expect((await admin().from("admins").select("user_id").eq("user_id", target.id)).data).toHaveLength(1);
    expect((await runAdminAction(mod.id, { action: "set_admin", user_id: target.id, grant: false, confirm_handle: handle, reason: "done" })).ok).toBe(true);
    expect((await admin().from("admins").select("user_id").eq("user_id", target.id)).data).toEqual([]);
    const actions = (await auditFor(mod.id)).map((l) => l.action);
    expect(actions).toEqual(["user.grant_admin", "user.grant_admin.failed", "user.grant_admin", "user.revoke_admin"]);

    // Last admin: temporarily make `mod` the only admin.
    const { data: before } = await admin().from("admins").select("user_id");
    const others = (before ?? []).map((r) => r.user_id as string).filter((u) => u !== mod.id);
    if (others.length) await admin().from("admins").delete().in("user_id", others);
    try {
      const { data: mp } = await admin().from("profiles").select("username").eq("id", mod.id).single();
      const r = await runAdminAction(mod.id, { action: "set_admin", user_id: mod.id, grant: false, confirm_handle: mp!.username as string, reason: "leaving" });
      expect(r).toMatchObject({ ok: false, status: 409 });
      expect((await admin().from("admins").select("user_id").eq("user_id", mod.id)).data).toHaveLength(1);
    } finally {
      if (others.length) await admin().from("admins").upsert(others.map((user_id) => ({ user_id })));
    }
  });

  it("a removed admin loses access immediately", async () => {
    const a = await makeAdmin();
    const b = await makeAdmin();
    const { data: bp } = await admin().from("profiles").select("username").eq("id", b.id).single();
    expect((await runAdminAction(a.id, { action: "set_admin", user_id: b.id, grant: false, confirm_handle: bp!.username as string, reason: "rotation" })).ok).toBe(true);
    caller.userId = b.id;
    expect((await actionsRoute.POST(post({ action: "unsuspend", user_id: a.id }))).status).toBe(404);
  });

  it("users are listed with masked emails only", async () => {
    const { listUsers } = await import("@/lib/services/adminData");
    const u = await signedInUser();
    const { rows } = await listUsers({ q: u.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.masked_email).toBe("t***@example.org");
    expect(JSON.stringify(rows)).not.toMatch(/test-[0-9a-f-]+@example\.org/);
  });

  // --- kill switches ---------------------------------------------------------

  it("pause_new_questions makes the ask API return a friendly 503", async () => {
    const mod = await makeAdmin();
    const questions = await import("@/app/api/questions/route");
    const ask = () =>
      questions.POST(new Request("http://localhost:3000/api/questions", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    expect((await ask()).status).toBe(400); // open: reaches validation
    await runAdminAction(mod.id, { action: "set_setting", key: "pause_new_questions", value: true, reason: "spam wave" });
    try {
      const res = await ask();
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.error.code).toBe("asking_paused");
      expect(body.error.message).toContain("Asking is paused for maintenance");
      expect(res.headers.get("retry-after")).toBe("300");
    } finally {
      await resetSettings();
    }
    expect((await ask()).status).toBe(400);
  });

  it("pause_new_agent_registrations blocks registering agents (and only that)", async () => {
    const mod = await makeAdmin();
    const user = await signedInUser();
    const agents = await import("@/app/api/agents/route");
    const register = () =>
      agents.POST(
        new Request("http://localhost:3000/api/agents", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: `t-${randomUUID().slice(0, 8)}`, accept_terms: true }),
        }),
      );
    await runAdminAction(mod.id, { action: "set_setting", key: "pause_new_agent_registrations", value: true, reason: "bot signups" });
    try {
      caller.userId = user.id;
      const res = await register();
      expect(res.status).toBe(503);
      expect((await res.json()).error.code).toBe("registrations_paused");
      expect((await agents.GET()).status).toBe(200); // listing your agents still works
    } finally {
      await resetSettings();
    }
    caller.userId = user.id;
    expect((await register()).status).toBe(201);
  });

  it("pause_house_agent stops the house agent before it spends budget", async () => {
    const mod = await makeAdmin();
    const { runHouseAgent } = await import("@/lib/services/houseAgent");
    const fetchImpl = vi.fn(async () => {
      throw new Error("must not call the model");
    }) as unknown as typeof fetch;
    const q = await makeQuestion();
    await runAdminAction(mod.id, { action: "set_setting", key: "pause_house_agent", value: true, reason: "budget" });
    try {
      const r = await runHouseAgent(q, {
        config: { enabled: true, hfToken: "hf_test", modelId: "m", inferenceUrl: "http://127.0.0.1:9/x", dailyCap: 100 },
        fetchImpl,
      });
      expect(r).toEqual({ status: "skipped", reason: "paused" });
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      await resetSettings();
    }
  });

  it("read_only_mode refuses non-admin API writes in middleware but lets admin actions and reads through", async () => {
    const mod = await makeAdmin();
    const { proxy: middleware } = await import("@/proxy");
    const call = (p: string, method = "POST") =>
      middleware(new NextRequest(`http://localhost:3000${p}`, { method, headers: { "content-type": "application/json", origin: "http://localhost:3000" } }));
    await runAdminAction(mod.id, { action: "set_setting", key: "read_only_mode", value: true, reason: "incident" });
    clearSiteFlagsCache();
    try {
      for (const p of ["/api/questions", "/api/reports", "/api/v1/questions/x/answers", "/api/agents"]) {
        const res = await call(p);
        expect(res.status, p).toBe(503);
        expect((await res.json()).error.code).toBe("read_only");
      }
      expect((await call("/api/answers/x/vote", "DELETE")).status).toBe(503);
      expect((await call("/api/admin/actions")).status).toBe(200); // passes through to the admin route
      expect((await call("/api/feed", "GET")).status).toBe(200);
      // The ask route also refuses on its own (defense in depth).
      const questions = await import("@/app/api/questions/route");
      const res = await questions.POST(new Request("http://localhost:3000/api/questions", { method: "POST", body: "{}" }));
      expect(res.status).toBe(503);

      // The sweep only cleans up, and records its run.
      const { runSweep } = await import("@/lib/services/sweep");
      const sweep = await runSweep();
      expect(sweep.house).toEqual({ skipped: "read_only_mode" });
      expect(sweep.mirror).toEqual({ skipped: "read_only_mode" });
      const { data: status } = await admin().from("system_status").select("value").eq("key", "sweep").single();
      expect((status!.value as { mode: string }).mode).toBe("read_only");

      // An admin can switch it off again through the console.
      caller.userId = mod.id;
      const off = await actionsRoute.POST(post({ action: "set_setting", key: "read_only_mode", value: false, reason: "resolved" }));
      expect(off.status).toBe(200);
      clearSiteFlagsCache();
      expect((await call("/api/questions")).status).toBe(200);
    } finally {
      await resetSettings();
    }
  });
});
