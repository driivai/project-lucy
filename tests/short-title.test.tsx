import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { displayTitle, firstOfSeveralSentences, SHORT_TITLE_MAX, titleNeedsFullText, validShortTitle } from "@/lib/titles";
import { askQuestionSchema, editTitleSchema } from "@/lib/validation";
import { admin, cleanup, params, signedInUser, supabaseAvailable } from "./helpers";

// Short title, full question: new questions need an 8-90 character title; older long one-line
// questions get a display title that is never cut mid-sentence, and keep their full text on the page.

const session = vi.hoisted(() => ({ user: null as { id: string } | null, cookies: new Map<string, string>() }));
vi.mock("@/lib/supabase/server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/server")>()),
  currentUser: async () => session.user,
}));
vi.mock("next/headers", async (orig) => ({
  ...(await orig<typeof import("next/headers")>()),
  cookies: async () => ({
    get: (name: string) => (session.cookies.has(name) ? { name, value: session.cookies.get(name)! } : undefined),
    getAll: () => [],
    set: () => {},
    has: (name: string) => session.cookies.has(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
  revalidatePath: () => {},
}));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

describe("display titles (unit)", () => {
  it("keeps a short title whole", () => {
    expect(displayTitle("Why does pip install fail on macOS 14?")).toBe("Why does pip install fail on macOS 14?");
    expect(titleNeedsFullText("Why does pip install fail on macOS 14?")).toBe(false);
  });

  it("uses an older long question's first full sentence, never a cut-off fragment", () => {
    const old =
      "My Next.js build fails with a module not found error after upgrading to 15.5. I already deleted node_modules and the lockfile and it still happens on CI.";
    expect(old.length).toBeGreaterThan(SHORT_TITLE_MAX);
    const t = displayTitle(old);
    expect(t).toBe("My Next.js build fails with a module not found error after upgrading to 15.5.");
    expect(t).not.toMatch(/…$/);
    expect(old.startsWith(t)).toBe(true);
    expect(titleNeedsFullText(old)).toBe(true);
  });

  it("never splits on abbreviations, versions or file names", () => {
    expect(firstOfSeveralSentences("Running main.py with node 20.1 e.g. on CI fails. Why?")).toBe("Running main.py with node 20.1 e.g. on CI fails.");
    expect(firstOfSeveralSentences("Use e.g. Docker for this problem")).toBeNull();
  });

  it("shows a single long sentence whole rather than cutting it", () => {
    const one = "how do i get my python script that reads a csv file from an s3 bucket and writes to postgres to stop timing out after ten minutes on lambda";
    expect(displayTitle(one)).toBe(one);
    expect(titleNeedsFullText(one)).toBe(false);
  });

  it("validates new and edited titles at 8-90 characters", () => {
    expect(validShortTitle("short")).toBe(false);
    expect(validShortTitle("A fine short title")).toBe(true);
    expect(validShortTitle("x".repeat(91))).toBe(false);
    expect(askQuestionSchema.safeParse({ title: "x".repeat(91) }).success).toBe(false);
    expect(askQuestionSchema.safeParse({ title: "x".repeat(90) }).success).toBe(true);
    expect(askQuestionSchema.safeParse({ title: "  Why   is it slow?  " }).data?.title).toBe("Why is it slow?");
    expect(askQuestionSchema.safeParse({ title: "tiny" }).success).toBe(false);
    expect(editTitleSchema.safeParse({ title: "A fine short title", extra: 1 }).success).toBe(false);
  });
});

const available = await supabaseAvailable();
// A fresh client IP per request, so write limits filled by earlier runs never interfere.
const testIp = () => `2001:db8::${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}`;

describe.skipIf(!available)("short titles (integration, needs local Supabase)", async () => {
  const { identityHash } = await import("@/lib/crypto");
  const { serverEnv } = await import("@/lib/env");
  const { ASKER_COOKIE } = await import("@/lib/asker");
  const titleRoute = await import("@/app/api/questions/[id]/title/route");
  const questionPage = await import("@/app/q/[id]/page");
  const db = admin();
  const ids: string[] = [];

  afterEach(() => {
    session.user = null;
    session.cookies.clear();
  });
  afterAll(async () => {
    await db.from("questions").delete().in("id", ids);
    await cleanup();
  });

  async function question(title: string) {
    const token = randomUUID().replace(/-/g, "").repeat(2);
    const { data } = await db.from("questions").insert({ title, body: "" }).select("id").single();
    ids.push(data!.id);
    await db.from("question_askers").insert({ question_id: data!.id, token_hash: identityHash(token, serverEnv.identityHashSecret) });
    return { id: data!.id as string, token };
  }
  const edit = (id: string, title: string) =>
    titleRoute.POST(new Request(`http://localhost/api/questions/${id}/title`, { method: "POST", body: JSON.stringify({ title }), headers: { "x-forwarded-for": testIp() } }), params({ id }));

  it("only the asker can edit the title; edits are logged privately and redacted", async () => {
    const q = await question("Why does my build fail on CI only?");
    expect((await edit(q.id, "A different title here")).status).toBe(403);
    session.user = { id: (await signedInUser()).id };
    expect((await edit(q.id, "A different title here")).status).toBe(403);
    session.user = null;

    session.cookies.set(ASKER_COOKIE, q.token);
    expect((await edit(q.id, "x".repeat(91))).status).toBe(400);
    expect((await edit(q.id, "short")).status).toBe(400);
    const ok = await edit(q.id, "Build fails on CI only, email jane.doe@gmail.com");
    expect(ok.status).toBe(200);
    const json = (await ok.json()) as { title: string };
    expect(json.title).not.toContain("jane.doe@gmail.com");
    const { data: row } = await db.from("questions").select("title").eq("id", q.id).single();
    expect(row!.title).toBe(json.title);
    const { data: log } = await db.from("question_title_revisions").select("previous_title, new_title").eq("question_id", q.id);
    expect(log).toEqual([{ previous_title: "Why does my build fail on CI only?", new_title: json.title }]);
  });

  it("an older question shows its first sentence as the heading and keeps the full text visible", async () => {
    const long =
      "My Next.js build fails with a module not found error after upgrading to 15.5. I already deleted node_modules and the lockfile and it still happens on CI.";
    const q = await question(long);
    const html = renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: q.id }), searchParams: Promise.resolve({}) }));
    expect(html).toMatch(/<h1[^>]*>My Next\.js build fails with a module not found error after upgrading to 15\.5\.<\/h1>/);
    expect(html).toContain('data-testid="full-question"');
    expect(html).toContain("I already deleted node_modules and the lockfile and it still happens on CI.");

    const short = await question("Why does my build fail on CI only?");
    const html2 = renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: short.id }), searchParams: Promise.resolve({}) }));
    expect(html2).not.toContain('data-testid="full-question"');
  });

  it("the ask endpoint rejects a title over 90 characters", async () => {
    const route = await import("@/app/api/questions/route");
    const res = await route.POST(
      new Request("http://localhost/api/questions", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.77" },
        body: JSON.stringify({ title: "x ".repeat(60), body: "" }),
      }),
    );
    expect(res.status).toBe(400);
  });
});
