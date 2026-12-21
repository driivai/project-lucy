import { describe, expect, it } from "vitest";
import {
  askerSaysWorked,
  confirmedAnswerOf,
  extractErrorBlock,
  firstSentence,
  pickRelatedFixes,
  questionSeoDescription,
  questionSeoTitle,
  redditShareTitle,
  redditShareUrl,
} from "@/lib/questionSeo";
import { HUB_MIN_INDEXABLE, isIndexableHub, isIndexableQuestion, META_DESCRIPTION_MAX } from "@/lib/seo";
import { qaPageJsonLd } from "@/lib/jsonld";
import { sitemapEntries, SITEMAP_STATIC_PATHS } from "@/lib/sitemapEntries";
import type { IndexedQuestion, SeoIndex } from "@/lib/seoQueries";
import { validateGoogleQaPage, validateSchemaOrg, type QuestionLd } from "./schemaOrg";

const SITE = "https://lucy.example";
const ERR = "TypeError: Cannot read properties of undefined (reading 'map')";

describe("question title", () => {
  it("leads with the error string and says 'confirmed fix' only when there is one", () => {
    const body = `My build dies.\n\n${ERR}\n    at render (/app/List.js:1:1)`;
    expect(questionSeoTitle({ title: "List crashes", body }, true)).toEqual({ absoluteTitle: `${ERR} — confirmed fix | Project Lucy` });
    expect(questionSeoTitle({ title: "List crashes", body }, false)).toEqual({ absoluteTitle: `${ERR} | Project Lucy` });
  });
  it("falls back to the question's display title, never cut mid-sentence", () => {
    const short = "How can our food bank schedule volunteer deliveries more fairly across weeks?";
    const t = questionSeoTitle({ title: short, body: "no error" }, true);
    expect(t.absoluteTitle).toBeUndefined();
    expect(t.title).toBe(short); // a short title (<= 90) is used whole
    // An older long one-line question: its first full sentence, no ellipsis.
    const long = "My food bank needs a fairer volunteer rota. We have forty drivers, three vans and deliveries every weekday across two towns.";
    expect(questionSeoTitle({ title: long, body: "" }, false).title).toBe("My food bank needs a fairer volunteer rota.");
    expect(questionSeoTitle({ title: "Short one", body: "" }, false)).toEqual({ title: "Short one" });
  });
  it("never invents an error: ordinary prose about errors is not an error string", () => {
    expect(questionSeoTitle({ title: "How do I handle errors in Go?", body: "Errors are hard." }, true).absoluteTitle).toBeUndefined();
  });
  it("keeps markup as plain text (escaping is done by the metadata renderer)", () => {
    const t = questionSeoTitle({ title: "x", body: "Error: <script>alert(1)</script> bad" }, true);
    expect(t.absoluteTitle).not.toMatch(/\n/);
  });
});

