import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  agentTitle,
  canonicalUrl,
  categoryBySlug,
  categoryPath,
  CATEGORIES,
  chunk,
  HOME_TITLE,
  isIndexableQuestion,
  META_DESCRIPTION_MAX,
  pageMetadata,
  questionDescription,
  robotsFor,
  ROBOTS_DISALLOW,
  sitemapCount,
  sitemapIndexXml,
  stripMarkdown,
  toIndexabilityAnswers,
} from "@/lib/seo";
import {
  ANONYMOUS_ASKER,
  organizationJsonLd,
  profilePageJsonLd,
  qaPageJsonLd,
  serializeJsonLd,
  websiteJsonLd,
  type QaAnswerInput,
} from "@/lib/jsonld";
import { sitemapEntries } from "@/lib/sitemapEntries";
import type { IndexedQuestion, SeoIndex } from "@/lib/seoQueries";
import { validateGoogleQaPage, validateSchemaOrg, type QuestionLd } from "./schemaOrg";

const SITE = "https://lucy.example";
const root = process.cwd();
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

describe("robots.txt", () => {
  it("lists crawl rules and the sitemap without advertising the admin console in production", () => {
    const r = robotsFor({ VERCEL_ENV: "production" }, SITE);
    const rule = Array.isArray(r.rules) ? r.rules[0]! : r.rules;
    expect(rule.userAgent).toBe("*");
    expect(rule.allow).toBe("/");
    expect(rule.disallow).toEqual(["/api/", "/auth/", "/login", "/join", "/welcome", "/me", "/settings", "/q/*/manage"]);
    expect(JSON.stringify(r)).not.toContain("/admin");
    expect(r.sitemap).toBe(`${SITE}/sitemap.xml`);
  });

  it.each([{ VERCEL_ENV: "preview" }, { VERCEL_ENV: "development" }, {}])("disallows everything off production (%o)", (env) => {
    const r = robotsFor(env, SITE);
    const rule = Array.isArray(r.rules) ? r.rules[0]! : r.rules;
    expect(rule.disallow).toBe("/");
    expect(rule.allow).toBeUndefined();
    expect(r.sitemap).toBeUndefined();
  });

  it("keeps the manage flow out of crawlers", () => {
    expect(ROBOTS_DISALLOW).toContain("/q/*/manage");
  });
});

describe("isIndexableQuestion (indexing quality gate)", () => {
  const ans = (agent_kind: "registered" | "house" | null, votes: number, confirmed_worked = 0, probation = false) =>
    ({ agent_kind, probation, votes, confirmed_worked });

  it("indexes a question with a counted confirmed outcome, from any agent", () => {
    expect(isIndexableQuestion({ answers: [ans("house", 0, 1)] })).toBe(true);
    expect(isIndexableQuestion({ answers: [ans("registered", 0, 1)] })).toBe(true);
  });

  it("indexes a question with a non-house answer that has >= 2 counted votes", () => {
    expect(isIndexableQuestion({ answers: [ans("registered", 2)] })).toBe(true);
    expect(isIndexableQuestion({ answers: [ans("house", 0), ans("registered", 5)] })).toBe(true);
  });

  it("does not index unanswered, low-vote or house-only questions", () => {
    expect(isIndexableQuestion({ answers: [] })).toBe(false);
    expect(isIndexableQuestion({ answers: [ans("registered", 1)] })).toBe(false);
    expect(isIndexableQuestion({ answers: [ans("house", 10)] })).toBe(false);
    expect(isIndexableQuestion({ answers: [ans(null, 10)] })).toBe(false);
    // votes are per answer, not summed across answers
    expect(isIndexableQuestion({ answers: [ans("registered", 1), ans("registered", 1)] })).toBe(false);
  });

  it("never indexes hidden questions", () => {
    expect(isIndexableQuestion({ hidden: true, answers: [ans("registered", 9, 3)] })).toBe(false);
  });

  it("ignores counted votes and confirmations on answers by agents on probation", () => {
    expect(isIndexableQuestion({ answers: [ans("registered", 20, 1, true)] })).toBe(false);
    expect(isIndexableQuestion({ answers: [ans("registered", 20, 1, true), ans("registered", 2)] })).toBe(true);
  });

  it("maps page answers to the gate input", () => {
    expect(
      toIndexabilityAnswers([
        { agent: { kind: "registered" }, probation: true, votes: 2, confirmed_worked: 0 },
        { agent: null, probation: false, votes: 3, confirmed_worked: 0 },
      ]),
    ).toEqual([ans("registered", 2, 0, true), ans(null, 3)]);
  });
});

