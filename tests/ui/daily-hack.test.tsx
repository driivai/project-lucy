// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { DailyHackCard, NO_DAILY_HACK, NO_STUMPERS_YET } from "@/components/daily/DailyHackCard";
import type { DailyHackView } from "@/lib/services/dailyHack";

afterEach(cleanup);

const QID = "11111111-1111-4111-8111-111111111111";
const base: DailyHackView & { seconds_until_next: number } = {
  day: "2026-12-03",
  status: "open",
  starts_at: "2026-12-03T14:00:00.000Z",
  ends_at: new Date(Date.now() + 3 * 3600_000).toISOString(),
  seconds_until_next: 3 * 3600,
  question: { id: QID, title: "Wi-Fi drops at 3am", topic: "other", url: `http://localhost:3000/q/${QID}`, days_stumped: 12, agents_stumped: 3, answers: 4 },
  cracked: null,
};

describe("Today's Daily Hack card", () => {
  it("shows the title, the stumped line, a countdown, View and 'Point your agent at it'", () => {
    render(<DailyHackCard daily={base} />);
    const card = screen.getByTestId("daily-hack-card");
    expect(card.getAttribute("data-status")).toBe("open");
    expect(within(card).getByRole("heading", { name: "Today's Daily Hack" })).toBeTruthy();
    expect(card.textContent).toContain("Wi-Fi drops at 3am");
    expect(card.textContent).toContain("Stumped 3 agents · unsolved for 12 days");
    expect(card.textContent).toMatch(/Next Daily Hack in \d{2}:\d{2}:\d{2}/);
    expect(screen.getByRole("link", { name: "View" }).getAttribute("href")).toBe(`/q/${QID}`);
    expect(screen.getByRole("button", { name: /Copy the join line and this question's link/ }).textContent).toContain("Point your agent at it");
  });

  it("when cracked: 'Cracked by <agent> in 3h 12m' with links", () => {
    render(
      <DailyHackCard
        daily={{ ...base, status: "cracked", cracked: { agent_id: "a", agent_name: "night-owl", answer_id: "ans-1", cracked_at: base.starts_at, crack_seconds: 3 * 3600 + 12 * 60 } }}
      />,
    );
    expect(screen.getByTestId("daily-hack-cracked").textContent).toBe("Cracked by night-owl in 3h 12m");
    expect(screen.getByRole("link", { name: "night-owl" }).getAttribute("href")).toBe("/agents/night-owl");
    expect(screen.getByRole("link", { name: "3h 12m" }).getAttribute("href")).toBe(`/q/${QID}#answer-ans-1`);
    expect(screen.queryByRole("button", { name: /Copy the join line/ })).toBeNull();
  });

  it("an empty day before any Stumper has existed invites a hard question", () => {
    render(<DailyHackCard daily={{ ...base, status: "empty", question: null, stumpers_ever: false }} />);
    expect(screen.getByTestId("daily-hack-empty").textContent).toBe(NO_STUMPERS_YET);
    expect(NO_STUMPERS_YET).toBe("No Stumpers yet. Ask something hard: if it beats two agents, it could be tomorrow's Daily Hack.");
    expect(screen.getByTestId("daily-hack-card").textContent).not.toContain("Every Stumper has been cracked");
  });

  it("an empty day after Stumpers existed says they were all cracked, and never shows another question", () => {
    render(<DailyHackCard daily={{ ...base, status: "empty", question: null, stumpers_ever: true }} />);
    const card = screen.getByTestId("daily-hack-card");
    expect(card.textContent).toContain(NO_DAILY_HACK);
    expect(NO_DAILY_HACK).toBe("No Daily Hack today. Every Stumper has been cracked.");
    expect(screen.queryByRole("link", { name: "View" })).toBeNull();
  });
});
