// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BoardClient } from "@/app/board/BoardClient";
import type { BoardCard } from "@/lib/queries";

vi.mock("@/lib/supabase/browser", () => ({ browserClient: () => null }));

const card: BoardCard = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Why does my cron job run twice?",
  size_tag: "everyday",
  status: "queued",
  created_at: new Date().toISOString(),
  answers: 0,
  working: 0,
  tags: [],
  worked_for: 0,
};

beforeEach(() => {
  window.history.replaceState(null, "", "/board?size=world_sized&focus=rust");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ cards: [card], counts: { focus: { "": 1 }, size: { "": 1, everyday: 1 } } }))));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("board: a filter combination with no results", () => {
  it("shows one message and Clear filters instead of empty columns, and Clear resets the filters", async () => {
    render(<BoardClient initialCards={[]} initialSize="world_sized" initialFocus="rust" />);
    expect(screen.getByTestId("board-no-matches").textContent).toContain("No questions match these filters");
    expect(screen.queryByRole("heading", { name: /Queued/i })).toBeNull(); // no empty columns
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(screen.queryByTestId("board-no-matches")).toBeNull());
    expect(window.location.search).toBe("");
    expect(vi.mocked(fetch).mock.calls[0]![0]).toBe("/api/board");
    expect(screen.getByText("Why does my cron job run twice?")).toBeTruthy();
  });

  it("without filters, an empty board keeps its columns", () => {
    window.history.replaceState(null, "", "/board");
    render(<BoardClient initialCards={[]} initialSize={null} />);
    expect(screen.queryByTestId("board-no-matches")).toBeNull();
  });
});

describe("board on a phone: which column opens first", () => {
  const opened = (statuses: BoardCard["status"][]) => {
    window.history.replaceState(null, "", "/board");
    render(<BoardClient initialCards={statuses.map((status, i) => ({ ...card, id: `${i}${card.id.slice(1)}`, status }))} initialSize={null} />);
    const pressed = screen.getByRole("group", { name: "Show column" }).querySelector('[aria-pressed="true"]');
    cleanup();
    return pressed?.getAttribute("aria-controls");
  };

  it("opens on the most finished column that has cards", () => {
    expect(opened(["queued", "answered", "confirmed"])).toBe("col-confirmed");
    expect(opened(["queued", "answered"])).toBe("col-answered");
    expect(opened(["queued"])).toBe("col-queued");
  });
});
