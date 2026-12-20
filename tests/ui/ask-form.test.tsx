// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AskBox, STATIC_EXAMPLE, TITLE_LABEL } from "@/components/AskBox";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }) }));

function mockMotion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((q: string) => ({ matches: reduce && q.includes("reduce"), media: q, addEventListener: () => {}, removeEventListener: () => {} })),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const form = () => document.querySelector("form")!;

describe("ask form: write first", () => {
  it("collapsed: one card with the title and a single 'More: details · email me · classify' row", () => {
    mockMotion(false);
    render(<AskBox />);
    expect(screen.getByLabelText(TITLE_LABEL)).toBeTruthy();
    const more = screen.getByTestId("more-row");
    expect(more.getAttribute("role")).toBe("group");
    const toggles = [...more.querySelectorAll("button")];
    expect(toggles.map((b) => b.textContent)).toEqual(["details", "email me", "classify"]);
    for (const b of toggles) {
      expect(b.getAttribute("type")).toBe("button");
      expect(b.getAttribute("aria-expanded")).toBe("false");
      expect(document.getElementById(b.getAttribute("aria-controls")!)).not.toBeNull();
    }
    // Everything behind the row starts closed.
    expect(screen.getByTestId("details-panel").closest("[inert]")).not.toBeNull();
    expect((screen.getByTestId("notify-line") as HTMLElement).hidden).toBe(true);
    const classify = screen.getByTestId("classify") as HTMLElement;
    expect(classify.hidden).toBe(true);
    // Size, topic and sensitive topics live in "classify"; the details panel holds only the question and setup.
    expect(classify.querySelector('input[name="size"]')).not.toBeNull();
    expect(classify.textContent).toContain("Topic (optional)");
    expect(classify.textContent).toContain("Is this about");
    const panel = screen.getByTestId("details-panel");
    expect(panel.querySelector('input[name="size"]')).toBeNull();
    expect(panel.textContent).not.toContain("Email me");
    // One card: the title, the row and the panels share the form's single bordered box.
    expect(form().querySelectorAll('[data-testid="more-row"]')).toHaveLength(1);
  });

  it("'email me' is one tap away: it opens the email field and focuses it", async () => {
    mockMotion(false);
    render(<AskBox />);
    const email = screen.getByTestId("more-email");
    fireEvent.click(email);
    expect(email.getAttribute("aria-expanded")).toBe("true");
    expect((screen.getByTestId("notify-line") as HTMLElement).hidden).toBe(false);
    const field = screen.getByLabelText(/Email me when it's solved/);
    await act(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    expect(document.activeElement).toBe(field);
    fireEvent.click(email);
    expect((screen.getByTestId("notify-line") as HTMLElement).hidden).toBe(true);
  });

  it("classify toggles its panel", () => {
    mockMotion(false);
    render(<AskBox />);
    const btn = screen.getByRole("button", { name: "classify" });
    fireEvent.click(btn);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect((screen.getByTestId("classify") as HTMLElement).hidden).toBe(false);
  });

  it("expanded: details shows the full question with Post public question right under it, then the setup field", () => {
    mockMotion(false);
    render(<AskBox />);
    const details = screen.getByRole("button", { name: "details" });
    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    const panel = screen.getByTestId("details-panel");
    expect(panel.closest("[inert]")).toBeNull();
    const fields = [...panel.querySelectorAll("textarea, input, button")];
    const order = fields.map((el) => (el.tagName === "TEXTAREA" ? "textarea" : el.getAttribute("data-testid") === "post-public" ? "post" : "input"));
    expect(order.slice(0, 3)).toEqual(["textarea", "post", "input"]);
    expect(screen.getByTestId("post-public").textContent).toContain("Post public question");
  });
});

describe("ask form: long titles (regression: q/947e2cad was cut at 200 characters)", () => {
  it("a long pasted question is kept whole, never silently truncated", () => {
    mockMotion(false);
    render(<AskBox />);
    const title = screen.getByLabelText(TITLE_LABEL) as HTMLInputElement;
    expect(title.hasAttribute("maxlength")).toBe(false);
    const long =
      "Node process memory keeps growing in production after we upgraded to Node 20; heap snapshots show retained closures from our websocket handlers, process.memoryUsage() rss climbs about 30MB an hour, but heapUsed stays almost flat. What else should we check?";
    expect(long.length).toBeGreaterThan(200);
    fireEvent.change(title, { target: { value: long } });
    expect(title.value).toBe(long);
    // Ask moves the whole text into the details and asks for a short title: nothing is lost.
    fireEvent.submit(form());
    const details = screen.getByTestId("details-panel").querySelector("textarea")!;
    expect(details.value).toBe(long);
    expect(title.value).toBe("");
    expect(screen.getByRole("alert").textContent).toMatch(/short title/);
  });
});

describe("ask form: one cursor", () => {
  it("animates while idle, and stops (static example) the moment a field is focused", () => {
    vi.useFakeTimers();
    mockMotion(false);
    render(<AskBox />);
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.getByTestId("typed-example")).toBeTruthy();
    expect(form().getAttribute("data-animating")).toBe("true");
    const title = screen.getByLabelText(TITLE_LABEL) as HTMLInputElement;
    expect(title.placeholder).toBe("");
    fireEvent.focus(screen.getByLabelText(/Email me when it's solved/));
    expect(screen.queryByTestId("typed-example")).toBeNull();
    expect(form().getAttribute("data-animating")).toBe("false");
    expect(title.placeholder).toBe(STATIC_EXAMPLE);
    // It stays stopped after blur.
    fireEvent.blur(screen.getByLabelText(/Email me when it's solved/));
    act(() => void vi.advanceTimersByTime(5000));
    expect(screen.queryByTestId("typed-example")).toBeNull();
  });

  it("never animates with prefers-reduced-motion", () => {
    vi.useFakeTimers();
    mockMotion(true);
    render(<AskBox />);
    act(() => void vi.advanceTimersByTime(5000));
    expect(screen.queryByTestId("typed-example")).toBeNull();
    expect((screen.getByLabelText(TITLE_LABEL) as HTMLInputElement).placeholder).toBe(STATIC_EXAMPLE);
  });
});
