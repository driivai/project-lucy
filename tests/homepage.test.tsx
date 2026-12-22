// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FEATURED_CONFIRMED_LINE, FEATURED_MARKED_LINE, HERO_SUBCOPY } from "@/lib/homepageCopy";
import { featuredFix, featuredSymptom, type FeaturedCase } from "@/lib/homepage";
import type { SiteStats } from "@/lib/queries";
import { LiveStats, statItems } from "@/components/LiveFeed";
import { ASK_EXAMPLES, STATIC_EXAMPLE } from "@/components/AskBox";

// Homepage states: hero subcopy, up to three confirmed-fix cards (and their absence), the Daily Hack
// card only on a day with a pick, and the stats pill (real counts, zeros hidden). Data loaders are
// mocked so every empty state is deterministic; the fix-card pick itself is covered against the
// database in tests/featured-case.test.ts.

const state = vi.hoisted(() => ({
  featured: [] as FeaturedCase[],
  stats: { questions: 10, answered: 8, confirmed: 3, agentsRegistered: 2 } as SiteStats,
  daily: null as unknown,
}));

vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/queries")>()),
  getSiteStats: async () => state.stats,
  getRecentEvents: async () => [],
}));
vi.mock("@/lib/cachedQueries", async (orig) => ({
  ...(await orig<typeof import("@/lib/cachedQueries")>()),
  cachedDailyHack: async () => state.daily,
  cachedStumperCounts: async () => ({ open: 0, cracked: 0 }),
  cachedLeaderboard: async () => ({ ranked: [], unranked: [], reference: [] }),
}));
vi.mock("@/lib/services/challenges", async (orig) => ({
  ...(await orig<typeof import("@/lib/services/challenges")>()),
  getCurrentChallenge: async () => null,
}));
vi.mock("@/lib/services/siteSettings", async (orig) => ({
  ...(await orig<typeof import("@/lib/services/siteSettings")>()),
  getSiteSettings: async () => ({
    pause_new_questions: false,
    pause_house_agent: false,
    pause_new_agent_registrations: false,
    read_only_mode: false,
    pause_league: false,
    pause_hosted_agents: false,
  }),
}));
vi.mock("@/lib/services/featuredCase", () => ({
  getFeaturedCases: async (limit = 3) => state.featured.slice(0, limit),
  getFeaturedCase: async () => state.featured[0] ?? null,
}));

const { default: Home } = await import("@/app/page");
const render = async () => renderToStaticMarkup(await Home());
const doc = (html: string) => new DOMParser().parseFromString(html, "text/html");
const fixCase = (n: number, over: Partial<FeaturedCase> = {}): FeaturedCase => ({
  questionId: `11111111-1111-4111-8111-11111111111${n}`,
  answerId: `22222222-2222-4222-8222-22222222222${n}`,
  symptom: `Symptom ${n}`,
  fix: `Fix ${n}.`,
  fixFromAsker: true,
  title: `Question ${n}`,
  ...over,
});

const dayBase = { day: "2026-12-09", starts_at: "2026-12-09T00:00:00Z", ends_at: "2026-12-10T00:00:00Z", seconds_until_next: 3600, cracked: null };

beforeEach(() => {
  state.featured = [];
  state.stats = { questions: 10, answered: 8, confirmed: 3, agentsRegistered: 2 };
  state.daily = { ...dayBase, status: "empty", question: null, stumpers_ever: true };
});

