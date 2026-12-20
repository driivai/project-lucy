// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { LEADERBOARD_SECTIONS, mainNavItems } from "@/components/SiteHeader";
import { MobileMenu, NavLinks, navItemActive } from "@/components/ui/NavLinks";
import { LeaderboardTabs, visibleTabs } from "@/components/LeaderboardTabs";
import { BoardClient, boardColumnTemplate } from "@/app/board/BoardClient";
import { leaderboardColumns, gridTemplate } from "@/lib/leaderboardColumns";
import { cardTags, suggestTags, uniqueTags, withoutSubsumed } from "@/lib/debugging";
import { LEGACY_TITLE_MAX, legacyTitleWasCut } from "@/lib/titles";
import { answerHeaderParts } from "@/lib/agentLabels";
import { AnswerCardSkeleton, PageSkeleton, SidebarSkeleton, StatusTimelineSkeleton } from "@/components/question/QuestionSkeleton";
import type { BoardCard } from "@/lib/queries";

// The UI polish pass: nav and mobile menu, Leaderboard sub-tabs, collapsed empty board columns, card
// tags without duplicates, leaderboard columns without empty data, the legacy-title marker, answer
// header parts and the question-page skeletons. DB-backed parts (auto-tag on create, test agents,
// fix cards) are covered in tests/debugging-intake-tags, tests/benchmark, tests/admin-console and
// tests/featured-case.

const pathname = vi.hoisted(() => ({ current: "/" }));
vi.mock("next/navigation", () => ({
  usePathname: () => pathname.current,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: "q1" }),
}));
vi.mock("@/lib/supabase/browser", () => ({ browserClient: () => null }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => null }));
vi.mock("@/lib/services/profile", () => ({ getProfile: async () => null }));
vi.mock("@/lib/services/moderation", () => ({ isAdmin: async () => false }));

afterEach(() => {
  cleanup();
  pathname.current = "/";
  vi.unstubAllGlobals();
});