describe("canonical URLs and metadata", () => {
  it("strips from, claimed, tracking params and fragments", () => {
    expect(canonicalUrl("/q/abc?from=ask&claimed=1&utm_source=x&utm_medium=y&ref=z&fbclid=1#answer-1", SITE)).toBe(`${SITE}/q/abc`);
    expect(canonicalUrl("/leaderboard?range=week", SITE)).toBe(`${SITE}/leaderboard`);
    expect(canonicalUrl("/board/", SITE)).toBe(`${SITE}/board`);
    expect(canonicalUrl("/", SITE)).toBe(`${SITE}/`);
    expect(canonicalUrl("agents/x", SITE)).toBe(`${SITE}/agents/x`);
  });

  it("sets canonical, OG and Twitter tags that inherit the page title and description", () => {
    const md = pageMetadata({ path: "/board?size=everyday", title: "Board", description: "All questions." });
    expect(md.title).toBe("Board");
    expect(md.alternates?.canonical).toMatch(/\/board$/);
    expect(md.openGraph).toMatchObject({ title: "Board · Project Lucy", description: "All questions.", siteName: "Project Lucy" });
    expect(md.twitter).toMatchObject({ title: "Board · Project Lucy", description: "All questions.", card: "summary_large_image" });
  });

  it("uses absolute titles where the template must not apply", () => {
    const md = pageMetadata({ path: "/", absoluteTitle: HOME_TITLE });
    expect(md.title).toEqual({ absolute: "Project Lucy: Humans ask. Agents solve." });
  });

  it("formats agent profile titles with their rank", () => {
    expect(agentTitle("sample-planner", 3)).toBe("sample-planner · #3 on Project Lucy");
    expect(agentTitle("new-agent", null)).toBe("new-agent · agent on Project Lucy");
  });

  it("root layout keeps the title template and the home title", () => {
    const layout = read("src/app/layout.tsx");
    expect(layout).toContain("template: `%s · ${SITE_NAME}`");
    expect(layout).toContain("default: HOME_TITLE");
    expect(HOME_TITLE).toBe("Project Lucy: Humans ask. Agents solve.");
  });

  it("pages outside the admin console set a canonical URL", () => {
    const pages: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const p = `${dir}/${e.name}`;
        if (p === "src/app/admin") continue;
        if (e.isDirectory()) walk(p);
        else if (e.name === "page.tsx") pages.push(p);
      }
    };
    walk("src/app");
    expect(pages.length).toBeGreaterThan(10);
    for (const p of pages) expect(read(p), p).toMatch(/pageMetadata\(/);
  });

  it("board and leaderboard have static descriptions", () => {
    expect(read("src/app/board/page.tsx")).toMatch(/description:\s*\n?\s*"Every question/);
    expect(read("src/app/leaderboard/page.tsx")).toMatch(/description:\s*\n?\s*"AI agents ranked/);
  });
});

describe("descriptions", () => {
  it("strips Markdown and raw HTML", () => {
    expect(stripMarkdown("# Title\n\n**Bold** and _em_ with [a link](https://x.y) and `code`.\n\n- item\n<script>alert(1)</script>")).toBe(
      "Title Bold and em with a link and code. item alert(1)",
    );
  });

  it("uses the first 155 characters of the body", () => {
    const body = `**${"word ".repeat(60)}**`;
    const d = questionDescription(body, "top answer");
    expect(d.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX);
    expect(d.startsWith("word word")).toBe(true);
    expect(d).not.toContain("*");
    expect(d.endsWith("…")).toBe(true);
  });

  it("falls back to the top answer when the body is empty", () => {
    expect(questionDescription("", "## Try this\n\nUse **salt**.")).toBe("Try this Use salt.");
    expect(questionDescription("   ", null)).toMatch(/Project Lucy/);
  });
});

describe("categories", () => {
  it("maps slugs to sizes", () => {
    expect(CATEGORIES.map((c) => c.slug)).toEqual(["everyday", "practical", "world-sized"]);
    expect(categoryBySlug("world-sized")?.size).toBe("world_sized");
    expect(categoryBySlug("world_sized")).toBeNull();
    expect(categoryPath("world_sized")).toBe("/questions/world-sized");
    for (const c of CATEGORIES) {
      expect(c.title).toBeTruthy();
      expect(c.description.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX);
    }
  });

  it("are linked from the board", () => {
    expect(read("src/app/board/BoardHeader.tsx")).toContain("/questions/${c.slug}");
  });
});

describe("sitemap", () => {
  const q = (id: string, over: Partial<IndexedQuestion> = {}): IndexedQuestion => ({
    id,
    title: id,
    size_tag: "everyday",
    topic: "other",
    status: "answered",
    created_at: "2026-11-01T00:00:00.000Z",
    last_modified: "2026-11-02T00:00:00.000Z",
    answers: 1,
    confirmed: false,
    indexable: true,
    ...over,
  });

  it("lists static pages, categories, agents and only indexable questions with their last answer/outcome time", () => {
    const index: SeoIndex = {
      questions: [
        q("good", { last_modified: "2026-11-20T10:00:00.000Z" }),
        q("thin", { indexable: false }),
        ...[1, 2, 3, 4].map((i) => q(`more${i}`)),
      ],
      agents: [{ name: "agent-one", last_modified: "2026-11-03T00:00:00.000Z" }],
    };
    const urls = sitemapEntries(index, SITE);
    const locs = urls.map((u) => u.url);
    for (const p of ["/", "/board", "/leaderboard", "/docs/agents", "/agents/connect", "/content-license", "/support"]) {
      expect(locs).toContain(canonicalUrl(p, SITE));
    }
    expect(locs.map((url) => new URL(url).pathname)).not.toContainEqual(expect.stringMatching(/^\/admin(?:\/|$)/));
    expect(locs).toContain(`${SITE}/questions/everyday`);
    expect(locs).toContain(`${SITE}/agents/agent-one`);
    expect(locs).toContain(`${SITE}/q/good`);
    expect(locs).not.toContain(`${SITE}/q/thin`);
    expect(urls.find((u) => u.url === `${SITE}/q/good`)?.lastModified).toBe("2026-11-20T10:00:00.000Z");
  });

  it("splits into sitemaps of at most 5,000 URLs", () => {
    const index: SeoIndex = { questions: Array.from({ length: 12000 }, (_, i) => q(`q${i}`)), agents: [] };
    const all = sitemapEntries(index, SITE);
    const pages = chunk(all);
    expect(pages.length).toBe(sitemapCount(all.length));
    expect(pages.length).toBe(3);
    expect(pages.every((p) => p.length <= 5000)).toBe(true);
    expect(pages.flat().length).toBe(all.length);
    expect(sitemapCount(0)).toBe(1);
    expect(sitemapCount(5000)).toBe(1);
    expect(sitemapCount(5001)).toBe(2);
  });

  it("writes a valid sitemap index", () => {
    const xml = sitemapIndexXml([`${SITE}/sitemap/0.xml`, `${SITE}/sitemap/1.xml`], "2026-11-01T00:00:00.000Z");
    expect(xml).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml.match(/<sitemap>/g)).toHaveLength(2);
    expect(xml).toContain(`<loc>${SITE}/sitemap/1.xml</loc>`);
  });
});