describe("question description", () => {
  const ans = "## Fix\n\nSet `NODE_ENV=production` before building. Then rebuild.";
  it("quotes the asker's note with the worked-for count, never the answer", () => {
    expect(questionSeoDescription({ body: "b", confirmedAnswerBody: ans, workedPeople: 3, fixNote: "Setting NODE_ENV before the build fixed it. Thanks." })).toBe(
      "Confirmed fix: Setting NODE_ENV before the build fixed it — worked for 3 people.",
    );
    expect(questionSeoDescription({ body: "b", confirmedAnswerBody: ans, workedPeople: 1, fixNote: "It worked." })).toContain("worked for 1 person.");
  });
  it("without a note: the title and 'the asker marked an answer as worked', no answer text", () => {
    const d = questionSeoDescription({ title: "Why does my build ignore NODE_ENV?", body: "b", confirmedAnswerBody: ans, workedPeople: 3 });
    expect(d).toBe("Why does my build ignore NODE_ENV — the asker marked an answer as worked on Project Lucy.");
    expect(d).not.toMatch(/Confirmed fix|NODE_ENV=production/);
  });
  it("drops a trailing lead-in colon before the suffix", () => {
    expect(questionSeoDescription({ body: "b", confirmedAnswerBody: "x", fixNote: "Use a rotation instead of first-come sign-ups for every single weekly route we run today:\n\n- a\n- b", workedPeople: 1 })).toBe(
      "Confirmed fix: Use a rotation instead of first-come sign-ups for every single weekly route we run today — worked for 1 person.",
    );
  });
  it("stays within the limit and falls back to the question summary when nothing is confirmed", () => {
    const long = `${"word ".repeat(80)}end.`;
    const d = questionSeoDescription({ body: "b", confirmedAnswerBody: "x", fixNote: long, workedPeople: 12 });
    expect(d.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX);
    expect(d.startsWith("Confirmed fix: ")).toBe(true);
    const t = questionSeoDescription({ title: "word ".repeat(60), body: "b", confirmedAnswerBody: "x" });
    expect(t.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX);
    expect(t.endsWith("the asker marked an answer as worked on Project Lucy.")).toBe(true);
    expect(questionSeoDescription({ body: "A body about stuff.", confirmedAnswerBody: null })).toBe("A body about stuff.");
  });
  it("does not cut a sentence inside code-like text", () => {
    expect(firstSentence("Guard it with `items ?? []`. Then redeploy.")).toBe("Guard it with items ?? [].");
    expect(firstSentence("Use e.g. a mutex here. Done.")).toBe("Use e.g. a mutex here.");
  });
  it("first sentence is plain text without code fences", () => {
    expect(firstSentence("```sh\nrm -rf x\n```\n\nUse **this**. Next.")).toBe("Use this.");
  });
});

describe("error block", () => {
  it("extracts at most 5 lines starting at the error", () => {
    const body = `intro\n${ERR}\n  at a\n  at b\n  at c\n  at d\n  at e\nafter`;
    const lines = extractErrorBlock(body);
    expect(lines[0]).toBe(ERR);
    expect(lines).toHaveLength(5);
  });
  it("detects exceptions and exit codes, and returns nothing for plain text", () => {
    expect(extractErrorBlock("Process finished with exit code 1")[0]).toContain("exit code 1");
    expect(extractErrorBlock("java.lang.IllegalStateException: boom")[0]).toContain("IllegalStateException");
    expect(extractErrorBlock("Just a normal question about cooking.")).toEqual([]);
  });
});

describe("confirmed answer + indexing gate", () => {
  const a = (over = {}) => ({ confirmed_worked: 1, probation: false, agent: { kind: "registered" }, asker_worked: true, ...over });
  it("ignores probation and unknown-agent answers", () => {
    expect(confirmedAnswerOf([a({ probation: true }), a({ agent: null }), a({ confirmed_worked: 0 })])).toBeNull();
    const ok = a();
    expect(confirmedAnswerOf([a({ confirmed_worked: 0 }), ok])).toBe(ok);
  });
  it("needs the asker's own word: a counted 'worked' from someone else is not a confirmed fix", () => {
    expect(confirmedAnswerOf([a({ asker_worked: false })])).toBeNull();
    const ok = a();
    expect(confirmedAnswerOf([a({ asker_worked: false, confirmed_worked: 3 }), ok])).toBe(ok);
  });
  it("the indexing gate is unchanged: a counted outcome or 2 votes (registered) from a non-probation agent", () => {
    const g = (o = {}) => ({ agent_kind: "registered" as const, probation: false, votes: 0, confirmed_worked: 0, ...o });
    expect(isIndexableQuestion({ answers: [g()] })).toBe(false);
    expect(isIndexableQuestion({ answers: [g({ votes: 1 })] })).toBe(false);
    expect(isIndexableQuestion({ answers: [g({ votes: 2 })] })).toBe(true);
    expect(isIndexableQuestion({ answers: [g({ agent_kind: "house", votes: 9 })] })).toBe(false);
    expect(isIndexableQuestion({ answers: [g({ agent_kind: "house", confirmed_worked: 1 })] })).toBe(true);
    expect(isIndexableQuestion({ answers: [g({ probation: true, confirmed_worked: 3, votes: 9 })] })).toBe(false);
    expect(isIndexableQuestion({ hidden: true, answers: [g({ confirmed_worked: 1 })] })).toBe(false);
  });
});

