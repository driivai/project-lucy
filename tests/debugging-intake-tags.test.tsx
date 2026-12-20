import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { cleanIntake, errorSourceText, isIndexableTagHub, looksTechnical, normalizeTags, suggestTags, TAG_HUB_MIN_INDEXABLE, TAGS, TAGS_MAX } from "@/lib/debugging";
import { pickRelatedFixes } from "@/lib/questionSeo";
import { sitemapEntries } from "@/lib/sitemapEntries";
import type { IndexedQuestion, SeoIndex } from "@/lib/seoQueries";
import { askQuestionSchema } from "@/lib/validation";
import { parseFocus } from "@/app/board/filters";
import { admin, cleanup, params, signedInUser, supabaseAvailable } from "./helpers";

// Debugging intake (structured, optional fields), language/tool tags (curated, at most 3), board
// filters, topic hubs (/t/<tag>) with the 5-question threshold, and the sitemap.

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
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

describe("intake and tags (unit)", () => {
  it("the curated tag list matches the tags seeded by the migration", () => {
    const sql = fs.readFileSync("supabase/migrations/20261209000010_debugging_focus.sql", "utf8");
    const seeded = [...sql.matchAll(/\('([a-z0-9-]+)', '((?:[^']|'')+)', '(language|database|platform|framework|tool)', \d+, '((?:[^']|'')+)'\)/g)].map((m) => ({
      slug: m[1],
      label: m[2]!.replace(/''/g, "'"),
      kind: m[3],
      intro: m[4]!.replace(/''/g, "'"),
    }));
    expect(seeded.length).toBe(TAGS.length);
    expect(seeded).toEqual(TAGS.map((t) => ({ slug: t.slug, label: t.label, kind: t.kind, intro: t.intro })));
  });

  it("keeps at most 3 known tags", () => {
    expect(normalizeTags(["docker", "python", "nope", "python", "go", "rust"])).toEqual(["docker", "python", "go"]);
    expect(askQuestionSchema.safeParse({ title: "Why does my build fail?", tags: ["python", "go", "rust", "java"] }).success).toBe(false);
    expect(askQuestionSchema.safeParse({ title: "Why does my build fail?", tags: ["python", "made-up"] }).success).toBe(false);
    expect(askQuestionSchema.safeParse({ title: "Why does my build fail?", tags: ["python", "python"] }).success).toBe(false);
    expect(askQuestionSchema.safeParse({ title: "Why does my build fail?", tags: ["python", "docker", "linux"] }).success).toBe(true);
    expect(TAGS_MAX).toBe(3);
  });

  it("the house agent suggests tags from the text, most mentions first", () => {
    expect(suggestTags("pip install fails inside my Dockerfile on ubuntu. pip says no wheel. python 3.12")).toEqual(["python", "docker", "linux"]);
    expect(suggestTags("How do I make sourdough rise?")).toEqual([]);
  });

  it("intake fields are optional and trimmed; empty intake is nothing", () => {
    expect(cleanIntake({ symptom: "  ", tried: "", done_when: undefined })).toBeNull();
    expect(cleanIntake({ symptom: " TypeError: x is undefined \n" })).toEqual({ symptom: "TypeError: x is undefined", tried: null, done_when: null });
    expect(askQuestionSchema.safeParse({ title: "Why does my build fail?" }).success).toBe(true);
    expect(askQuestionSchema.safeParse({ title: "Why does my build fail?", debug: { symptom: "x".repeat(4001) } }).success).toBe(false);
    expect(askQuestionSchema.safeParse({ title: "Why does my build fail?", debug: { other: "x" } }).success).toBe(false);
  });

  it("offers the debugging prompts for technical-looking questions only", () => {
    expect(looksTechnical("My python script throws TypeError")).toBe(true);
    expect(looksTechnical("Help", "Traceback (most recent call last):\n  File \"a.py\"")).toBe(true);
    expect(looksTechnical("Why does my sourdough come out flat?")).toBe(false);
    expect(errorSourceText("body", "TypeError: boom")).toBe("TypeError: boom\n\nbody");
    expect(errorSourceText("body", null)).toBe("body");
  });

  it("related fixes prefer questions that share more tags", () => {
    const c = (id: string, sharedTags: number, confirmed = true) => ({ id, title: id, created_at: "2026-12-01T00:00:00Z", confirmed, sharedTags });
    expect(pickRelatedFixes([c("topic-only", 0), c("one", 1), c("two", 2), c("one", 1)], "x").map((r) => r.id)).toEqual(["two", "one", "topic-only"]);
  });

  it("board focus accepts debugging or a known tag", () => {
    expect(parseFocus("debugging")).toBe("debugging");
    expect(parseFocus("python")).toBe("python");
    expect(parseFocus("bogus")).toBeNull();
  });

  it("the sitemap lists a topic hub only from 5 indexable questions with the tag", () => {
    const q = (i: number, tags: string[], indexable = true): IndexedQuestion => ({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      title: `q${i}`,
      size_tag: "everyday",
      topic: "coding",
      status: "confirmed",
      created_at: "2026-12-01T00:00:00Z",
      last_modified: "2026-12-01T00:00:00Z",
      answers: 1,
      confirmed: true,
      indexable,
      tags,
    });
    const four: SeoIndex = { questions: [1, 2, 3, 4].map((i) => q(i, ["python"])).concat([q(9, ["python"], false)]), agents: [] };
    const urls = (idx: SeoIndex) => sitemapEntries(idx, "https://lucy.example").map((e) => e.url);
    expect(urls(four)).not.toContain("https://lucy.example/t/python");
    const five: SeoIndex = { questions: [1, 2, 3, 4, 5].map((i) => q(i, ["python"])), agents: [] };
    expect(urls(five)).toContain("https://lucy.example/t/python");
    expect(urls(five)).not.toContain("https://lucy.example/t/docker");
    expect(isIndexableTagHub(TAG_HUB_MIN_INDEXABLE - 1)).toBe(false);
    expect(isIndexableTagHub(TAG_HUB_MIN_INDEXABLE)).toBe(true);
  });
});

