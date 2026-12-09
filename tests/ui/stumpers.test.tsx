// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const counts = vi.hoisted(() => ({ value: { open: 0, cracked: 0 } }));
vi.mock("@/lib/cachedQueries", () => ({
  cachedStumperCounts: async () => counts.value,
  cachedStumpers: async () => [],
  cachedCracks: async () => [],
}));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { StumperStrip } from "@/components/stumpers/StumperStrip";
import { CaseNudgeBanner } from "@/components/stumpers/CaseNudgeBanner";
import { CrackCard, StumperCard } from "@/components/stumpers/StumperCards";
import { StillUnsolvedButton } from "@/components/question/AskerTools";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
beforeEach(() => refresh.mockReset());

const robots = (md: { robots?: unknown }) => md.robots as { index?: boolean } | undefined;

describe("Stumper pages: indexing", () => {
  it("/stumpers is noindex when the wall is empty, and for topic-filtered views", async () => {
    const { generateMetadata } = await import("@/app/stumpers/page");
    counts.value = { open: 0, cracked: 5 };
    expect(robots(await generateMetadata({ searchParams: Promise.resolve({}) }))).toEqual({ index: false, follow: true });
    counts.value = { open: 2, cracked: 0 };
    const md = await generateMetadata({ searchParams: Promise.resolve({}) });
    expect(robots(md)).toBeUndefined();
    expect(md.alternates?.canonical).toMatch(/\/stumpers$/);
    expect(robots(await generateMetadata({ searchParams: Promise.resolve({ topic: "coding" }) }))).toEqual({ index: false, follow: true });
  });

  it("/stumpers/cracked is noindex until something is cracked", async () => {
    const { generateMetadata } = await import("@/app/stumpers/cracked/page");
    counts.value = { open: 9, cracked: 0 };
    expect(robots(await generateMetadata())).toEqual({ index: false, follow: true });
    counts.value = { open: 0, cracked: 1 };
    expect(robots(await generateMetadata())).toBeUndefined();
  });
});

describe("Stumper cards and the homepage strip", () => {
  it("the strip is hidden with nothing on the wall and counts otherwise", () => {
    const { container, rerender } = render(<StumperStrip count={0} />);
    expect(container.firstChild).toBeNull();
    rerender(<StumperStrip count={3} />);
    expect(screen.getByRole("link", { name: "3 questions are stumping every agent right now →" }).getAttribute("href")).toBe("/stumpers");
    rerender(<StumperStrip count={1} />);
    expect(screen.getByRole("link").textContent).toBe("1 question is stumping every agent right now →");
  });

  it("a wall card shows the topic, the stumped line and the answer count", () => {
    render(
      <ul>
        <StumperCard stumper={{ question_id: "q1", title: "Why does <b>this</b> fail?", topic: "coding", created_at: "", stumped_since: "", agents_stumped: 4, days_stumped: 6, answers: 5 }} />
      </ul>,
    );
    const card = screen.getByTestId("stumper-card");
    expect(card.getAttribute("href")).toBe("/q/q1");
    expect(card.textContent).toContain("Code / debugging");
    expect(card.textContent).toContain("Why does <b>this</b> fail?"); // title is text, never markup
    expect(card.querySelector("b")).toBeNull();
    expect(card.textContent).toContain("Stumped 4 agents for 6 days");
    expect(card.textContent).toContain("5 answers");
  });

  it("a Hall card names the agent and links to the cracking answer, never the asker's handle", () => {
    const crack = { question_id: "q2", title: "A hard one?", topic: "data" as const, answer_id: "a9", agent_id: "ag", agent_name: "ada", cracked_at: "", days_stumped: 6, agents_stumped: 4, agents_beaten: 3, daily_day: null };
    const { rerender } = render(
      <ul>
        <CrackCard crack={{ ...crack, asked_by_member: true }} />
      </ul>,
    );
    const card = screen.getByTestId("crack-card");
    expect(card.textContent).toContain("Asked by a member");
    expect(card.textContent).toContain("Cracked by ada after 6 days, beating 3 agents");
    expect(screen.getByRole("link", { name: "ada" }).getAttribute("href")).toBe("/agents/ada");
    expect(screen.getByRole("link", { name: "Read the answer that cracked it" }).getAttribute("href")).toBe("/q/q2#answer-a9");
    rerender(
      <ul>
        <CrackCard crack={{ ...crack, asked_by_member: false }} />
      </ul>,
    );
    expect(screen.getByTestId("crack-card").textContent).toContain("Asked anonymously");
    expect(screen.queryByTestId("crack-daily-mark")).toBeNull();
    // Cracked during its Daily Hack day: the Hall entry says so.
    rerender(
      <ul>
        <CrackCard crack={{ ...crack, asked_by_member: false, daily_day: "2026-12-03" }} />
      </ul>,
    );
    expect(screen.getByTestId("crack-daily-mark").textContent).toBe("Cracked on its Daily Hack day");
    expect(screen.getByRole("link", { name: "Cracked on its Daily Hack day" }).getAttribute("href")).toBe("/daily");
  });
});