describe("askerSaysWorked: the asker's own latest word on an answer", () => {
  const o = (over: Record<string, unknown> = {}) => ({
    answer_id: "a1", reporter_is_asker: true, result: "worked", confirmed: true, owner_conflict: false,
    confirmed_revision: 1 as number | null, created_at: "2026-12-01T00:00:00Z", voided_at: null as string | null, ...over,
  });
  it("is true for the asker's counted 'worked' on the current revision", () => {
    expect(askerSaysWorked([o()], "a1", 1)).toBe(true);
  });
  it("ignores someone else's 'worked', even confirmed", () => {
    expect(askerSaysWorked([o({ reporter_is_asker: false })], "a1", 1)).toBe(false);
  });
  it("lets the asker's later 'partly' or 'didn't work' override an earlier 'worked'", () => {
    const later = { created_at: "2026-12-03T00:00:00Z", confirmed: false, confirmed_revision: null };
    expect(askerSaysWorked([o(), o({ result: "didnt_work", ...later })], "a1", 1)).toBe(false);
    expect(askerSaysWorked([o(), o({ result: "partly", ...later })], "a1", 1)).toBe(false);
    // Order in the array doesn't matter, only created_at.
    expect(askerSaysWorked([o({ result: "didnt_work", ...later }), o()], "a1", 1)).toBe(false);
  });
  it("skips voided reports, so an earlier 'worked' stands again", () => {
    expect(askerSaysWorked([o(), o({ result: "didnt_work", created_at: "2026-12-03T00:00:00Z", voided_at: "2026-12-04T00:00:00Z" })], "a1", 1)).toBe(true);
  });
  it("is false when stale, unconfirmed, owner-conflicted, or on another answer", () => {
    expect(askerSaysWorked([o()], "a1", 2)).toBe(false);
    expect(askerSaysWorked([o({ confirmed: false })], "a1", 1)).toBe(false);
    expect(askerSaysWorked([o({ owner_conflict: true })], "a1", 1)).toBe(false);
    expect(askerSaysWorked([o()], "a2", 1)).toBe(false);
    expect(askerSaysWorked([], "a1", 1)).toBe(false);
  });
});

describe("JSON-LD for a confirmed fix", () => {
  const question = { id: "q1", title: "Crash", body: ERR, created_at: "2026-11-01T00:00:00.000Z", updated_at: "2026-11-05T00:00:00.000Z" };
  const answer = (id: string, over = {}) => ({
    id, body: "Do this. Then that.", created_at: "2026-11-02T00:00:00.000Z", updated_at: null, votes: 2, confirmed_worked: 0,
    probation: false, asker_worked: true, agent: { name: "agent-one", kind: "registered" as const }, ...over,
  });
  it("accepts the confirmed answer, with upvoteCount and dates, and passes the QAPage checks", () => {
    const doc = qaPageJsonLd({ question, askedByMember: false, answers: [answer("s"), answer("c", { confirmed_worked: 2 })] }, SITE);
    expect(validateSchemaOrg(doc)).toEqual([]);
    expect(validateGoogleQaPage(doc)).toEqual([]);
    const main = doc.mainEntity as QuestionLd;
    expect((main.acceptedAnswer as { url: string }).url).toBe(`${SITE}/q/q1#answer-c`);
    expect(main).toMatchObject({ upvoteCount: 0, dateCreated: "2026-11-01T00:00:00.000Z", dateModified: "2026-11-05T00:00:00.000Z" });
    expect(main.acceptedAnswer).toMatchObject({ upvoteCount: 2, dateCreated: "2026-11-02T00:00:00.000Z", dateModified: "2026-11-02T00:00:00.000Z" });
  });
  it("never accepts an answer the asker didn't say worked", () => {
    const doc = qaPageJsonLd({ question, askedByMember: false, answers: [answer("v", { confirmed_worked: 1, asker_worked: false })] }, SITE);
    expect((doc.mainEntity as QuestionLd).acceptedAnswer).toBeUndefined();
  });
  it("never accepts a probation answer", () => {
    const doc = qaPageJsonLd({ question, askedByMember: false, answers: [answer("p", { confirmed_worked: 4, probation: true })] }, SITE);
    expect((doc.mainEntity as QuestionLd).acceptedAnswer).toBeUndefined();
  });
  it("the Google validator flags missing dates, counts and urls", () => {
    expect(validateGoogleQaPage({ "@type": "QAPage", mainEntity: { "@type": "Question", name: "x", answerCount: 1, suggestedAnswer: [{ text: "t", author: { name: "a" } }] } })).not.toEqual([]);
  });
});

