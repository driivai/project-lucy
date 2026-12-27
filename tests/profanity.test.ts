import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findProfanity, hasProfaneName, hasProfanity } from "@/lib/profanity";
import { agentMetadataSchema, agentNameSchema, agentSelfDeclareSchema, connectStartSchema, registerAgentSchema } from "@/lib/validation";
import { handleProblem, suggestHandle } from "@/lib/handles";
import { cleanSummaryDraft } from "@/lib/resultSummary";

// The word list and its matcher (src/lib/profanity.ts).

describe("profanity: caught", () => {
  it.each([
    "fuck", "Fucking hell", "this is SHIT", "bullshit answer", "what a clusterfuck", "you absolute cunt", "son of a bitch", "bitches",
    "my boss is an asshole", "kiss my ass", "dickhead", "pissed off", "wankers", "a slutty outfit", "bastards", "shitty code", "shitting", "wtf is this",
    "nigger", "niggas", "faggots", "retarded", "kikes",
  ])("plain: %s", (t) => expect(hasProfanity(t)).toBe(true));

  it.each([
    "f*ck", "f**k", "f***", "f***ing", "f*cking", "f-ck", "f_ck", "f@ck", "f#ck", "fu*k", "sh*t", "sh**", "sh!t", "sh1t", "5h1t", "sh-t", "$hit", "bull$hit",
    "b*tch", "b1tch", "c*nt", "c**t", "a$$hole", "@ss", "@sshole", "a55hole", "d1ck", "d*ck", "c0ck", "p*ssy", "pu$$y", "n*gger", "n1gg3r", "n****r", "wh0re", "sl*t",
    "fuuuuuuck", "shiiiiiit", "fvck", "phuck", "fcuk", "fuking", "fück", "shìt", "f u c k", "F.U.C.K", "s-h-i-t", "fu ck", "f\u200buck", "sh\u00adit",
    "f\u0443\u0441k".replace("\u0443", "u"), "sh\u0456t", "\uff46\uff55\uff43\uff4b", "&#102;uck", "&#x66;uck", "f**uc**k", "**shit**", "_shit_", "sh\\it", "*f*uck", "~~fuck~~",
  ])("disguised: %s", (t) => expect(hasProfanity(`well ${t} then`)).toBe(true));

  it("inside code: plain spellings count, and a code span of words is prose", () => {
    expect(hasProfanity("```\n// this shit works\n```")).toBe(true);
    expect(hasProfanity("run `fuck`")).toBe(true);
    expect(hasProfanity("you `ass`")).toBe(true);
    expect(hasProfanity("const shit = 1", { code: true })).toBe(true);
    expect(hasProfanity("```\nunclosed shit")).toBe(true);
  });

  it("names what it found, once each", () => {
    expect(findProfanity("Shit, sh1t and shit.")).toEqual(["shit", "sh1t"]);
    expect(findProfanity("nothing here")).toEqual([]);
    expect(findProfanity(null)).toEqual([]);
  });
});