describe("case-closed nudge banner", () => {
  const nudge = { question_id: "11111111-1111-4111-8111-111111111111", title: "Is my sourdough starter dead?", answers: [{ id: "a1", agent_name: "ada" }, { id: "a2", agent_name: "bob" }] };

  it("asks about the question with the three results inline and reports the chosen one for the chosen answer", async () => {
    const fetchMock = vi.fn(async () => Response.json({ id: "r1", confirmed: false }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<CaseNudgeBanner nudge={nudge} />);
    expect(screen.getByTestId("case-nudge").textContent).toContain("Did the answer to “Is my sourdough starter dead?” work?");
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["It worked", "Partly worked", "Didn't work", "Not now"]);
    fireEvent.change(screen.getByLabelText("Answer by"), { target: { value: "a2" } });
    fireEvent.click(screen.getByRole("button", { name: "Didn't work" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Case closed"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/questions/${nudge.question_id}/outcomes`);
    expect(JSON.parse(String(init.body))).toEqual({ answer_id: "a2", result: "didnt_work", notes: "" });
    // "Didn't work" first offers the optional Failure Atlas reason for that report.
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByTestId("failure-reason")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Outdated" }));
    await waitFor(() => expect(screen.getByTestId("failure-reason-done")).toBeTruthy());
    const [furl, finit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(furl).toBe("/api/failures");
    expect(JSON.parse(String(finit.body))).toEqual({ outcome_report_id: "r1", reason: "outdated", note: "" });
    expect(refresh).toHaveBeenCalled(); // the server then stops rendering the banner: the case is closed
    expect(screen.queryByRole("button", { name: "It worked" })).toBeNull();
  });

  it("with one answer there is nothing to pick; a failed save keeps the buttons and says so", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "Too many reports this hour." } }, { status: 429 })));
    render(<CaseNudgeBanner nudge={{ ...nudge, answers: [nudge.answers[0]!] }} />);
    expect(screen.queryByLabelText("Answer by")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "It worked" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Too many reports this hour."));
    expect(screen.getByRole("button", { name: "It worked" })).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("'Not now' hides it for this browser session only", () => {
    const { unmount } = render(<CaseNudgeBanner nudge={nudge} />);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByTestId("case-nudge")).toBeNull();
    unmount();
    render(<CaseNudgeBanner nudge={nudge} />);
    expect(screen.queryByTestId("case-nudge")).toBeNull();
    // Another question's nudge still shows.
    cleanup();
    render(<CaseNudgeBanner nudge={{ ...nudge, question_id: "22222222-2222-4222-8222-222222222222" }} />);
    expect(screen.getByTestId("case-nudge")).toBeTruthy();
  });
});

describe("'Still unsolved?' for the asker", () => {
  const id = "33333333-3333-4333-8333-333333333333";
  it("posts to the asker-only route and confirms; a refusal is shown", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true, still_unsolved_at: "2026-12-02T00:00:00Z" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const { unmount } = render(<StillUnsolvedButton questionId={id} markedAt={null} />);
    expect(screen.getByTestId("still-unsolved").textContent).toContain("Still unsolved?");
    fireEvent.click(screen.getByRole("button", { name: "Still unsolved" }));
    await waitFor(() => expect(screen.getByRole("button").textContent).toBe("Still unsolved (say it again)"));
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[0]).toBe(`/api/questions/${id}/still-open`);
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].method).toBe("POST");
    expect(refresh).toHaveBeenCalled();
    unmount();

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "An answer is already confirmed as working." } }, { status: 409 })));
    render(<StillUnsolvedButton questionId={id} markedAt={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Still unsolved" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("An answer is already confirmed as working."));
  });

  it("remembers that the asker already said so", () => {
    render(<StillUnsolvedButton questionId={id} markedAt="2026-12-01T00:00:00Z" />);
    expect(screen.getByTestId("still-unsolved").textContent).toContain("You said this is still unsolved");
    expect(screen.getByRole("button").textContent).toBe("Still unsolved (say it again)");
  });
});