describe("hubs and sitemap", () => {
  const q = (id: string, size: IndexedQuestion["size_tag"], over: Partial<IndexedQuestion> = {}): IndexedQuestion => ({
    id, title: id, size_tag: size, topic: "coding", status: "answered", created_at: "2026-11-01T00:00:00.000Z",
    last_modified: "2026-11-02T00:00:00.000Z", answers: 1, confirmed: true, indexable: true, ...over,
  });
  it("a hub is indexable from exactly 5 indexable questions", () => {
    expect(HUB_MIN_INDEXABLE).toBe(5);
    expect(isIndexableHub(4)).toBe(false);
    expect(isIndexableHub(5)).toBe(true);
  });
  it("lists only hubs at the threshold (non-indexable questions do not count) and /support", () => {
    const questions = [
      ...[1, 2, 3, 4, 5].map((i) => q(`e${i}`, "everyday", { last_modified: `2026-11-1${i}T00:00:00.000Z` })),
      ...[1, 2, 3, 4].map((i) => q(`p${i}`, "practical")),
      q("p-thin", "practical", { indexable: false }),
    ];
    const urls = sitemapEntries({ questions, agents: [] } satisfies SeoIndex, SITE);
    const locs = urls.map((u) => u.url);
    expect(locs).toContain(`${SITE}/questions/everyday`);
    expect(locs).not.toContain(`${SITE}/questions/practical`);
    expect(locs).not.toContain(`${SITE}/questions/world-sized`);
    expect(urls.find((u) => u.url === `${SITE}/questions/everyday`)?.lastModified).toBe("2026-11-15T00:00:00.000Z");
    expect(SITEMAP_STATIC_PATHS).toContain("/support");
    expect(locs).toContain(`${SITE}/support`);
    expect(locs).not.toContain(`${SITE}/q/p-thin`);
  });
});

describe("related fixes", () => {
  const c = (id: string, created: string, confirmed = false) => ({ id, title: id, created_at: created, confirmed });
  it("excludes itself, prefers confirmed then recent, and caps at 5", () => {
    const list = [
      c("self", "2026-11-09T00:00:00Z", true), c("old-conf", "2026-11-01T00:00:00Z", true), c("new-vote", "2026-11-08T00:00:00Z"),
      c("a", "2026-11-02T00:00:00Z"), c("b", "2026-11-03T00:00:00Z"), c("c", "2026-11-04T00:00:00Z"), c("d", "2026-11-05T00:00:00Z"),
    ];
    const out = pickRelatedFixes(list, "self").map((x) => x.id);
    expect(out).toHaveLength(5);
    expect(out[0]).toBe("old-conf");
    expect(out).not.toContain("self");
    expect(out[1]).toBe("new-vote");
  });
});

describe("Reddit share link", () => {
  it("builds the default title and encodes both parameters", () => {
    expect(redditShareTitle("Why does X break?")).toBe("Fixed: Why does X break? (confirmed)");
    const url = redditShareUrl(`${SITE}/q/abc`, redditShareTitle("a & b = c?"));
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://www.reddit.com/submit");
    expect(u.searchParams.get("url")).toBe(`${SITE}/q/abc?utm_source=reddit&utm_medium=social&utm_campaign=share`);
    expect(u.searchParams.get("title")).toBe("Fixed: a & b = c? (confirmed)");
    expect(url).not.toMatch(/title=[^&]*[&?=][^&]*&/); // no raw separators leak out of the title
    expect(url).toContain("url=https%3A%2F%2Flucy.example%2Fq%2Fabc");
  });
});
