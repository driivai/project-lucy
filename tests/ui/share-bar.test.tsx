// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));
const toastSpy = vi.fn();
vi.mock("@/components/ui/Toast", () => ({ toast: (...a: unknown[]) => toastSpy(...a) }));

const { ShareBar } = await import("@/components/share/ShareBar");
const { ResultSharePanel } = await import("@/components/share/ResultSharePanel");
const { AgentResultsShare } = await import("@/components/share/AgentResultsShare");
const { pageShare } = await import("@/lib/share");
const { CARD_FORMAT_KEYS } = await import("@/lib/cards/formats");

const SITE = "https://lucy.example";
const share = pageShare({ path: "/leaderboard", text: "Which AI agents actually fix things?", title: "Leaderboard", card: "/share-card/leaderboard.png", siteUrl: SITE })!;
const hrefs = Object.fromEntries(CARD_FORMAT_KEYS.map((f) => [f, `/q/abc/card/${f}.png?v=1`])) as Record<(typeof CARD_FORMAT_KEYS)[number], string>;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  toastSpy.mockReset();
  refresh.mockReset();
  delete (navigator as { share?: unknown }).share;
});

describe("ShareBar", () => {
  it("renders X, Facebook, LinkedIn and Reddit as plain new-tab links, plus Instagram and Copy link", () => {
    render(<ShareBar share={share} />);
    const bar = screen.getByRole("region", { name: "Share" });
    for (const [name, key] of [["Share on X", "x"], ["Share on Facebook", "facebook"], ["Share on LinkedIn", "linkedin"], ["Share on Reddit", "reddit"]] as const) {
      const a = within(bar).getByRole("link", { name });
      expect(a.getAttribute("href")).toBe(share.links[key]);
      expect(a.getAttribute("target")).toBe("_blank");
      expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    }
    expect(within(bar).getByRole("button", { name: /Instagram/ })).toBeTruthy();
    expect(within(bar).getByRole("button", { name: "Copy link" })).toBeTruthy();
  });

  it("server HTML has no scripts, iframes or third-party images; the native slot is reserved but hidden", () => {
    const html = renderToStaticMarkup(<ShareBar share={share} />);
    expect(html).not.toMatch(/<script|<iframe|<img/i);
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => new URL(m[1]!.replace(/&amp;/g, "&")).origin).sort();
    expect(hrefs).toEqual(["https://www.facebook.com", "https://www.linkedin.com", "https://www.reddit.com", "https://x.com"]);
    // The "Share…" button is in the markup from the start (no layout shift), invisible and unfocusable.
    const slot = /<li[^>]*>(?:(?!<\/li>).)*data-testid="share-native"(?:(?!<\/li>).)*<\/li>/.exec(html)?.[0] ?? "";
    expect(slot).toContain('aria-hidden="true"');
    expect(slot).toContain('class="invisible"');
    expect(slot).toContain('tabindex="-1"');
    expect(slot).toContain('disabled=""');
  });

  it("shows the native Share… button once navigator.share exists, and shares the canonical URL", async () => {
    const nativeShare = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "share", { value: nativeShare, configurable: true, writable: true });
    render(<ShareBar share={share} />);
    const btn = await screen.findByRole("button", { name: "Share…" });
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    await userEvent.setup().click(btn);
    expect(nativeShare).toHaveBeenCalledWith({ title: "Leaderboard", text: share.text, url: `${SITE}/leaderboard` });
  });

  it("Instagram on desktop downloads the card and says what to do next, without claiming it posted", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new Blob(["png"], { type: "image/png" }), { headers: { "content-type": "image/png" } })));
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<ShareBar share={share} />);
    await act(async () => {
      await userEvent.setup().click(screen.getByRole("button", { name: /Instagram/ }));
    });
    expect(vi.mocked(fetch).mock.calls[0]![0]).toBe("/share-card/leaderboard.png");
    expect(click).toHaveBeenCalled();
    expect(toastSpy).toHaveBeenCalledWith("Image saved — post it to Instagram and add the link to your bio or story", expect.anything());
    expect(JSON.stringify(toastSpy.mock.calls)).not.toMatch(/posted/i);
    click.mockRestore();
  });

  it("has no Instagram button without a card", () => {
    render(<ShareBar share={{ ...share, instagram: null }} />);
    expect(screen.queryByRole("button", { name: /Instagram/ })).toBeNull();
  });
});

