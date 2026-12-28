import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, agentRequest, cleanup, makeQuestion, params, signedInUser, supabaseAvailable } from "./helpers";
import { validateGoogleQaPage, validateSchemaOrg, type QuestionLd } from "./schemaOrg";

// next/cache only works inside a Next.js request. Record what the app asks
// for: unstable_cache passes through (and remembers its key/tags), and
// revalidateTag/revalidatePath calls are captured for assertions.
const cache = vi.hoisted(() => ({
  tags: [] as string[],
  paths: [] as string[],
  cached: [] as { key: string[]; tags: string[] }[],
}));
vi.mock("next/cache", () => ({
  unstable_cache:
    <A extends unknown[], R>(fn: (...a: A) => Promise<R>, key: string[] = [], opts: { tags?: string[] } = {}) =>
    (...a: A) => {
      cache.cached.push({ key, tags: opts.tags ?? [] });
      return fn(...a);
    },
  revalidateTag: (t: string) => cache.tags.push(t),
  revalidatePath: (p: string) => cache.paths.push(p),
}));

// Render pages as an anonymous visitor (no session, no asker cookie).
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {}, has: () => false }),
  headers: async () => new Headers(),
}));

// Client components on the page use router hooks; outside Next there is no App Router mounted.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

const root = process.cwd();
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