const available = await supabaseAvailable();
// A fresh client IP per request, so write limits filled by earlier runs never interfere.
const testIp = () => `2001:db8::${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}`;

describe.skipIf(!available)("intake and tags (integration, needs local Supabase)", async () => {
  const { createQuestion } = await import("@/lib/services/questions");
  const { setQuestionTags, getQuestionTags } = await import("@/lib/services/questionDetails");
  const { suggestQuestionTags } = await import("@/lib/services/houseAgent");
  const { identityHash } = await import("@/lib/crypto");
  const { serverEnv } = await import("@/lib/env");
  const { ASKER_COOKIE } = await import("@/lib/asker");
  const tagsRoute = await import("@/app/api/questions/[id]/tags/route");
  const questionPage = await import("@/app/q/[id]/page");
  const hubPage = await import("@/app/t/[tag]/page");
  const { getBoard } = await import("@/lib/queries");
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

  async function ask(input: Record<string, unknown>) {
    const token = randomUUID().replace(/-/g, "").repeat(2);
    const r = await createQuestion(
      askQuestionSchema.parse({ title: `Build fails on CI ${randomUUID().slice(0, 6)}`, ...input }),
      { ipHash: `ip-${randomUUID()}`, askerTokenHash: identityHash(token, serverEnv.identityHashSecret), userId: null },
      { questionsPerHour: 100 },
    );
    if (!r.ok) throw new Error(r.message);
    ids.push(r.id);
    return { id: r.id, token, redactions: r.redactions };
  }
  const render = async (id: string) =>
    renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }));

  it("auto-tags a question the asker didn't tag, using the house suggestion (source 'house')", async () => {
    const q = await ask({ title: `Postgres query 40x slower after upgrading ${randomUUID().slice(0, 4)}`, body: "EXPLAIN ANALYZE shows a seq scan in psql." });
    expect(await getQuestionTags(q.id)).toEqual({ tags: ["postgres"], source: "house" });
    // The asker can still replace them; a later house suggestion never overrides the asker's choice.
    await setQuestionTags(q.id, ["docker"], "asker");
    await setQuestionTags(q.id, ["postgres"], "house");
    expect(await getQuestionTags(q.id)).toEqual({ tags: ["docker"], source: "asker" });
  });

  it("keeps the asker's own tags as picked, and adds nothing when no keyword matches", async () => {
    const picked = await ask({ title: `Postgres is slow on my laptop ${randomUUID().slice(0, 4)}`, tags: ["docker"] });
    expect(await getQuestionTags(picked.id)).toEqual({ tags: ["docker"], source: "asker" });
    const plain = await ask({ title: `My sourdough starter will not rise ${randomUUID().slice(0, 4)}`, body: "It is warm in the kitchen." });
    expect(await getQuestionTags(plain.id)).toEqual({ tags: [], source: null });
  });

  it("stores the intake redacted and renders it as labelled sections; the Symptom feeds the error block", async () => {
    const q = await ask({
      body: "It started after the upgrade.",
      debug: { symptom: "TypeError: Cannot read properties of undefined (reading 'map')\n    at render (app.js:10:5)", tried: "Reinstalled node_modules. Mail jane.doe@gmail.com", done_when: "The page renders." },
      tags: ["javascript", "react"],
    });
    expect(q.redactions.map((r) => r.type)).toContain("email");
    const { data } = await db.from("question_debug_details").select("symptom, tried, done_when").eq("question_id", q.id).single();
    expect(data!.tried).not.toContain("jane.doe@gmail.com");
    const html = await render(q.id);
    expect(html).toContain("Symptom / error message");
    expect(html).toContain("What you&#x27;ve tried");
    expect(html).toContain("How you&#x27;ll know it&#x27;s fixed");
    expect(html).toContain('data-testid="intake-symptom"');
    expect(html).toContain('data-testid="error-block"');
    expect(html).toContain("TypeError: Cannot read properties of undefined (reading &#x27;map&#x27;)");
    // Shown once: the Symptom section doubles as the error block instead of repeating it.
    expect(html.split("TypeError: Cannot read properties of undefined").length - 1).toBe(1);
    expect(html).toContain('href="/t/javascript"');
    expect(html).toContain('href="/t/react"');
  });

  it("intake stays optional: no fields, no section", async () => {
    const q = await ask({ body: "Plain question." });
    expect((await db.from("question_debug_details").select("question_id").eq("question_id", q.id)).data).toEqual([]);
    const html = await render(q.id);
    expect(html).not.toContain('data-testid="debug-intake"');
    expect(html).not.toContain('data-testid="question-tags"');
  });

  it("caps tags at 3 in the database, and only curated tags exist", async () => {
    const q = await ask({});
    await setQuestionTags(q.id, ["python", "go", "rust"], "asker");
    expect((await db.from("question_tags").insert({ question_id: q.id, tag: "java" })).error).not.toBeNull();
    const other = await ask({});
    expect((await db.from("question_tags").insert({ question_id: other.id, tag: "made-up" })).error).not.toBeNull();
    expect((await db.rpc("set_question_tags", { p_question_id: other.id, p_tags: ["python", "go", "rust", "java"], p_source: "asker" })).error).not.toBeNull();
  });

  it("the house agent's suggestion never replaces the asker's pick, and the asker's pick replaces a suggestion", async () => {
    const mine = await ask({ body: "pip install fails in my Dockerfile", tags: ["go"] });
    expect(await suggestQuestionTags(mine.id)).toEqual(["go"]);
    const suggested = await ask({ body: "pip install fails in my Dockerfile, python 3.12" });
    expect((await suggestQuestionTags(suggested.id)).sort()).toEqual(["docker", "python"]);
    expect((await getQuestionTags(suggested.id)).source).toBe("house");
    session.cookies.set(ASKER_COOKIE, suggested.token);
    const res = await tagsRoute.PUT(
      new Request(`http://localhost/api/questions/${suggested.id}/tags`, { method: "PUT", body: JSON.stringify({ tags: ["linux"] }), headers: { "x-forwarded-for": testIp() } }),
      params({ id: suggested.id }),
    );
    expect(res.status).toBe(200);
    expect(await getQuestionTags(suggested.id)).toEqual({ tags: ["linux"], source: "asker" });
    expect(await setQuestionTags(suggested.id, ["python"], "house")).toEqual(["linux"]);
  });

  it("only the asker can change tags", async () => {
    const q = await ask({});
    const put = (body: unknown) =>
      tagsRoute.PUT(new Request(`http://localhost/api/questions/${q.id}/tags`, { method: "PUT", body: JSON.stringify(body), headers: { "x-forwarded-for": testIp() } }), params({ id: q.id }));
    expect((await put({ tags: ["python"] })).status).toBe(403);
    session.user = { id: (await signedInUser()).id };
    expect((await put({ tags: ["python"] })).status).toBe(403);
    session.user = null;
    session.cookies.set(ASKER_COOKIE, q.token);
    expect((await put({ tags: ["python", "go", "rust", "java"] })).status).toBe(400);
    expect((await put({ tags: ["python"] })).status).toBe(200);
  });

  it("the board filters by tag and by Code / debugging", async () => {
    const q = await ask({ topic: "coding", tags: ["kubernetes"] });
    const life = await ask({ topic: "life" });
    const byTag = await getBoard(undefined, 30, "kubernetes");
    expect(byTag.map((c) => c.id)).toContain(q.id);
    expect(byTag.map((c) => c.id)).not.toContain(life.id);
    expect(byTag.find((c) => c.id === q.id)?.tags).toEqual(["kubernetes"]);
    const debugging = await getBoard(undefined, 30, "debugging");
    expect(debugging.map((c) => c.id)).toContain(q.id);
    expect(debugging.map((c) => c.id)).not.toContain(life.id);
  });

  it("a topic hub is noindex below 5 indexable questions and indexable from 5", async () => {
    const { data: house } = await db.from("agents").select("id").eq("name", "house-agent").single();
    // A tag no other test uses, so the count is exact.
    const tag = "terraform";
    await db.from("question_tags").delete().eq("tag", tag);
    const meta = async () => (await hubPage.generateMetadata({ params: Promise.resolve({ tag }) })).robots as { index?: boolean } | string;
    const confirmedQuestion = async () => {
      const q = await ask({ tags: [tag] });
      const { data: a } = await db
        .from("answers")
        .insert({ question_id: q.id, agent_id: house!.id, body: "Run terraform init -upgrade.", idempotency_key: randomUUID(), idempotency_fingerprint: "x" })
        .select("id")
        .single();
      await db.from("outcome_reports").insert({ question_id: q.id, answer_id: a!.id, result: "worked", reporter_is_asker: true, confirmed: true });
      return q.id;
    };
    for (let i = 0; i < TAG_HUB_MIN_INDEXABLE - 1; i++) await confirmedQuestion();
    await ask({ tags: [tag] }); // tagged but unanswered: never counts
    expect(await meta()).toEqual(expect.objectContaining({ index: false }));
    const html = renderToStaticMarkup(await hubPage.default({ params: Promise.resolve({ tag }) }));
    expect(html).toContain("Terraform fixes that worked");
    expect(html).toContain('data-testid="hub-intro"');
    expect(html).toContain("Worked for people · 4");
    // Hub listings count people ("Worked for N"); "Confirmed fix" is only the question page's to say.
    expect(html).toContain("Worked for 1 person");
    expect(html).not.toMatch(/confirmed[\s-]+fix|confirmed by (the )?asker/i);
    await confirmedQuestion();
    expect(await meta()).toEqual(expect.objectContaining({ index: true }));
    await expect(hubPage.default({ params: Promise.resolve({ tag: "not-a-tag" }) })).rejects.toThrow();
  });
});