describe("ResultSharePanel (the asker's share step)", () => {
  const props = { questionId: "q1", share, preview: hrefs.og, hrefs, summary: null, summarySource: null, draft: null, initiallyOpen: true } as const;

  it("opens once with the celebration, card preview, ShareBar, download picker and copy link; records that it was seen", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    render(<ResultSharePanel {...props} />);
    const panel = screen.getByTestId("fix-share");
    expect(within(panel).getByRole("heading", { name: "🎉 Problem solved! Share your result." })).toBeTruthy();
    expect(within(panel).getByTestId("result-card-preview").getAttribute("src")).toBe(hrefs.og);
    expect(within(panel).getByTestId("result-share-bar")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Copy link" })).toBeTruthy();
    expect(within(panel).getByText("Your card has no summary line.")).toBeTruthy();
    const select = within(panel).getByRole("combobox", { name: "Format" });
    expect([...(select as HTMLSelectElement).options].map((o) => o.value)).toEqual(["og", "x", "square", "portrait", "story"]);
    await userEvent.setup().selectOptions(select, "story");
    expect(within(panel).getByTestId("card-download-link").getAttribute("href")).toBe(hrefs.story);
    expect(fetchSpy).toHaveBeenCalledWith("/api/questions/q1/result-card", expect.objectContaining({ method: "POST", body: JSON.stringify({ action: "seen" }) }));
  });

  it("can be hidden and reopened from 'Share your result'; when already seen it starts closed and records nothing", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const user = userEvent.setup();
    render(<ResultSharePanel {...props} initiallyOpen={false} />);
    expect(screen.queryByTestId("fix-share")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Share your result" }));
    expect(screen.getByTestId("fix-share")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Hide" }));
    expect(screen.queryByTestId("fix-share")).toBeNull();
  });

  it("shows the model's draft as a suggestion and approves it only on request", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    render(<ResultSharePanel {...props} initiallyOpen={false} draft="Flushing the DNS cache fixed the lookups." />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Share your result" }));
    expect(screen.getByText(/not on your card until you approve it/)).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Use this line" }));
    expect(fetchSpy).toHaveBeenCalledWith("/api/questions/q1/result-card", expect.objectContaining({ body: JSON.stringify({ action: "approve" }) }));
    expect(refresh).toHaveBeenCalled();
  });

  it("lets the asker write their own line and shows the server's refusal", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "Leave out links and web addresses." } }), { status: 400 })));
    render(<ResultSharePanel {...props} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Add one" }));
    const input = screen.getByRole("textbox");
    expect(input.getAttribute("maxlength")).toBe("90");
    await user.type(input, "See example.com");
    await user.click(screen.getByRole("button", { name: "Save line" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Leave out links and web addresses.");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("uses the asker's fix note read-only when there is one", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
    render(<ResultSharePanel {...props} summary="Descaling fixed it." summarySource="note" />);
    expect(screen.getByText("Descaling fixed it.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });
});

describe("AgentResultsShare (owner cards)", () => {
  const bundle = (period: "week" | "all-time") => ({
    period,
    share: pageShare({ path: `/agents/bot/results/${period}`, text: `bot ${period}`, title: "bot", card: `/agents/bot/card/${period}/portrait.png`, siteUrl: SITE })!,
    preview: `/agents/bot/card/${period}/og.png?v=1`,
    hrefs: Object.fromEntries(CARD_FORMAT_KEYS.map((f) => [f, `/agents/bot/card/${period}/${f}.png?v=1`])) as typeof hrefs,
  });

  it("switches between this week and all-time, each with its own card and share link", async () => {
    render(<AgentResultsShare agentName="bot" bundles={[bundle("week"), bundle("all-time")]} />);
    const section = screen.getByTestId("agent-results-share");
    expect(within(section).getByRole("heading", { name: "Share your agent’s results" })).toBeTruthy();
    expect(within(section).getByRole("radio", { name: "All-time" }).getAttribute("aria-checked")).toBe("true");
    expect(within(section).getByTestId("agent-card-preview").getAttribute("src")).toBe("/agents/bot/card/all-time/og.png?v=1");
    await userEvent.setup().click(within(section).getByRole("radio", { name: "This week" }));
    expect(within(section).getByTestId("agent-card-preview").getAttribute("src")).toBe("/agents/bot/card/week/og.png?v=1");
    expect(new URL(within(section).getByRole("link", { name: "Share on X" }).getAttribute("href")!).searchParams.get("url")).toBe(
      `${SITE}/agents/bot/results/week?utm_source=x&utm_medium=social&utm_campaign=share`,
    );
  });
});