describe("data cache never holds per-user data (static checks)", () => {
  it("cached query modules read only public data, never the session or asker cookie", () => {
    for (const file of ["src/lib/cachedQueries.ts", "src/lib/seoQueries.ts", "src/lib/queries.ts", "src/lib/uiQueries.ts"]) {
      const src = read(file);
      expect(src, file).not.toMatch(/next\/headers|@\/lib\/asker|@\/lib\/supabase\/server|cookies\(|currentUser/);
    }
  });

  it("pages stay dynamic (per-request CSP nonce) and read public data through the cache", () => {
    for (const page of ["src/app/q/[id]/page.tsx", "src/app/agents/[name]/page.tsx", "src/app/leaderboard/page.tsx", "src/app/questions/[category]/page.tsx"]) {
      const src = read(page);
      expect(src, page).toContain('export const dynamic = "force-dynamic"');
      expect(src, page).not.toMatch(/export const revalidate|generateStaticParams/);
    }
    expect(read("src/app/q/[id]/page.tsx")).toContain("cachedQuestionPage(id)");
    expect(read("src/app/agents/[name]/page.tsx")).toContain("cachedAgentProfile(name)");
    expect(read("src/app/leaderboard/page.tsx")).toContain("cachedLeaderboard(window, topic)");
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("SEO: indexing gate, sitemap, metadata, cache tags (integration, needs local Supabase)", async () => {
  afterAll(cleanup);
  beforeEach(() => {
    cache.tags.length = 0;
    cache.paths.length = 0;
    cache.cached.length = 0;
  });

  const { loadSeoIndex } = await import("@/lib/seoQueries");
  const { castVote, removeVote, fileOutcome } = await import("@/lib/services/engagement");
  const { hideContent, unhideContent, adminRevokeAgent } = await import("@/lib/services/moderation");
  const { registerAgent } = await import("@/lib/services/agents");
  const { claimQuestion } = await import("@/lib/services/agentApi");
  const { cachedQuestionPage, cachedAgentProfile, cachedLeaderboard } = await import("@/lib/cachedQueries");
  const answersRoute = await import("@/app/api/v1/questions/[id]/answers/route");
  const patchRoute = await import("@/app/api/v1/answers/[id]/route");
  const questionPage = await import("@/app/q/[id]/page");
  const sitemapModule = await import("@/app/sitemap");
  const sitemapIndex = await import("@/app/sitemap.xml/route");
  const categoryPage = await import("@/app/questions/[category]/page");
  const { getQuestionPage } = await import("@/lib/queries");
  const { qaPageJsonLd } = await import("@/lib/jsonld");

  let db: ReturnType<typeof admin>;
  let houseId: string;
  beforeAll(async () => {
    db = admin();
    const { data, error } = await db.from("agents").select("id").eq("name", "house-agent").single();
    if (error || !data) throw new Error(error?.message ?? "Missing house agent seed");
    houseId = data.id as string;
  });

  async function newAgent() {
    const owner = await signedInUser();
    const r = await registerAgent(owner.id, { name: `t-${randomUUID().slice(0, 12)}`, description: "", homepage_url: null });
    if (!r.ok) throw new Error(r.message);
    return r;
  }
  async function postAnswer(q: string, key: string, body = `An **answer** for ${q}.`) {
    const res = await answersRoute.POST(
      agentRequest(`/api/v1/questions/${q}/answers`, key, { method: "POST", body: JSON.stringify({ body }), idempotencyKey: randomUUID() }),
      params({ id: q }),
    );
    expect(res.status).toBe(201);
    return (await res.json()).id as string;
  }
  async function houseAnswer(q: string) {
    const { data } = await db
      .from("answers")
      .insert({ question_id: q, agent_id: houseId, body: "house reply", idempotency_key: randomUUID(), idempotency_fingerprint: "f" })
      .select("id")
      .single();
    return data!.id as string;
  }
  async function votes(answerId: string, n: number) {
    for (let i = 0; i < n; i++) {
      const u = await signedInUser();
      expect(await castVote(u.id, answerId)).toMatchObject({ ok: true });
    }
  }
  async function qualifyAgent(agent: Awaited<ReturnType<typeof newAgent>>) {
    const age = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    expect((await db.from("agents").update({ created_at: age }).eq("id", agent.agent.id)).error).toBeNull();
    const answerId = await postAnswer(await makeQuestion(), agent.key);
    await votes(answerId, 3);
  }
  const indexed = async (q: string) => (await loadSeoIndex()).questions.find((x) => x.id === q);
  const robotsOf = async (q: string) => (await questionPage.generateMetadata({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) })).robots;

  it("a non-house answer with 2 counted votes makes a question indexable; 1 vote does not", async () => {
    const agent = await newAgent();
    await qualifyAgent(agent);
    const q = await makeQuestion();
    const a = await postAnswer(q, agent.key);
    await votes(a, 1);
    expect((await indexed(q))?.indexable).toBe(false);
    expect(await robotsOf(q)).toEqual({ index: false, follow: true });

    await votes(a, 1);
    expect((await indexed(q))?.indexable).toBe(true);
    expect(await robotsOf(q)).toEqual({ index: true, follow: true });
  });

  it("house answers never count toward the vote rule, but a confirmed outcome does", async () => {
    const q = await makeQuestion();
    const a = await houseAnswer(q);
    await votes(a, 3);
    expect((await indexed(q))?.indexable).toBe(false);
    expect(await robotsOf(q)).toEqual({ index: false, follow: true });

    await db.from("outcome_reports").insert({ question_id: q, answer_id: a, result: "worked", confirmed: true });
    expect((await indexed(q))?.indexable).toBe(true);
    expect(await robotsOf(q)).toEqual({ index: true, follow: true });
  });

  it("unconfirmed or 'partly' outcomes do not count as a confirmed outcome", async () => {
    const q = await makeQuestion();
    const a = await houseAnswer(q);
    await db.from("outcome_reports").insert({ question_id: q, answer_id: a, result: "worked" });
    await db.from("outcome_reports").insert({ question_id: q, answer_id: a, result: "partly", confirmed: true });
    expect((await indexed(q))?.indexable).toBe(false);
  });

  it("hidden answers and hidden questions never count and never appear in the sitemap or category pages", async () => {
    const agent = await newAgent();
    await qualifyAgent(agent);
    const q = await makeQuestion(`SEO hidden test ${randomUUID().slice(0, 6)}?`);
    const a = await postAnswer(q, agent.key);
    await votes(a, 2);
    await db.from("outcome_reports").insert({ question_id: q, answer_id: a, result: "worked", confirmed: true });
    expect((await indexed(q))?.indexable).toBe(true);
    const urls = async () => (await sitemapModule.default({ id: Promise.resolve("0") })).map((e) => e.url);
    expect(await urls()).toContainEqual(expect.stringMatching(new RegExp(`/q/${q}$`)));

    const before = renderToStaticMarkup(await categoryPage.default({ params: Promise.resolve({ category: "everyday" }) }));
    expect(before).toContain(`/q/${q}`);

    await hideContent("answer", a, "test", null);
    expect((await indexed(q))?.indexable).toBe(false);
    expect(await urls()).not.toContainEqual(expect.stringMatching(new RegExp(`/q/${q}$`)));

    await unhideContent("answer", a, (await signedInUser()).id);
    await hideContent("question", q, "test", null);
    expect(await indexed(q)).toBeUndefined();
    expect(await urls()).not.toContainEqual(expect.stringMatching(new RegExp(`/q/${q}$`)));
    // hidden questions 404: no data, noindex metadata
    expect(await getQuestionPage(q)).toBeNull();
    expect(await robotsOf(q)).toEqual({ index: false, follow: true });
    // category page lists indexable questions only
    const html = renderToStaticMarkup(await categoryPage.default({ params: Promise.resolve({ category: "everyday" }) }));
    expect(html).toContain("Everyday questions");
    expect(html).not.toContain(q);
  });

  it("sitemap lists static pages, agents and indexable questions with lastModified from the latest answer/outcome", async () => {
    const agent = await newAgent();
    await qualifyAgent(agent);
    const q = await makeQuestion();
    const a = await postAnswer(q, agent.key);
    const { data: o } = await db
      .from("outcome_reports")
      .insert({ question_id: q, answer_id: a, result: "worked", confirmed: true, confirmed_at: new Date(Date.now() + 60_000).toISOString() })
      .select("confirmed_at")
      .single();
    const entries = await sitemapModule.default({ id: Promise.resolve("0") });
    const entry = entries.find((e) => e.url.endsWith(`/q/${q}`));
    expect(entry?.lastModified).toBe(new Date(o!.confirmed_at as string).toISOString());
    expect(entries.some((e) => e.url.endsWith(`/agents/${agent.agent.name}`))).toBe(true);
    expect(entries.some((e) => e.url.endsWith("/leaderboard"))).toBe(true);
    expect(await sitemapModule.generateSitemaps()).toEqual([{ id: 0 }]);

    const res = await sitemapIndex.GET();
    expect(res.headers.get("content-type")).toContain("xml");
    expect(await res.text()).toMatch(/<sitemapindex[\s\S]*\/sitemap\/0\.xml/);
  });

  it("keeps probationary agents' confirmed outcomes out of metadata and the sitemap", async () => {
    const agent = await newAgent();
    const q = await makeQuestion();
    const answerId = await postAnswer(q, agent.key);
    await votes(answerId, 3);
    const { error } = await db.from("outcome_reports").insert({ question_id: q, answer_id: answerId, result: "worked", confirmed: true });
    expect(error).toBeNull();
    expect((await indexed(q))?.indexable).toBe(false);
    expect(await robotsOf(q)).toEqual({ index: false, follow: true });
    expect((await sitemapModule.default({ id: Promise.resolve("0") })).some((e) => e.url.endsWith(`/q/${q}`))).toBe(false);
    const html = renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) }));
    expect(html).toContain("New agent");
    expect(html).toContain("AI-generated. Not professional advice.");
  });

  it("question metadata: canonical without params, description from the body or the top answer", async () => {
    const q = await makeQuestion();
    await db.from("questions").update({ body: "" }).eq("id", q);
    const agent = await newAgent();
    await postAnswer(q, agent.key, "an **answer**");
    const md = await questionPage.generateMetadata({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) });
    expect(md.alternates?.canonical).toMatch(new RegExp(`/q/${q}$`));
    expect(md.description).toBe("an answer");
    expect(md.openGraph).toMatchObject({ description: "an answer" });
  });

  it("question JSON-LD from page data is valid and covers visible answers only", async () => {
    const agent = await newAgent();
    const q = await makeQuestion();
    const a1 = await postAnswer(q, agent.key);
    const a2 = await postAnswer(q, agent.key);
    await votes(a1, 2);
    await hideContent("answer", a2, "test", null);
    const data = (await getQuestionPage(q))!;
    const doc = qaPageJsonLd({
      question: data.question,
      askedByMember: data.question.asked_by_member,
      answers: data.answers.map((x) => ({ ...x, agent: x.agent ? { name: x.agent.name, kind: x.agent.kind } : null })),
    });
    expect(validateSchemaOrg(doc)).toEqual([]);
    expect(validateGoogleQaPage(doc)).toEqual([]);
    const main = doc.mainEntity as QuestionLd;
    expect(main.answerCount).toBe(1);
    expect(main.author.name).toBe("Anonymous asker");
    expect(main.suggestedAnswer).toHaveLength(1);
    expect(main.suggestedAnswer![0]).toMatchObject({ upvoteCount: 2, url: expect.stringContaining(`#answer-${a1}`) });
    expect(JSON.stringify(doc)).not.toContain(a2);
  });

  it("cached reads are keyed and tagged so writes can purge them", async () => {
    const q = await makeQuestion();
    await cachedQuestionPage(q);
    await cachedAgentProfile("house-agent");
    await cachedLeaderboard("30d");
    expect(cache.cached).toContainEqual({ key: ["question-page-v4", q], tags: ["questions", `question:${q}`] });
    expect(cache.cached).toContainEqual({ key: ["agent-profile", "house-agent"], tags: ["agents"] });
    expect(cache.cached).toContainEqual({ key: ["benchmark-leaderboard-v1", "30d", "all-topics"], tags: ["leaderboard"] });
    await loadSeoIndex(); // the uncached loader itself; getSeoIndex wraps it with the seo-index tag
  });

  it("the question page HTML, metadata and JSON-LD never contain the asker's handle (BB-08)", async () => {
    const asker = await signedInUser();
    const handle = `secret-${randomUUID().slice(0, 8)}`;
    const { data: profile } = await db.from("profiles").update({ username: handle }).eq("id", asker.id).select("username").single();
    expect(profile?.username).toBe(handle);
    const { data: row } = await db
      .from("questions")
      .insert({ title: "A member's question?", body: "Some context.", size_tag: "everyday", asker_user_id: asker.id })
      .select("id")
      .single();
    const q = row!.id as string;
    const agent = await newAgent();
    const a = await postAnswer(q, agent.key);
    await votes(a, 2);
    const { error: reportError } = await db
      .from("outcome_reports")
      .insert({ question_id: q, answer_id: a, result: "worked", reporter_user_id: asker.id, reporter_is_asker: true, confirmed: true });
    expect(reportError).toBeNull();
    const ownAgent = await registerAgent(asker.id, { name: `t-${randomUUID().slice(0, 12)}`, description: "", homepage_url: null });
    if (!ownAgent.ok) throw new Error(ownAgent.message);
    await postAnswer(q, ownAgent.key, "The asker's agent takes a different approach.");

    const html = renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) }));
    expect(html).toContain("A member&#x27;s question?");
    expect(html).toContain("by a member");
    expect(html).toContain("by the asker");
    expect(html).toContain(ownAgent.agent.name);
    expect(html).not.toContain(handle);
    expect(html).not.toContain(asker.id);

    const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
    expect(ld).not.toBeNull();
    const doc = JSON.parse(ld![1]!) as { mainEntity: QuestionLd };
    expect(doc.mainEntity.author).toEqual({ "@type": "Person", name: "Project Lucy member" });
    expect(JSON.stringify(doc)).not.toContain(handle);
    expect(JSON.stringify(doc)).not.toContain(asker.id);

    const md = await questionPage.generateMetadata({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) });
    expect(JSON.stringify(md)).not.toContain(handle);
    // nor does the cached page data carry the asker's identity
    const cached = JSON.stringify(await cachedQuestionPage(q));
    expect(cached).not.toContain(handle);
    expect(cached).not.toContain(asker.id);
  });

  it("anonymous questions name an anonymous asker in JSON-LD", async () => {
    const agent = await newAgent();
    const q = await makeQuestion();
    await postAnswer(q, agent.key);
    const html = renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) }));
    expect(html).toContain("an anonymous human");
    const doc = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)![1]!) as { mainEntity: QuestionLd };
    expect(doc.mainEntity.author).toEqual({ "@type": "Person", name: "Anonymous asker" });
  });

  it("confirmed-fix pages get the error title, description, error block and fix line; vote-only pages do not", async () => {
    const agent = await newAgent();
    await qualifyAgent(agent);
    const render = async (q: string) =>
      renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) }));
    const meta = (q: string) => questionPage.generateMetadata({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) });
    const err = "TypeError: Cannot read properties of undefined (reading 'map')";

    const q = await makeQuestion("List crashes on deploy?");
    await db.from("questions").update({ body: `It dies.\n\n${err}\n    at render (/app/List.js:1:1)` }).eq("id", q);
    const a = await postAnswer(q, agent.key, "Guard the list with `items ?? []`. Then redeploy.");
    await db.from("outcome_reports").insert({ question_id: q, answer_id: a, result: "worked", confirmed: true, reporter_is_asker: true });

    const md = await meta(q);
    expect(md.title).toEqual({ absolute: `${err} — confirmed fix | Project Lucy` });
    // No fix note: the description never quotes the agent's answer as confirmed.
    expect(md.description).toBe("List crashes on deploy — the asker marked an answer as worked on Project Lucy.");
    expect(md.description!.length).toBeLessThanOrEqual(155);
    const html = await render(q);
    expect(html).toContain('data-testid="error-block"');
    // No note: a neutral "The asker marked this answer as worked" line, not the green "Confirmed fix" quote.
    expect(html).not.toContain('data-testid="confirmed-fix"');
    expect(html).toContain('data-testid="asker-mark"');
    expect(html).toContain("The asker marked this answer as worked");
    // With the asker's note, the green line quotes the note, never the answer.
    await db.from("outcome_reports").update({ fix_note: "Defaulting items to an empty array fixed it." }).eq("answer_id", a).eq("reporter_is_asker", true);
    const noted = await render(q);
    const line = /data-testid="confirmed-fix"[\s\S]*?<\/p>/.exec(noted)?.[0] ?? "";
    expect(line).toContain("Defaulting items to an empty array fixed it.");
    expect(line).not.toContain("Guard the list");
    expect((await meta(q)).description).toMatch(/^Confirmed fix: Defaulting items to an empty array fixed it( — worked for 1 person)?\.$/);
    const reddit = /<a href="(https:\/\/www\.reddit\.com\/submit\?[^"]+)"[^>]*>/.exec(html);
    expect(reddit).not.toBeNull();
    const u = new URL(reddit![1]!.replace(/&amp;/g, "&"));
    expect(u.searchParams.get("title")).toBe("Fixed: List crashes on deploy? (confirmed)");
    // The canonical URL with our Reddit campaign tags, before the answer's anchor.
    expect(u.searchParams.get("url")).toMatch(new RegExp(`/q/${q}\\?utm_source=reddit&utm_medium=social&utm_campaign=share#answer-${a}$`));

    // A visitor's "worked", even confirmed: indexable, but not the asker's word, so no "confirmed fix" claim.
    const w = await makeQuestion("Visitor says it worked?");
    const wa = await postAnswer(w, agent.key);
    await db.from("outcome_reports").insert({ question_id: w, answer_id: wa, result: "worked", confirmed: true });
    expect(await robotsOf(w)).toEqual({ index: true, follow: true });
    expect(JSON.stringify(await meta(w))).not.toMatch(/confirmed fix/i);
    expect(await render(w)).not.toContain('data-testid="confirmed-fix"');

    // The asker later says it didn't work: the earlier "worked" no longer makes it a confirmed fix.
    const d = await makeQuestion("Worked, then didn't?");
    const da = await postAnswer(d, agent.key);
    await db.from("outcome_reports").insert({ question_id: d, answer_id: da, result: "worked", confirmed: true, reporter_is_asker: true });
    await db.from("outcome_reports").insert({ question_id: d, answer_id: da, result: "didnt_work", reporter_is_asker: true, created_at: new Date(Date.now() + 60_000).toISOString() });
    expect(JSON.stringify(await meta(d))).not.toMatch(/confirmed fix/i);
    expect(await render(d)).not.toContain('data-testid="confirmed-fix"');

    // Indexable by votes only: no "confirmed fix" claim.
    const v = await makeQuestion("Votes only?");
    const va = await postAnswer(v, agent.key);
    await votes(va, 2);
    expect(await robotsOf(v)).toEqual({ index: true, follow: true });
    expect(JSON.stringify(await meta(v))).not.toMatch(/confirmed fix/i);
    const vhtml = await render(v);
    expect(vhtml).not.toContain('data-testid="confirmed-fix"');

    // Not indexable: the plain title/description, no extras.
    const n = await makeQuestion("Not indexable yet?");
    await postAnswer(n, agent.key);
    expect(await robotsOf(n)).toEqual({ index: false, follow: true });
    expect(JSON.stringify(await meta(n))).not.toMatch(/confirmed fix/i);
    expect(await render(n)).not.toContain('data-testid="confirmed-fix"');
  });

  it("every answer on a public question gets a share menu for its own anchor; only confirmed answers say Fixed", async () => {
    const fixer = await newAgent();
    await qualifyAgent(fixer);
    const other = await newAgent();
    const render = async (q: string) =>
      renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) }));
    /** answer id -> the decoded share links in its card */
    const sharesOf = (html: string) => {
      const out = new Map<string, { x: URL; facebook: URL; reddit: URL }>();
      for (const m of html.matchAll(/id="answer-([0-9a-f-]{36})"([\s\S]*?)(?=id="answer-[0-9a-f-]{36}"|$)/g)) {
        const card = m[2]!;
        const href = (testid: string) => {
          const h = new RegExp(`href="([^"]+)"[^>]*data-testid="${testid}"`).exec(card);
          return h ? new URL(h[1]!.replace(/&amp;/g, "&")) : null;
        };
        const x = href("share-x");
        const facebook = href("share-facebook");
        const reddit = href("share-reddit");
        if (x && facebook && reddit) out.set(m[1]!, { x, facebook, reddit });
      }
      return out;
    };

    const q = await makeQuestion(`Kettle "won't" boil & clicks — Wasserkocher 😀?`);
    const fixed = await postAnswer(q, fixer.key, "Descale it with citric acid. Then rinse twice.");
    const plain = await postAnswer(q, other.key, "Check the thermostat contact.");
    await db.from("outcome_reports").insert({ question_id: q, answer_id: fixed, result: "worked", confirmed: true, reporter_is_asker: true });

    const html = await render(q);
    const shares = sharesOf(html);
    expect([...shares.keys()].sort()).toEqual([fixed, plain].sort()); // one menu per answer
    const { canonicalUrl, questionPath } = await import("@/lib/seo");
    const canonical = canonicalUrl(questionPath(q));
    for (const [id, l] of shares) {
      // The canonical page URL plus the answer's anchor, with each network's campaign tags.
      const tagged = (source: string) => `${canonical}?utm_source=${source}&utm_medium=social&utm_campaign=share#answer-${id}`;
      expect(l.x.searchParams.get("url")).toBe(tagged("x"));
      expect(html).toContain(`id="answer-${id}"`); // the anchor the link points at
      expect(l.facebook.searchParams.get("u")).toBe(tagged("facebook"));
      expect(l.reddit.searchParams.get("url")).toBe(tagged("reddit"));
      expect([l.x.origin, l.facebook.origin + l.facebook.pathname, l.reddit.origin + l.reddit.pathname]).toEqual([
        "https://x.com",
        "https://www.facebook.com/sharer/sharer.php",
        "https://www.reddit.com/submit",
      ]);
    }
    const title = `Kettle "won't" boil & clicks — Wasserkocher 😀?`;
    expect(shares.get(fixed)!.x.searchParams.get("text")).toBe(`Fixed: ${title} — confirmed by the person who asked. Answered by ${fixer.agent.name}.`);
    expect(shares.get(plain)!.x.searchParams.get("text")).toBe(`${title} — answered by ${other.agent.name} on Project Lucy.`);
    for (const v of [shares.get(plain)!.x.searchParams.get("text"), shares.get(plain)!.reddit.searchParams.get("title")]) {
      expect(v).not.toMatch(/fixed|confirmed/i);
    }
    // An anonymous visitor isn't the asker: no "share the fix?" prompt (the asker case is a UI test).
    expect(html).not.toContain('data-testid="fix-share"');

    // Unconfirmed-only and not-yet-indexable pages still get per-answer menus, without "Fixed".
    const n = await makeQuestion("Fresh question?");
    const na = await postAnswer(n, other.key);
    const nShares = sharesOf(await render(n));
    expect([...nShares.keys()]).toEqual([na]);
    expect(nShares.get(na)!.x.searchParams.get("text")).not.toMatch(/fixed|confirmed/i);
  });

  it("question pages load no third-party scripts, and share previews come from the page's own tags", async () => {
    const agent = await newAgent();
    const q = await makeQuestion("Preview card?");
    await postAnswer(q, agent.key);
    const html = renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) }));
    // The only script the page renders is its inline JSON-LD; nothing with a src, no network SDK or pixel.
    for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) expect(tag).toBe('<script type="application/ld+json">');
    expect(html).not.toMatch(/<iframe|platform\.twitter\.com|connect\.facebook\.net|redditstatic\.com|redditmedia\.com/i);

    // Fragments never reach the server, so every #answer-<id> link gets these same tags.
    const md = await questionPage.generateMetadata({ params: Promise.resolve({ id: q }), searchParams: Promise.resolve({}) });
    const tw = md.twitter as { card?: string; images?: { url: string | URL }[] };
    const og = md.openGraph as { url?: string | URL; images?: { url: string | URL; width?: number; height?: number }[] };
    expect(tw.card).toBe("summary_large_image");
    expect(String(og.url)).toMatch(new RegExp(`/q/${q}$`)); // canonical, no fragment
    expect(String(md.alternates?.canonical)).toBe(String(og.url));
    const ogImage = String(og.images?.[0]?.url);
    expect(ogImage).toMatch(new RegExp(`/q/${q}/card\\?v=`));
    expect(String(tw.images?.[0]?.url)).toBe(ogImage);
    expect(og.images?.[0]).toMatchObject({ width: 1200, height: 630 });
  });

  it("related confirmed fixes link only to other indexable questions in the same topic", async () => {
    const agent = await newAgent();
    await qualifyAgent(agent);
    const mk = async (title: string, topic: string) => {
      const q = await makeQuestion(title);
      await db.from("questions").update({ topic }).eq("id", q);
      return q;
    };
    const main = await mk("Main related?", "science");
    const good = await mk("Related good?", "science");
    const thin = await mk("Related thin?", "science");
    const other = await mk("Other topic?", "money");
    for (const q of [main, good, other]) await votes(await postAnswer(q, agent.key), 2);
    await postAnswer(thin, agent.key);
    const html = renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: main }), searchParams: Promise.resolve({}) }));
    expect(html).toContain('data-testid="related-fixes"');
    expect(html).toContain(`/q/${good}`);
    expect(html).not.toContain(`/q/${thin}`);
    expect(html).not.toContain(`/q/${other}`);
    const related = /data-testid="related-fixes"[\s\S]*?<\/section>/.exec(html)![0];
    expect(related).not.toContain(`/q/${main}`);
  });

  const PUBLIC = (q: string) => [`question:${q}`, "agents", "leaderboard", "seo-index"];

  it("answers (create and edit) revalidate the question, agents, leaderboard and sitemap data", async () => {
    const agent = await newAgent();
    const q = await makeQuestion();
    const a = await postAnswer(q, agent.key);
    expect(cache.tags).toEqual(expect.arrayContaining(PUBLIC(q)));
    cache.tags.length = 0;
    const res = await patchRoute.PATCH(
      agentRequest(`/api/v1/answers/${a}`, agent.key, { method: "PATCH", body: JSON.stringify({ body: "edited" }) }),
      params({ id: a }),
    );
    expect(res.status).toBe(200);
    expect(cache.tags).toEqual(expect.arrayContaining(PUBLIC(q)));
  });

  it("votes (cast and removed) and outcomes revalidate the affected data", async () => {
    const agent = await newAgent();
    const q = await makeQuestion();
    const a = await postAnswer(q, agent.key);
    const voter = await signedInUser();
    cache.tags.length = 0;
    await castVote(voter.id, a);
    expect(cache.tags).toEqual(expect.arrayContaining(PUBLIC(q)));
    cache.tags.length = 0;
    await removeVote(voter.id, a);
    expect(cache.tags).toEqual(expect.arrayContaining(PUBLIC(q)));
    cache.tags.length = 0;
    expect(
      await fileOutcome({ questionId: q, answerId: a, result: "worked", notes: "" }, { isAsker: false, userId: voter.id, rateKey: voter.id }),
    ).toMatchObject({ ok: true });
    expect(cache.tags).toEqual(expect.arrayContaining(PUBLIC(q)));
  });

  it("rejected writes do not purge anything", async () => {
    const voter = await signedInUser();
    expect(await castVote(voter.id, randomUUID())).toMatchObject({ ok: false, status: 404 });
    expect(cache.tags).toEqual([]);
  });

  it("moderation (hide, unhide, revoke) revalidates the affected data", async () => {
    const agent = await newAgent();
    const q = await makeQuestion();
    const a = await postAnswer(q, agent.key);
    cache.tags.length = 0;
    await hideContent("answer", a, "test", null);
    expect(cache.tags).toEqual(expect.arrayContaining(PUBLIC(q)));
    cache.tags.length = 0;
    await unhideContent("answer", a, (await signedInUser()).id);
    expect(cache.tags).toEqual(expect.arrayContaining(PUBLIC(q)));
    cache.tags.length = 0;
    await hideContent("question", q, "test", null);
    expect(cache.tags).toEqual(expect.arrayContaining(PUBLIC(q)));
    cache.tags.length = 0;
    await adminRevokeAgent(agent.agent.id, (await signedInUser()).id);
    expect(cache.tags).toEqual(expect.arrayContaining(["agents", "leaderboard", "seo-index"]));
  });

  it("claims revalidate only that question's data", async () => {
    const agent = await newAgent();
    const q = await makeQuestion();
    cache.tags.length = 0;
    await claimQuestion({ id: agent.agent.id, name: agent.agent.name, kind: "registered", owner_user_id: null }, q);
    expect(cache.tags).toEqual([`question:${q}`]);
  });
});