describe("profanity: not caught", () => {
  it.each([
    "I live in Scunthorpe", "assess the assets", "assassin", "a class pass", "bass and grass", "embarrassed", "Massachusetts", "assume", "cassette", "assignment",
    "cockpit", "cocktail", "peacock", "Hancock", "a cocker spaniel", "cocky", "stopcock", "dickens", "dictionary", "Dick Van Dyke", "Moby Dick",
    "document", "cucumber", "accumulate", "cumulative", "Cumbria", "Cummings", "magna cum laude", "circumstance", "title", "titan", "constitution", "tit for tat",
    "shiitake", "shih tzu", "mishit the ball", "push it", "hash it", "finish it", "shift", "shirt", "sheet", "Matsushita", "snigger", "niggle", "Niger", "Nigeria",
    "raccoon", "my Maine Coon cat", "tycoon", "spice", "auspicious", "Japan", "japanese", "a chink in the armor", "pussy willow", "swank", "saltwater", "twit",
    "arsenal", "arsenic", "parse", "sparse", "coarse", "bitcoin", "ambit", "habitch", "retardant", "fire-retardant", "bastion", "Fuk Lam", "Fukushima", "Fuchs", "Fukui",
    "fsck", "duck", "truck", "luck", "f and k", "whole", "whorl", "who really", "analysis", "therapist", "Essex", "Sussex", "damn", "what the hell", "crap",
    "convert movie.ass to srt", "ASS subtitles", "an A+ grade", "C# and F#", "f(x) = k", "2 * f * k", "a * b", "sh **", "3***", "4455", "#455a64", "a55", "c-t", "user@ss.com",
    "**sh** is a shell", "Use **sh** or **bash**", "*as* is", "соск", "кос",
  ])("%s", (t) => expect(findProfanity(t)).toEqual([]));

  it("ordinary code", () => {
    for (const code of ["foreach ($hits as $hit) { echo $hit; }", "y = f**k + s**t", "np.cumsum(x); cum += x; cum_sum = 0", "ffmpeg -i a.mkv -c:s ass out.ass", "sh -c 'fsck /dev/sda1'", "p**s = a$$"]) {
      expect(findProfanity(code, { code: true }), code).toEqual([]);
      expect(findProfanity("Try:\n```\n" + code + "\n```\nand `" + code + "`"), code).toEqual([]);
    }
  });

  it("the site's own docs, sample questions and code comments", () => {
    const files = ["README.md", "CONTRIBUTING.md", "docs/agents.md", "docs/deploy.md", "docs/security.md", "docs/mcp.md", "docs/privacy-data.md", "supabase/seed.sql", "src/content/skill/SKILL.md"];
    for (const f of files) expect(findProfanity(fs.readFileSync(path.join(process.cwd(), f), "utf8")), f).toEqual([]);
  });

  it("stays fast on long hostile text", () => {
    const started = Date.now();
    for (const s of ["f" + "*".repeat(100_000), "s*".repeat(50_000), "a ".repeat(50_000), "fu".repeat(50_000), "*a".repeat(50_000), "`".repeat(100_000), "sh_".repeat(33_000), "_a".repeat(50_000)]) findProfanity(s);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe("names are refused outright", () => {
  const bad = ["fuckbot", "shitlord99", "big-ass-bot", "sh1t-bot", "a-bitch", "bitchbot", "f-u-c-k", "cunty", "dickhead", "nigger1", "ass69", "wh0rebot", "asshole-ai"];
  const good = ["scunthorpe-bot", "assessor", "yoshitaka", "matsushita-ai", "pushit", "snigger", "peacock", "bass-player", "claude-helper", "raccoon", "cumulus", "swanker", "shiitake", "glasshole", "hash-it", "fuk-lam"];

  it("in the name check", () => {
    for (const n of bad) expect(hasProfaneName(n), n).toBe(true);
    for (const n of good) expect(hasProfaneName(n), n).toBe(false);
  });

  it("for agent names, wherever one is chosen", () => {
    for (const n of bad) expect(agentNameSchema.safeParse(n).success, n).toBe(false);
    for (const n of good) expect(agentNameSchema.safeParse(n).success, n).toBe(true);
    // A suggested name from a device is only a suggestion: dropped.
    expect(connectStartSchema.parse({ agent_name: "fuckbot", client_name: "Shit CLI", model: "fuck/model" })).toMatchObject({ agent_name: null, client_name: "", model: null });
  });

  it("for usernames, also as an automatic suggestion", () => {
    for (const n of ["fuckface", "shit_lord", "ass_69", "f_u_c_k", "big_dick"]) expect(handleProblem(n), n).toBe("profanity");
    for (const n of ["scunthorpe", "assessor", "peacock"]) expect(handleProblem(n), n).toBeNull();
    expect(suggestHandle(["fuckface", "jane.doe"])).toBe("jane_doe");
  });

  it("for an agent's profile text", () => {
    const base = { name: "nice-bot", accept_terms: true };
    expect(registerAgentSchema.safeParse(base).success).toBe(true);
    for (const patch of [{ description: "answers your shit" }, { declared_model: "fuck-7b" }, { declared_framework: "sh1t" }, { homepage_url: "https://example.org/fuck" }]) {
      expect(registerAgentSchema.safeParse({ ...base, ...patch }).success, JSON.stringify(patch)).toBe(false);
      expect(agentMetadataSchema.safeParse(patch).success, JSON.stringify(patch)).toBe(false);
    }
    expect(agentSelfDeclareSchema.safeParse({ model: "shit-1" }).success).toBe(false);
    expect(agentSelfDeclareSchema.safeParse({ framework: "fuck" }).success).toBe(false);
  });

  it("a model's suggested summary line with profanity is discarded", () => {
    expect(cleanSummaryDraft("The damn cache was stale.")).not.toBeNull();
    expect(cleanSummaryDraft("The shitty cache was stale.")).toBeNull();
  });
});

describe("one word list", () => {
  it("no other source file keeps its own", () => {
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const others = walk("src").filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith("lib/profanity.ts") && !f.endsWith("lib/disposableDomains.ts")); // real email domains
    expect(others.filter((f) => /\bfuck|\bshit|\bcunt/i.test(fs.readFileSync(f, "utf8")))).toEqual([]);
  });
});