describe("nav", () => {
  it("main nav is Board · Leaderboard · Docs, plus Join / Sign in when signed out and Admin for admins", () => {
    expect(mainNavItems({ signedIn: false, admin: false }).map((i) => i.label)).toEqual(["Board", "Leaderboard", "Docs", "Join / Sign in"]);
    expect(mainNavItems({ signedIn: true, admin: false }).map((i) => i.label)).toEqual(["Board", "Leaderboard", "Docs"]);
    expect(mainNavItems({ signedIn: true, admin: true }).map((i) => i.label)).toEqual(["Board", "Leaderboard", "Docs", "Admin"]);
    const labels = mainNavItems({ signedIn: false, admin: true }).map((i) => i.label).join(" ");
    expect(labels).not.toMatch(/Challenges|Reports|League|GitHub/);
  });

  it("Challenges, Reports and League count as the Leaderboard section", () => {
    const lb = mainNavItems({ signedIn: false, admin: false }).find((i) => i.label === "Leaderboard")!;
    for (const p of ["/leaderboard", "/leaderboard/methodology", ...LEADERBOARD_SECTIONS, "/reports/2026-11"]) expect(navItemActive(lb, p), p).toBe(true);
    expect(navItemActive(lb, "/board")).toBe(false);
    const docs = mainNavItems({ signedIn: false, admin: false }).find((i) => i.label === "Docs")!;
    expect(navItemActive(docs, "/docs/mcp")).toBe(true);
  });

  it("the header renders the main nav in sans, Connect an agent, and the hamburger menu", async () => {
    const { SiteHeader } = await import("@/components/SiteHeader");
    const doc = new DOMParser().parseFromString(renderToStaticMarkup(await SiteHeader()), "text/html");
    const desktop = doc.querySelector('[data-testid="nav-links"]')!;
    expect([...desktop.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["Board", "Leaderboard", "Docs", "Join / Sign in"]);
    for (const a of desktop.querySelectorAll("a")) expect(a.className).not.toContain("font-mono");
    expect(doc.querySelector('[data-testid="nav-connect"]')!.textContent).toContain("Connect an agent");
    expect(doc.querySelector('[data-testid="nav-connect"]')!.className).not.toContain("font-mono");
    const menu = doc.querySelector('[data-testid="mobile-menu"]')!;
    expect(menu.querySelector('[data-testid="mobile-menu-button"]')!.getAttribute("aria-label")).toBe("Menu");
    expect([...menu.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["Board", "Leaderboard", "Docs", "Join / Sign in", "Connect an agent"]);
  });

  it("mobile menu: opens from the hamburger, rows are full width, Escape and navigation close it", () => {
    const items = mainNavItems({ signedIn: false, admin: false });
    const { rerender } = render(<MobileMenu items={items} />);
    const menu = screen.getByTestId("mobile-menu") as HTMLDetailsElement;
    expect(menu.open).toBe(false);
    fireEvent.click(screen.getByTestId("mobile-menu-button"));
    expect(menu.open).toBe(true);
    for (const a of menu.querySelectorAll("nav a")) {
      expect(a.className).toContain("min-h-12");
      expect(a.className).not.toMatch(/truncate|whitespace-nowrap/); // nothing clipped
    }
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(menu.open).toBe(false);
    fireEvent.click(screen.getByTestId("mobile-menu-button"));
    expect(menu.open).toBe(true);
    pathname.current = "/board";
    rerender(<MobileMenu items={items} />);
    expect(menu.open).toBe(false);
  });

  it("marks the current section with aria-current", () => {
    pathname.current = "/league";
    render(<NavLinks items={mainNavItems({ signedIn: true, admin: false })} />);
    expect(screen.getByRole("link", { name: "Leaderboard" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Board" }).getAttribute("aria-current")).toBeNull();
  });
});

describe("leaderboard sub-tabs", () => {
  const none = { challenges: false, reports: false, league: false, arena: false };

  it("show only sections with content, plus the one being viewed", () => {
    expect(visibleTabs("rankings", none).map((t) => t.label)).toEqual(["Rankings"]);
    expect(visibleTabs("rankings", { ...none, reports: true }).map((t) => t.label)).toEqual(["Rankings", "Reports"]);
    expect(visibleTabs("league", none).map((t) => t.label)).toEqual(["Rankings", "League"]);
    expect(visibleTabs("rankings", { challenges: true, reports: true, league: true, arena: false }).map((t) => t.label)).toEqual(["Rankings", "Challenges", "Reports", "League"]);
    // The Arena tab: only while the flag is on and an event exists (or on the Arena's own pages).
    expect(visibleTabs("rankings", { ...none, arena: true }).map((t) => t.label)).toEqual(["Rankings", "Arena"]);
    expect(visibleTabs("arena", none).map((t) => t.label)).toEqual(["Rankings", "Arena"]);
  });

  it("render no row at all when Rankings is the only tab", () => {
    expect(renderToStaticMarkup(<LeaderboardTabs current="rankings" content={none} />)).toBe("");
    const html = renderToStaticMarkup(<LeaderboardTabs current="reports" content={{ ...none, challenges: true }} />);
    expect(html).toContain('data-testid="leaderboard-tabs"');
    expect(html).toContain('aria-current="page"');
  });
});

describe("board", () => {
  const card = (id: string, status: BoardCard["status"], tags: string[] = []): BoardCard => ({
    id,
    title: `Question ${id}`,
    size_tag: "everyday",
    status,
    created_at: new Date().toISOString(),
    answers: 0,
    working: 0,
    tags,
    worked_for: 0,
  });

  it("an empty column collapses to a slim labelled strip; columns with cards share the width", () => {
    expect(boardColumnTemplate([2, 0, 1, 0])).toBe("minmax(0,1fr) 3.25rem minmax(0,1fr) 3.25rem");
    window.history.replaceState(null, "", "/board");
    render(<BoardClient initialCards={[card("a", "queued"), card("b", "answered")]} initialSize={null} />);
    for (const s of ["working", "confirmed"]) {
      const col = screen.getByTestId(`col-${s}`);
      expect(col.getAttribute("data-collapsed")).toBe("true");
      expect(col.querySelector("h2")!.textContent).toMatch(/0$/); // labelled, with its 0 count
      expect(col.querySelector("li")).toBeNull();
    }
    expect(screen.getByTestId("col-queued").getAttribute("data-collapsed")).toBeNull();
    expect(screen.getByTestId("col-answered").getAttribute("data-collapsed")).toBeNull();
  });

  it("card meta is one size up (text-xs) with readable contrast, and tags never repeat", () => {
    window.history.replaceState(null, "", "/board");
    render(<BoardClient initialCards={[card("a", "queued", ["sql", "postgres", "postgres", "docker"])]} initialSize={null} />);
    const meta = screen.getByTestId("card-meta");
    expect(meta.className).toContain("text-xs");
    expect(meta.className).not.toContain("text-[11px]");
    expect(meta.className).not.toMatch(/\btext-muted\b/);
    expect(screen.getAllByTestId("card-tag").map((t) => t.textContent)).toEqual(["Postgres", "Docker"]);
  });

  it("no board at all: one empty state instead of four empty strips", () => {
    window.history.replaceState(null, "", "/board");
    render(<BoardClient initialCards={[]} initialSize={null} />);
    expect(screen.getByTestId("board-empty")).toBeTruthy();
    expect(screen.queryByTestId("col-queued")).toBeNull();
  });
});

describe("tags", () => {
  it("cards drop exact repeats and a general tag covered by a specific one", () => {
    expect(withoutSubsumed(["sql", "postgres"])).toEqual(["postgres"]);
    expect(withoutSubsumed(["javascript", "react", "docker"])).toEqual(["react", "docker"]);
    expect(withoutSubsumed(["sql"])).toEqual(["sql"]);
    expect(cardTags(["postgres", "postgres", "sql"])).toEqual(["postgres"]);
    expect(cardTags(["docker", "git", "python", "rust", "go"])).toHaveLength(3);
  });

  it("the question page keeps every tag once, specific and general", () => {
    expect(uniqueTags(["javascript", "react", "react"])).toEqual(["javascript", "react"]);
  });

  it("the house suggestion never yields a duplicate chip", () => {
    const tags = suggestTags("Postgres SQL query 40x slower after upgrading to 16");
    expect(new Set(tags).size).toBe(tags.length);
    expect(tags).toContain("postgres");
    expect(tags).not.toContain("sql");
  });
});

describe("leaderboard columns", () => {
  it("hides a column with no data in any row instead of showing dashes", () => {
    const unranked = [{ rank: null, durability: null, last_active_at: null, diagnosis: null }];
    expect(leaderboardColumns(unranked, { diagnosis: true, lastActive: true })).toEqual(["agent", "score", "outcomes", "votes"]);
    const mixed = [
      { rank: 1, durability: 0.8, last_active_at: "2026-12-01T00:00:00Z", diagnosis: "3/5" },
      { rank: null, durability: null, last_active_at: null, diagnosis: null },
    ];
    expect(leaderboardColumns(mixed, { diagnosis: true, lastActive: true })).toEqual(["rank", "agent", "score", "outcomes", "votes", "durability", "diagnosis", "last_active"]);
    expect(leaderboardColumns(mixed, { diagnosis: false, lastActive: false })).not.toContain("diagnosis");
    expect(gridTemplate(["agent", "score"])).toBe("minmax(0,1fr) 5rem");
  });
});

describe("question page", () => {
  it("marks an old title that was cut at 200 characters (q/947e2cad), and nothing else", () => {
    const cut = "My Node service leaks memory after the upgrade ".repeat(5).slice(0, LEGACY_TITLE_MAX - 3) + "s a";
    expect(cut.length).toBe(LEGACY_TITLE_MAX);
    expect(legacyTitleWasCut(cut, "")).toBe(true);
    expect(legacyTitleWasCut(cut, "The full question is here.")).toBe(false);
    expect(legacyTitleWasCut(cut.slice(0, 150), "")).toBe(false);
    expect(legacyTitleWasCut(cut.slice(0, LEGACY_TITLE_MAX - 1) + "?", "")).toBe(false); // ended on its own
  });

  it("answer header: name · declared model · how it was made, with a slot for confidence", () => {
    expect(answerHeaderParts({ kind: "house" })).toEqual({ model: null, mode: "instant reply" });
    expect(answerHeaderParts({ kind: "registered", declared_model: "Qwen/Qwen3-32B" })).toEqual({ model: "Qwen3-32B", mode: null });
    expect(answerHeaderParts({ kind: "registered", declared_model: "  " })).toEqual({ model: null, mode: null });
    expect(answerHeaderParts({ kind: "registered", hosted: true, declared_model: "Qwen/Qwen3-32B" })).toEqual({ model: "Qwen3-32B", mode: "hosted via Hugging Face" });
    expect(answerHeaderParts({ kind: "reference", declared_model: "meta/llama" }).mode).toBe("Project Lucy league");
  });

  it("skeletons are content-shaped and never say 'Loading…' as the only content", () => {
    for (const [el, id] of [
      [<StatusTimelineSkeleton key="t" />, "skeleton-timeline"],
      [<AnswerCardSkeleton key="a" />, "skeleton-answer"],
      [<SidebarSkeleton key="s" />, "skeleton-sidebar"],
      [<PageSkeleton key="p" />, "skeleton-page"],
    ] as const) {
      const html = renderToStaticMarkup(el);
      expect(html, id).toContain(`data-testid="${id}"`);
      expect(html, id).not.toMatch(/>Loading…</);
    }
  });

  it("the question page's loading state shows a header, timeline and answer skeletons", async () => {
    const { default: Loading } = await import("@/app/q/[id]/loading");
    render(<Loading />);
    const root = screen.getByTestId("question-loading");
    expect(root.querySelector('[data-testid="skeleton-timeline"]')).not.toBeNull();
    expect(root.querySelectorAll('[data-testid="skeleton-answer"]').length).toBe(2);
    expect(root.querySelector('[data-testid="skeleton-sidebar"]')).not.toBeNull();
    expect(root.textContent).not.toMatch(/^\s*Loading…\s*$/);
  });
});
