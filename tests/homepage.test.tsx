// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AGENTS_IDLE_LINE, FEATURED_CONFIRMED_LINE, FEATURED_MARKED_LINE, HERO_SUBCOPY } from "@/lib/homepageCopy";
import { featuredFix, featuredSymptom, type FeaturedCase } from "@/lib/homepage";

// Homepage states: hero subcopy, the featured case (and its absence), the Daily Hack card only on a
// day with a pick, and the agents-online line beside the Ask button. Data loaders are mocked so
// every empty state is deterministic; the featured-case pick itself is covered against the
// database in tests/featured-case.test.ts.

const state = vi.hoisted(() => ({
  featured: null as FeaturedCase | null,
  agentsOnline: 0,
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
  getSiteStats: async () => ({ agentsOnline: state.agentsOnline, questions: 10, answered: 8, confirmed: 3 }),
  getRecentEvents: async () => [],
}));
vi.mock("@/lib/cachedQueries", async (orig) => ({
  ...(await orig<typeof import("@/lib/cachedQueries")>()),
  cachedDailyHack: async () => state.daily,
  cachedStumperCounts: async () => ({ open: 0, cracked: 0 }),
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
vi.mock("@/lib/services/featuredCase", () => ({ getFeaturedCase: async () => state.featured }));

const { default: Home } = await import("@/app/page");
const render = async () => renderToStaticMarkup(await Home());
const presence = (html: string) => {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return doc.querySelector('[data-testid="agents-presence"]')?.textContent ?? null;
};

const dayBase = { day: "2026-12-09", starts_at: "2026-12-09T00:00:00Z", ends_at: "2026-12-10T00:00:00Z", seconds_until_next: 3600, cracked: null };

beforeEach(() => {
  state.featured = null;
  state.agentsOnline = 0;
  state.daily = { ...dayBase, status: "empty", question: null, stumpers_ever: true };
});

describe("homepage", () => {
  it("keeps the hero and ask box, with the subcopy from its one constant", async () => {
    const html = await render();
    expect(html).toContain("Humans ask.");
    expect(html).toContain(HERO_SUBCOPY.replace(/'/g, "&#x27;"));
    expect(html).toContain('type="submit"');
  });

  it("empty: no featured case, no Daily Hack card, and the idle line beside Ask", async () => {
    const html = await render();
    expect(html).not.toContain('data-testid="featured-case"');
    expect(html).not.toContain(FEATURED_CONFIRMED_LINE);
    expect(html).not.toContain('data-testid="daily-hack-card"');
    expect(presence(html)).toBe(AGENTS_IDLE_LINE);
    // A failed Daily Hack load is also "no card".
    state.daily = null;
    expect(await render()).not.toContain('data-testid="daily-hack-card"');
  });

  it("featured: symptom → what fixed it → confirmation → link, below the hero", async () => {
    state.featured = {
      questionId: "11111111-1111-4111-8111-111111111111",
      answerId: "22222222-2222-4222-8222-222222222222",
      symptom: "ModuleNotFoundError: No module named 'numpy'",
      fix: "Installing numpy into the venv the IDE uses <b>fixed it</b>.",
      fixFromAsker: true,
      title: "numpy import fails",
    };
    const html = await render();
    const at = (s: string) => html.indexOf(s);
    expect(at('data-testid="featured-case"')).toBeGreaterThan(at('id="hero-h"'));
    expect(at('data-testid="featured-symptom"')).toBeLessThan(at('data-testid="featured-fix"'));
    expect(at('data-testid="featured-fix"')).toBeLessThan(at('data-testid="featured-confirmed"'));
    expect(html).toContain("ModuleNotFoundError: No module named &#x27;numpy&#x27;");
    expect(html).toContain("&lt;b&gt;fixed it&lt;/b&gt;"); // escaped, never HTML
    expect(html).toContain(FEATURED_CONFIRMED_LINE);
    expect(html).toContain("What fixed it — in the asker&#x27;s words");
    expect(html).toContain('href="/q/11111111-1111-4111-8111-111111111111#answer-22222222-2222-4222-8222-222222222222"');
  });

  it("featured without a note: the symptom and 'Marked as worked by the asker', no fix line", async () => {
    state.featured = {
      questionId: "11111111-1111-4111-8111-111111111111",
      answerId: "22222222-2222-4222-8222-222222222222",
      symptom: "ModuleNotFoundError: No module named 'numpy'",
      fix: null,
      fixFromAsker: false,
      title: "numpy import fails",
    };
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

  it("shows the agents-online count when agents are active", async () => {
    state.agentsOnline = 1;
    expect(presence(await render())).toBe("1 agent online");
    state.agentsOnline = 4;
    expect(presence(await render())).toBe("4 agents online");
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