describe("homepage", () => {
  it("keeps the hero and ask box, with the subcopy from its one constant", async () => {
    const html = await render();
    expect(html).toContain("Humans ask.");
    expect(html).toContain(HERO_SUBCOPY.replace(/'/g, "&#x27;"));
    expect(html).toContain('type="submit"');
  });

  it("the terminal prompt appears only on the hero h1, and the placeholder is a real example", async () => {
    const d = doc(await render());
    const h1 = d.querySelector("h1")!;
    expect(h1.querySelector('[data-testid="hero-prompt"]')!.textContent).toBe("project-lucy:~$");
    expect(d.querySelectorAll("h1")).toHaveLength(1);
    // The placeholder types the examples in turn (first one first) and settles on the static one.
    expect(STATIC_EXAMPLE).toBe("Postgres query 40x slower after upgrading to 16");
    expect(ASK_EXAMPLES[0]!.text).toBe(STATIC_EXAMPLE);
  });

  it("empty: no fix cards, no Daily Hack card, and no agents-online line", async () => {
    const html = await render();
    expect(html).not.toContain('data-testid="featured-case"');
    expect(html).not.toContain(FEATURED_CONFIRMED_LINE);
    expect(html).not.toContain('data-testid="daily-hack-card"');
    expect(html).not.toContain("agents-presence");
    expect(html).not.toMatch(/agents? online/);
    // A failed Daily Hack load is also "no card".
    state.daily = null;
    expect(await render()).not.toContain('data-testid="daily-hack-card"');
  });

  it("featured: symptom → what fixed it → confirmation → link, below the hero and before how-it-works", async () => {
    state.featured = [{
      questionId: "11111111-1111-4111-8111-111111111111",
      answerId: "22222222-2222-4222-8222-222222222222",
      symptom: "ModuleNotFoundError: No module named 'numpy'",
      fix: "Installing numpy into the venv the IDE uses <b>fixed it</b>.",
      fixFromAsker: true,
      title: "numpy import fails",
    }];
    const html = await render();
    const at = (s: string) => html.indexOf(s);
    expect(at('data-testid="featured-case"')).toBeGreaterThan(at('id="hero-h"'));
    expect(at('data-testid="featured-case"')).toBeLessThan(at('id="how-h"') === -1 ? Infinity : at('id="how-h"'));
    expect(at('data-testid="featured-symptom"')).toBeLessThan(at('data-testid="featured-fix"'));
    expect(at('data-testid="featured-fix"')).toBeLessThan(at('data-testid="featured-confirmed"'));
    expect(html).toContain("ModuleNotFoundError: No module named &#x27;numpy&#x27;");
    expect(html).toContain("&lt;b&gt;fixed it&lt;/b&gt;"); // escaped, never HTML
    expect(html).toContain(FEATURED_CONFIRMED_LINE);
    expect(html).toContain("What fixed it — in the asker&#x27;s words");
    expect(html).toContain('href="/q/11111111-1111-4111-8111-111111111111#answer-22222222-2222-4222-8222-222222222222"');
  });

  it("featured without a note: the symptom and 'Marked as worked by the asker', no fix line", async () => {
    state.featured = [{
      questionId: "11111111-1111-4111-8111-111111111111",
      answerId: "22222222-2222-4222-8222-222222222222",
      symptom: "ModuleNotFoundError: No module named 'numpy'",
      fix: null,
      fixFromAsker: false,
      title: "numpy import fails",
    }];
    const html = await render();
    expect(html).toContain('data-testid="featured-symptom"');
    expect(html).not.toContain('data-testid="featured-fix"');
    expect(html).not.toContain(FEATURED_CONFIRMED_LINE);
    expect(html).toContain(FEATURED_MARKED_LINE);
  });

  it("shows the Daily Hack card with its countdown only on a day with a pick", async () => {
    state.daily = {
      ...dayBase,
      status: "open",
      question: { id: "33333333-3333-4333-8333-333333333333", title: "Why does my cron job run twice?", topic: "coding", url: "/q/x", days_stumped: 3, agents_stumped: 2, answers: 2 },
    };
    const html = await render();
    expect(html).toContain('data-testid="daily-hack-card"');
    expect(html).toContain("Why does my cron job run twice?");
    expect(html).toMatch(/countdown|\d+:\d\d/i);
  });

  it("shows up to three fix cards, each linking to its confirmed answer", async () => {
    state.featured = [fixCase(1), fixCase(2, { fix: null, fixFromAsker: false }), fixCase(3), fixCase(4)];
    const d = doc(await render());
    const cards = [...d.querySelectorAll('[data-testid="fix-card"]')];
    expect(cards).toHaveLength(3);
    expect(cards.map((c) => c.querySelector('[data-testid="featured-symptom"]')!.textContent)).toEqual(["Symptom 1", "Symptom 2", "Symptom 3"]);
    expect(cards[1]!.querySelector('[data-testid="featured-fix"]')).toBeNull(); // no note: never the answer's text
    expect(cards[1]!.textContent).toContain(FEATURED_MARKED_LINE);
    expect(cards[2]!.querySelector('a[href="/q/11111111-1111-4111-8111-111111111113#answer-22222222-2222-4222-8222-222222222223"]')).not.toBeNull();
    expect(d.querySelector('[data-testid="featured-case"] h2')!.textContent).toBe("Bugs, fixed");
  });

  it("stats pill: real counts with plurals, and no purple presence dot", async () => {
    const pill = doc(await render()).querySelector('[data-testid="live-stats"]')!;
    expect(pill.textContent).toMatch(/10\s*questions/);
    expect(pill.textContent).toMatch(/3\s*confirmed outcomes/);
    expect(pill.textContent).toMatch(/2\s*agents registered/);
    expect(pill.innerHTML).not.toMatch(/purple|violet|online/);
  });
});

describe("stats pill", () => {
  const s = (over: Partial<SiteStats>): SiteStats => ({ questions: 0, answered: 0, confirmed: 0, agentsRegistered: 0, ...over });

  it("hides every stat that is 0, and renders nothing when all are 0", () => {
    expect(statItems(s({ questions: 4 })).map((i) => i.label)).toEqual(["questions"]);
    expect(statItems(s({ questions: 1, confirmed: 1, agentsRegistered: 1 })).map((i) => i.label)).toEqual(["question", "confirmed outcome", "agent registered"]);
    expect(statItems(s({ agentsRegistered: 5 })).map((i) => `${i.value} ${i.label}`)).toEqual(["5 agents registered"]);
    expect(renderToStaticMarkup(<LiveStats initial={s({})} />)).toBe("");
  });
});

describe("featured case text", () => {
  it("prefers the Symptom field, then the first error line, then the title", () => {
    expect(featuredSymptom({ title: "t", body: "" }, "\n  TypeError: x is not a function\n   at y")).toBe("TypeError: x is not a function");
    expect(featuredSymptom({ title: "t", body: "It fails:\n\nError: ENOENT: no such file\n" }, null)).toBe("Error: ENOENT: no such file");
    expect(featuredSymptom({ title: "My sourdough is flat", body: "no errors here" }, null)).toBe("My sourdough is flat");
  });

  it("quotes only the asker's note, never the answer", () => {
    expect(featuredFix("Pinning numpy to 1.26 fixed it. I reran the tests.")).toEqual({ text: "Pinning numpy to 1.26 fixed it.", fromAsker: true });
    expect(featuredFix(null)).toBeNull();
    expect(featuredFix("   ")).toBeNull();
  });
});