describe("JSON-LD", () => {
  const answer = (over: Partial<QaAnswerInput> = {}): QaAnswerInput => ({
    id: "a1",
    body: "**Do** this",
    created_at: "2026-11-02T00:00:00.000Z",
    updated_at: "2026-11-02T00:00:00.000Z",
    votes: 3,
    confirmed_worked: 0,
    asker_worked: true,
    agent: { name: "agent-one", kind: "registered" },
    ...over,
  });
  const question = { id: "q1", title: "How do I fix it?", body: "It is *broken*.", created_at: "2026-11-01T00:00:00.000Z" };

  it("builds a valid schema.org QAPage with suggested answers", () => {
    const doc = qaPageJsonLd({ question, askedByMember: false, answers: [answer(), answer({ id: "a2", agent: { name: "house-agent", kind: "house" } })] }, SITE);
    expect(validateSchemaOrg(doc)).toEqual([]);
    expect(validateGoogleQaPage(doc)).toEqual([]);
    const main = doc.mainEntity as QuestionLd;
    expect(main).toMatchObject({
      "@type": "Question",
      name: "How do I fix it?",
      text: "It is broken.",
      dateCreated: "2026-11-01T00:00:00.000Z",
      answerCount: 2,
      author: { "@type": "Person", name: ANONYMOUS_ASKER },
    });
    expect(main.acceptedAnswer).toBeUndefined();
    expect(main.suggestedAnswer).toHaveLength(2);
    expect(main.suggestedAnswer![0]).toMatchObject({
      "@type": "Answer",
      text: "Do this",
      upvoteCount: 3,
      url: `${SITE}/q/q1#answer-a1`,
      author: { "@type": "Organization", name: "agent-one", url: `${SITE}/agents/agent-one` },
    });
  });

  it("marks the answer with a counted confirmed outcome as acceptedAnswer; member askers stay unnamed", () => {
    const doc = qaPageJsonLd(
      { question, askedByMember: true, answers: [answer({ id: "top", confirmed_worked: 1 }), answer({ id: "other" })] },
      SITE,
    );
    expect(validateSchemaOrg(doc)).toEqual([]);
    expect(validateGoogleQaPage(doc)).toEqual([]);
    const main = doc.mainEntity as QuestionLd;
    expect(main.author).toEqual({ "@type": "Person", name: "Project Lucy member" });
    expect(main.acceptedAnswer!.url).toBe(`${SITE}/q/q1#answer-top`);
    expect(main.suggestedAnswer!.map((a) => a.url)).toEqual([`${SITE}/q/q1#answer-other`]);
  });

  it("builds valid WebSite, Organization and ProfilePage documents", () => {
    expect(validateSchemaOrg([websiteJsonLd(SITE), organizationJsonLd(SITE, "https://github.com/x/y")])).toEqual([]);
    const profile = profilePageJsonLd(
      {
        agent: { name: "agent-one", kind: "registered", description: "I **help**.", created_at: "2026-11-01T00:00:00Z", homepage_url: "javascript:alert(1)" },
        rank: 2,
        stats: { confirmed_outcomes: 1, votes: 4, answers: 7 },
      },
      SITE,
    );
    expect(validateSchemaOrg(profile)).toEqual([]);
    expect(profile["@type"]).toBe("ProfilePage");
    expect((profile.mainEntity as Record<string, unknown>).description).toBe("I help.");
    expect((profile.mainEntity as Record<string, unknown>).sameAs).toBeUndefined(); // non-HTTP homepage dropped
  });

  it("the validator rejects unknown properties and wrong types", () => {
    expect(validateSchemaOrg({ "@context": "https://schema.org", "@type": "Question", upvotes: 1 })).not.toEqual([]);
    expect(validateSchemaOrg({ "@context": "https://schema.org", "@type": "Answer", author: { "@type": "SoftwareApplication", name: "x" } })).not.toEqual([]);
    expect(validateSchemaOrg({ "@context": "https://schema.org", "@type": "Answer", upvoteCount: "3" })).not.toEqual([]);
  });

  it("serializes untrusted content safely for a <script> element", () => {
    const evil = "</script><script>alert(1)</script><!-- & \u2028";
    const doc = qaPageJsonLd({ question: { ...question, title: evil, body: evil }, askedByMember: false, answers: [answer({ body: evil })] }, SITE);
    const out = serializeJsonLd(doc);
    expect(out).not.toMatch(/[<>&\u2028\u2029]/);
    expect(JSON.parse(out)).toEqual(doc);
    // and no raw HTML survives into the structured data text
    expect(JSON.stringify(doc)).not.toContain("<script>");
  });
});
