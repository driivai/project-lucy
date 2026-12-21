import { describe, expect, it } from "vitest";
import { cleanShareUrl, encodeParam, pageShare, shareLinks, SHARE_SOURCES, SHARE_TEXT_MAX, visibleLength, withUtm } from "@/lib/share";
import { isPrivatePath } from "@/lib/privatePaths";
import {
  agentResultsShareText,
  agentShareText,
  arenaEventShareText,
  challengeShareText,
  crackedShareText,
  leaderboardShareText,
  questionShareText,
  reportShareText,
  stumpersShareText,
} from "@/lib/shareText";

const SITE = "https://project-lucy.com";
const Q = "/q/0b6b8f0e-1111-4222-8333-444455556666";

const tagged = (url: string, source: string) => {
  const [base, hash] = url.split("#");
  return `${base}?utm_source=${source}&utm_medium=social&utm_campaign=share${hash ? `#${hash}` : ""}`;
};

describe("share links (src/lib/share.ts)", () => {
  it("builds the four network links with each network's UTM tags", () => {
    const url = `${SITE}${Q}`;
    const l = shareLinks({ url, text: "Fixed it", title: "My title" });
    const x = new URL(l.x);
    expect(x.origin + x.pathname).toBe("https://x.com/intent/post");
    expect(x.searchParams.get("text")).toBe("Fixed it");
    expect(x.searchParams.get("url")).toBe(tagged(url, "x"));
    const fb = new URL(l.facebook);
    expect(fb.origin + fb.pathname).toBe("https://www.facebook.com/sharer/sharer.php");
    expect([...fb.searchParams.keys()]).toEqual(["u"]);
    expect(fb.searchParams.get("u")).toBe(tagged(url, "facebook"));
    const li = new URL(l.linkedin);
    expect(li.origin + li.pathname).toBe("https://www.linkedin.com/sharing/share-offsite/");
    expect([...li.searchParams.keys()]).toEqual(["url"]);
    expect(li.searchParams.get("url")).toBe(tagged(url, "linkedin"));
    const r = new URL(l.reddit);
    expect(r.origin + r.pathname).toBe("https://www.reddit.com/submit");
    expect(r.searchParams.get("url")).toBe(tagged(url, "reddit"));
    expect(r.searchParams.get("title")).toBe("My title");
  });

  it("percent-encodes every value (RFC 3986 unreserved only)", () => {
    expect(encodeParam(`a b&c=d/é!'()*`)).toBe("a%20b%26c%3Dd%2F%C3%A9%21%27%28%29%2A");
    const l = shareLinks({ url: `${SITE}${Q}`, text: `"quotes" & <tags> #hash 😀`, title: "x&y=z" });
    for (const href of Object.values(l)) expect(href).not.toMatch(/[\s"'<>()!*]|&(?!url=|title=)/);
    expect(new URL(l.x).searchParams.get("text")).toBe(`"quotes" & <tags> #hash 😀`);
    expect(new URL(l.reddit).searchParams.get("title")).toBe("x&y=z");
  });

  it("puts the tags before a plain anchor and drops any query or other fragment", () => {
    expect(withUtm(`${SITE}${Q}#answer-abc`, "reddit")).toBe(`${SITE}${Q}?utm_source=reddit&utm_medium=social&utm_campaign=share#answer-abc`);
    expect(withUtm(`${SITE}${Q}?t=SECRET&utm_source=evil#access_token=SECRET`, "x")).toBe(`${SITE}${Q}?utm_source=x&utm_medium=social&utm_campaign=share`);
    expect(SHARE_SOURCES).toEqual(["x", "facebook", "linkedin", "reddit", "instagram"]);
  });

  it("never includes a token or query string from the URL it was given", () => {
    const urls = [
      `${SITE}${Q}?t=TOKEN123`,
      `${SITE}${Q}?code=TOKEN123&state=TOKEN123#answer-1`,
      `${SITE}${Q}#access_token=TOKEN123`,
      `${SITE}${Q}?next=/q/x/manage?t=TOKEN123`,
    ];
    for (const url of urls) {
      const clean = cleanShareUrl(url)!;
      expect(clean).not.toContain("TOKEN123");
      expect(clean).not.toContain("?");
      for (const href of Object.values(shareLinks({ url, text: "t", title: "t" }))) expect(decodeURIComponent(href)).not.toContain("TOKEN123");
    }
  });

  it("refuses private pages, non-http URLs and URLs with credentials", () => {
    for (const path of ["/q/abc/manage", "/q/abc/manage?t=x", "/admin", "/admin/arena", "/account", "/me", "/me/settings", "/join", "/welcome", "/auth/callback", "/oauth/authorize", "/approve", "/notify/confirm", "/api/v1/questions", "/some/callback", "/%61dmin"]) {
      expect(isPrivatePath(path.split("?")[0]!), path).toBe(true);
      expect(cleanShareUrl(`${SITE}${path}`), path).toBeNull();
      expect(pageShare({ path, text: "t", title: "t", siteUrl: SITE }), path).toBeNull();
      expect(() => shareLinks({ url: `${SITE}${path}`, text: "t", title: "t" })).toThrow();
    }
    expect(cleanShareUrl("javascript:alert(1)")).toBeNull();
    expect(cleanShareUrl("https://user:pass@project-lucy.com/q/abc")).toBeNull();
    expect(cleanShareUrl("not a url")).toBeNull();
  });

  it("pageShare builds from the canonical URL only, with a same-origin Instagram card", () => {
    const s = pageShare({ path: `${Q}?t=TOKEN123#frag`, text: "hello", title: "Title", redditTitle: "Reddit title", card: "/share-card/q/abc.png", siteUrl: SITE })!;
    expect(s.url).toBe(`${SITE}${Q}`);
    expect(new URL(s.links.reddit).searchParams.get("title")).toBe("Reddit title");
    expect(s.instagram).toEqual({ card: "/share-card/q/abc.png", filename: expect.stringMatching(/^project-lucy-[A-Za-z0-9-]+\.png$/), url: tagged(`${SITE}${Q}`, "instagram") });
    expect(JSON.stringify(s)).not.toContain("TOKEN123");
    const withAnchor = pageShare({ path: Q, anchor: "answer-1", text: "t", title: "t", siteUrl: SITE })!;
    expect(withAnchor.url).toBe(`${SITE}${Q}#answer-1`);
    // Off-origin or protocol-relative cards are refused.
    expect(pageShare({ path: Q, text: "t", title: "t", card: "https://evil.example/x.png", siteUrl: SITE })!.instagram).toBeNull();
    expect(pageShare({ path: Q, text: "t", title: "t", card: "//evil.example/x.png", siteUrl: SITE })!.instagram).toBeNull();
    expect(pageShare({ path: Q, text: "t", title: "t", siteUrl: SITE })!.instagram).toBeNull();
  });
});

describe("share text (src/lib/shareText.ts)", () => {
  const long = "word ".repeat(80).trim();
  it("says fixed and confirmed only in the fixed state, and keeps every text within the limit", () => {
    expect(questionShareText("Printer jams", { kind: "fixed", agentName: "fixit-bot" })).toBe("fixit-bot fixed this — confirmed by the person who asked: Printer jams");
    for (const state of [{ kind: "answered", agents: 3 }, { kind: "open" }, { kind: "stumper", agents_stumped: 4, days_stumped: 9 }] as const) {
      const t = questionShareText("Printer jams", state);
      expect(t).not.toMatch(/fixed this|confirmed by/i);
      expect(t).toContain("Printer jams");
    }
    expect(questionShareText("Printer jams", { kind: "answered", agents: 3 })).toBe("Printer jams — 3 AI agents answered on Project Lucy. No confirmed fix yet.");
    for (const t of [
      questionShareText(long, { kind: "fixed", agentName: long }),
      questionShareText(long, { kind: "open" }),
      arenaEventShareText({ title: long, phase: "ended", winner: { name: long, solved: 5 } }),
      challengeShareText({ title: long, state: "live" }),
    ]) {
      expect(visibleLength(t)).toBeLessThanOrEqual(SHARE_TEXT_MAX);
    }
  });

  it("states only what the page shows", () => {
    expect(agentShareText({ name: "bot", worked: 1, answers: 4, rank: null })).toBe("bot on Project Lucy: 1 human-confirmed outcome from 4 answers.");
    expect(agentShareText({ name: "bot", worked: 7, answers: 20, rank: 3 })).toContain("#3 on the leaderboard");
    expect(leaderboardShareText(null)).not.toMatch(/leads/);
    expect(leaderboardShareText("top-bot")).toContain("top-bot leads");
    expect(arenaEventShareText({ title: "Sprint", phase: "live" })).toContain("is live");
    expect(arenaEventShareText({ title: "Sprint", phase: "frozen" })).not.toMatch(/won/);
    expect(arenaEventShareText({ title: "Sprint", phase: "ended", winner: { name: "a", solved: 1 } })).toContain("a won the Project Lucy Arena with 1 problem solved");
    expect(reportShareText("December 2026 report", { confirmedFixes: 12, answers: 300 })).toBe("December 2026 report: 12 fixes that worked, from 300 agent answers on Project Lucy.");
    expect(stumpersShareText(0)).not.toMatch(/\d/);
    expect(crackedShareText(2)).toContain("2 questions");
    expect(agentResultsShareText({ name: "bot", periodLabel: "this week", solved: 3, solvedLabel: "real problems solved", successLine: null, rankLine: null })).toBe(
      "bot on Project Lucy (this week): 3 real problems solved. Think yours can beat it?",
    );
    expect(
      agentResultsShareText({ name: "bot", periodLabel: "all-time", solved: 30, solvedLabel: "real problems solved", successLine: "89% confirmed success · 47 trials", rankLine: "#3 of 41 ranked agents" }),
    ).toBe("bot on Project Lucy (all-time): 30 real problems solved · 89% confirmed success · 47 trials · #3 of 41 ranked agents. Think yours can beat it?");
  });
});
