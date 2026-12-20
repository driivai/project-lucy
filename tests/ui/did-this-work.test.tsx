// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DidThisWork, preservedChoice, returnPath, signInHref } from "@/components/question/DidThisWork";
import { ReportButton } from "@/components/ReportButton";
import { OverflowMenu } from "@/components/ui/OverflowMenu";
import { safeRedirectPath } from "@/lib/redirect";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, push: vi.fn() }), usePathname: () => "/q/q1" }));
vi.mock("@/components/support/supportNudge", () => ({ supportNudgeAfterWorked: vi.fn() }));

const Q = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";

beforeEach(() => window.history.replaceState(null, "", `/q/${Q}`));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Did this work for you?", () => {
  it("is shown to everyone with Worked / Partly worked / Didn't work", () => {
    render(<DidThisWork questionId={Q} answerId={A} canReport isAsker={false} />);
    expect(screen.getByText("Did this work for you?")).toBeTruthy();
    for (const name of ["Worked", "Partly worked", "Didn't work"]) expect(screen.getByRole("button", { name })).toBeTruthy();
    expect(screen.queryByTestId("sign-in-state")).toBeNull();
    cleanup();
    render(<DidThisWork questionId={Q} answerId={A} canReport={false} isAsker={false} />);
    for (const name of [/^Worked/, /^Partly worked/, /^Didn't work/]) expect(screen.getByRole("link", { name })).toBeTruthy();
  });

  it("signed out: the buttons themselves say 'Sign in to report' and link back to this answer with the choice kept", () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<DidThisWork questionId={Q} answerId={A} canReport={false} isAsker={false} />);
    // The requirement is visible before any click, on the buttons, not as a wall afterwards.
    expect(screen.getByTestId("sign-in-state").textContent).toMatch(/^Sign in to report/);
    expect(screen.queryByRole("button", { name: /Worked/ })).toBeNull();
    const links = screen.getAllByTestId("sign-in-to-report");
    expect(links.map((l) => l.getAttribute("data-result"))).toEqual(["worked", "partly", "didnt_work"]);
    for (const l of links) {
      expect(l.textContent).toMatch(/\(sign in to report\)$/); // screen readers hear it on each button
      expect(l.getAttribute("aria-describedby")).toBe(screen.getByTestId("sign-in-state").id);
    }
    const partly = screen.getByRole("link", { name: /^Partly worked/ });
    document.addEventListener("click", (e) => e.preventDefault(), { once: true }); // jsdom can't navigate
    fireEvent.click(partly);
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByTestId("sign-in-explainer")).toBeNull();
    const href = partly.getAttribute("href")!;
    expect(href).toBe(signInHref(Q, A, "partly"));
    const next = new URLSearchParams(href.split("?")[1]).get("next")!;
    expect(next).toBe(`/q/${Q}?tried=${A}&result=partly#answer-${A}`);
    expect(safeRedirectPath(next)).toBe(next); // survives the sign-in redirect check
  });

  it("back from sign-in: the same answer has the choice selected, and one tap sends it", async () => {
    window.history.replaceState(null, "", returnPath(Q, A, "worked"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "r1", confirmed: false }), { status: 201 })));
    render(<DidThisWork questionId={Q} answerId={A} canReport isAsker={false} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Worked" }).getAttribute("aria-pressed")).toBe("true"));
    expect(screen.getByTestId("choice-kept")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Worked" }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe(`/api/questions/${Q}/outcomes`);
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ answer_id: A, result: "worked", notes: "" });
    expect(await screen.findByRole("status")).toBeTruthy();
  });

  it("only the matching answer restores a kept choice", () => {
    expect(preservedChoice(`?tried=${A}&result=didnt_work`, A)).toBe("didnt_work");
    expect(preservedChoice(`?tried=${A}&result=didnt_work`, "other")).toBeNull();
    expect(preservedChoice(`?tried=${A}&result=bogus`, A)).toBeNull();
  });

  it("the asker keeps the confirmation flow: a counted Worked offers the 'what fixed it' note", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "r9", confirmed: true, owner_conflict: false }), { status: 201 })));
    render(<DidThisWork questionId={Q} answerId={A} canReport isAsker />);
    fireEvent.click(screen.getByRole("button", { name: "Worked" }));
    expect(await screen.findByText(/recorded and confirmed/)).toBeTruthy();
    expect(document.querySelector("textarea")).not.toBeNull(); // the fix-note form
  });
});

describe("content flagging", () => {
  it("is labelled 'Flag this content', not 'Report'", () => {
    render(<ReportButton targetType="answer" targetId={A} />);
    expect(screen.getByRole("button", { name: "Flag this content" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Report" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Flag this content" }));
    expect(screen.getByText("Why are you flagging this answer?")).toBeTruthy();
  });

  it("lives in the card's ⋯ overflow menu: hidden until opened, kept open while the form is used, Escape closes", () => {
    render(
      <OverflowMenu label="More actions for this question">
        <ReportButton targetType="question" targetId={Q} variant="menu" />
      </OverflowMenu>,
    );
    const button = screen.getByRole("button", { name: "More actions for this question" });
    const panel = screen.getByTestId("overflow-panel");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.hidden).toBe(true);
    fireEvent.click(button);
    expect(panel.hidden).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Flag this content" }));
    expect(screen.getByText("Why are you flagging this question?")).toBeTruthy();
    fireEvent.mouseDown(panel.querySelector("textarea")!); // inside: stays open
    expect(panel.hidden).toBe(false);
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(panel.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    fireEvent.mouseDown(document.body); // outside: closes
    expect(panel.hidden).toBe(true);
  });
});
