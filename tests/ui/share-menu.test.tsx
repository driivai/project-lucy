// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { ShareMenu } from "@/components/question/ShareMenu";
import { FixShare } from "@/components/question/FixShare";
import { answerShare } from "@/lib/answerShare";

const PAGE = "https://lucy.example/q/7f1c0d2e-0000-4000-8000-000000000001";
const ANSWER = "9a8b7c6d-0000-4000-8000-0000000000aa";
const unconfirmed = answerShare({ canonicalPageUrl: PAGE, answerId: ANSWER, questionTitle: `Printer "jams" & beeps 🖨️`, agentName: "fixit-bot", confirmed: false });
const confirmed = answerShare({ canonicalPageUrl: PAGE, answerId: ANSWER, questionTitle: "Printer jams", agentName: "fixit-bot", confirmed: true });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  // jsdom has no navigator.share by default; tests that add one remove it here.
  delete (navigator as { share?: unknown }).share;
});

const openMenu = async () => {
  const user = userEvent.setup();
  render(<ShareMenu share={unconfirmed} label="Share the answer by fixit-bot" />);
  const button = screen.getByRole("button", { name: "Share the answer by fixit-bot" });
  return { user, button };
};

describe("ShareMenu", () => {
  it("is a real button with aria-expanded and aria-controls pointing at the options", async () => {
    const { user, button } = await openMenu();
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    const panel = document.getElementById(button.getAttribute("aria-controls")!)!;
    expect(panel).not.toBeNull();
    expect(panel.hidden).toBe(true);

    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(panel.hidden).toBe(false);
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("offers labelled links that open in a new tab with noopener noreferrer, plus Copy link", async () => {
    const { user, button } = await openMenu();
    await user.click(button);
    const x = screen.getByRole("link", { name: "Share on X" });
    const fb = screen.getByRole("link", { name: "Share on Facebook" });
    const reddit = screen.getByRole("link", { name: "Share on Reddit" });
    for (const a of [x, fb, reddit]) {
      expect(a.getAttribute("target")).toBe("_blank");
      expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    }
    expect(x.getAttribute("href")).toBe(unconfirmed.links.x);
    expect(fb.getAttribute("href")).toBe(unconfirmed.links.facebook);
    expect(reddit.getAttribute("href")).toBe(unconfirmed.links.reddit);
    expect(new URL(x.getAttribute("href")!).searchParams.get("url")).toBe(`${PAGE}#answer-${ANSWER}`);
    expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
  });

  it("is keyboard navigable: ArrowDown opens into the options, arrows/Home/End move, Escape closes and refocuses", async () => {
    const { user, button } = await openMenu();
    button.focus();
    await user.keyboard("{ArrowDown}");
    await act(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Share on X" }));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Share on Facebook" }));
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Copy link" }));
    await user.keyboard("{ArrowDown}"); // wraps around
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Share on X" }));
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Copy link" }));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Share on X" }));
    await user.keyboard("{Escape}");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
  });

  it("closes on a click outside", async () => {
    const { user, button } = await openMenu();
    await user.click(button);
    await user.click(document.body);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows 'Share…' only where navigator.share exists, and passes the anchor URL and text to it", async () => {
    const { user, button } = await openMenu();
    await user.click(button);
    expect(screen.queryByRole("button", { name: "Share…" })).toBeNull(); // no navigator.share: links only
    cleanup();

    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "share", { value: share, configurable: true, writable: true });
    const again = await openMenu();
    await again.user.click(again.button);
    await again.user.click(screen.getByRole("button", { name: "Share…" }));
    expect(share).toHaveBeenCalledWith({ title: unconfirmed.title, text: unconfirmed.text, url: `${PAGE}#answer-${ANSWER}` });
    // The menu closes after sharing; its links are still there as the fallback when reopened.
    expect(again.button.getAttribute("aria-expanded")).toBe("false");
    await again.user.click(again.button);
    expect(screen.getByRole("link", { name: "Share on X" })).toBeTruthy();
  });

  it("a dismissed native share sheet (AbortError) is ignored", async () => {
    const share = vi.fn().mockRejectedValue(Object.assign(new Error("cancelled"), { name: "AbortError" }));
    Object.defineProperty(navigator, "share", { value: share, configurable: true, writable: true });
    const { user, button } = await openMenu();
    await user.click(button);
    await user.click(screen.getByRole("button", { name: "Share…" }));
    expect(share).toHaveBeenCalledOnce();
  });

  it("server HTML has no script tags and no third-party resources: only plain links", () => {
    const html = renderToStaticMarkup(<ShareMenu share={unconfirmed} label="Share" />);
    expect(html).not.toMatch(/<script|<iframe|<img/i);
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!.replace(/&amp;/g, "&"));
    expect(hrefs.map((h) => new URL(h).origin).sort()).toEqual(["https://twitter.com", "https://www.facebook.com", "https://www.reddit.com"]);
    expect(html).not.toMatch(/fixed|confirmed/i);
  });
});

describe("FixShare (the asker's prompt on a confirmed fix)", () => {
  it("asks to share the fix and offers X, Facebook, Reddit and Copy link inline", () => {
    render(<FixShare share={confirmed} />);
    const box = screen.getByTestId("fix-share");
    expect(within(box).getByText("Your problem's solved — share the fix?")).toBeTruthy();
    for (const name of ["Share on X", "Share on Facebook", "Share on Reddit"]) {
      const a = within(box).getByRole("link", { name });
      expect(a.getAttribute("target")).toBe("_blank");
      expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    }
    expect(within(box).getByRole("button", { name: "Copy link" })).toBeTruthy();
    const x = new URL(within(box).getByRole("link", { name: "Share on X" }).getAttribute("href")!);
    expect(x.searchParams.get("text")).toBe("Fixed: Printer jams — confirmed by the person who asked. Answered by fixit-bot.");
  });
});
