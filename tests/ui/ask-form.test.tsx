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
  it("collapsed: the title, the always-visible notify line, a collapsed Classify section", () => {
    mockMotion(false);
    render(<AskBox />);
    expect(screen.getByLabelText(TITLE_LABEL)).toBeTruthy();
    // "Email me when it's solved" is on its own line, visible without opening anything.
    const notify = screen.getByTestId("notify-line");
    expect(notify.closest("[inert]")).toBeNull();
    expect(notify.closest("details")).toBeNull();
    expect(screen.getByLabelText(/Email me when it's solved/)).toBeTruthy();
    // Size, topic and sensitive topics live in "Classify (optional)", collapsed.
    const classify = screen.getByTestId("classify") as HTMLDetailsElement;
    expect(classify.open).toBe(false);
    expect(classify.textContent).toContain("Classify (optional)");
    expect(classify.querySelector('input[name="size"]')).not.toBeNull();
    expect(classify.textContent).toContain("Topic (optional)");
    expect(classify.textContent).toContain("Is this about");
    // The details panel is closed (inert) and holds only the full question and the setup field.
    const panel = screen.getByTestId("details-panel");
    expect(panel.closest("[inert]")).not.toBeNull();
    expect(panel.querySelector('input[name="size"]')).toBeNull();
    expect(panel.textContent).not.toContain("Email me");
    expect(screen.getByRole("button", { name: "+ Add details" })).toBeTruthy();
  });

  it("expanded: Add details shows the full question with Post public question right under it, then the setup field", () => {
    mockMotion(false);
    render(<AskBox />);
    fireEvent.click(screen.getByRole("button", { name: "+ Add details" }));
    const panel = screen.getByTestId("details-panel");
    expect(panel.closest("[inert]")).toBeNull();
    const fields = [...panel.querySelectorAll("textarea, input, button")];
    const order = fields.map((el) => (el.tagName === "TEXTAREA" ? "textarea" : el.getAttribute("data-testid") === "post-public" ? "post" : "input"));
    expect(order.slice(0, 3)).toEqual(["textarea", "post", "input"]);
    expect(screen.getByTestId("post-public").textContent).toContain("Post public question");
    expect(screen.getByRole("button", { name: "− Hide details" })).toBeTruthy();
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
