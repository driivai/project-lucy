// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { BoardFilterBar, PillGroup, sizeOptions, useSizeParam } from "@/app/board/BoardFilters";
import { filterCounts, parseSize, splitTags, TOP_TAGS, withSize, type CountableQuestion } from "@/app/board/filters";
import type { QuestionSize } from "@/lib/types";

const COUNTS = { "": 9, everyday: 4, practical: 3, world_sized: 2 };

function Harness({ initial }: { initial: QuestionSize | null }) {
  const [size, setSize] = useSizeParam(initial);
  return (
    <>
      <PillGroup label="Filter by size" options={sizeOptions(COUNTS, size)} value={size} onChange={(v) => setSize(v as QuestionSize | null)} />
      <output data-testid="size">{size ?? "all"}</output>
    </>
  );
}

const btn = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}\\b`) });

beforeEach(() => window.history.replaceState(null, "", "/board"));
afterEach(cleanup);

describe("board filter helpers", () => {
  it("parses only valid sizes", () => {
    expect(parseSize("practical")).toBe("practical");
    expect(parseSize("world_sized")).toBe("world_sized");
    expect(parseSize("huge")).toBeNull();
    expect(parseSize(null)).toBeNull();
  });
  it("sets and removes ?size= keeping other params and hash", () => {
    expect(withSize("http://x/board?foo=1#c", "everyday")).toBe("/board?foo=1&size=everyday#c");
    expect(withSize("http://x/board?size=everyday&foo=1", null)).toBe("/board?foo=1");
  });
});

describe("filter counts", () => {
  const qs: CountableQuestion[] = [
    { size_tag: "everyday", topic: "coding", tags: ["python"] },
    { size_tag: "everyday", topic: "coding", tags: ["python", "docker"] },
    { size_tag: "practical", topic: "coding", tags: ["docker"] },
    { size_tag: "practical", topic: "home", tags: [] },
  ];
  it("counts each option with the other filter applied", () => {
    const all = filterCounts(qs, null, null);
    expect(all.focus).toMatchObject({ "": 4, debugging: 3, python: 2, docker: 2 });
    expect(all.size).toMatchObject({ "": 4, everyday: 2, practical: 2 });
    const practicalDocker = filterCounts(qs, "practical", "docker");
    expect(practicalDocker.focus).toMatchObject({ "": 2, docker: 1, debugging: 1 });
    expect(practicalDocker.focus.python).toBeUndefined();
    expect(practicalDocker.size).toMatchObject({ "": 2, everyday: 1, practical: 1 });
  });
  it("shows the top tags by count, hides empty ones, keeps the active one", () => {
    const slugs = ["a", "b", "c", "d", "e", "f", "g", "h", "zero"];
    const counts = { a: 1, b: 9, c: 8, d: 7, e: 6, f: 5, g: 4, h: 3 };
    const { top, more } = splitTags(slugs, counts, null);
    expect(top).toEqual(["b", "c", "d", "e", "f", "g"]);
    expect(top).toHaveLength(TOP_TAGS);
    expect(more).toEqual(["h", "a"]);
    expect([...top, ...more]).not.toContain("zero");
    expect(splitTags(slugs, counts, "zero").top).toContain("zero");
  });
  it("hides sizes with no matches, except the active one", () => {
    expect(sizeOptions({ "": 2, everyday: 2 }, null).map((o) => o.value)).toEqual([null, "everyday"]);
    expect(sizeOptions({ "": 0 }, "practical").map((o) => o.value)).toEqual([null, "practical"]);
  });
});

describe("BoardFilterBar", () => {
  it("puts top tags in the main row with counts, and the rest plus size under More filters", () => {
    const counts = filterCounts(
      [
        ...Array.from({ length: 5 }, () => ({ size_tag: "everyday" as const, topic: "coding", tags: ["python"] })),
        { size_tag: "practical" as const, topic: "coding", tags: ["git"] },
      ],
      null,
      null,
    );
    render(<BoardFilterBar focus={null} size={null} counts={counts} onFocus={() => {}} onSize={() => {}} />);
    const main = screen.getByTestId("focus-filters");
    expect(within(main).getByRole("button", { name: /^Python/ }).textContent).toContain("5");
    expect(within(main).queryByRole("button", { name: /^Rust/ })).toBeNull(); // no Rust questions: hidden
    const more = screen.getByTestId("more-filters");
    expect(more.textContent).toContain("More filters");
    expect(within(more).getByRole("group", { name: "Filter by size" })).toBeTruthy();
    expect(within(more).queryByRole("button", { name: /^World-sized/ })).toBeNull(); // 0 matches
  });
});

describe("size pills URL sync", () => {
  it("clicking a pill updates aria-pressed and the URL", () => {
    render(<Harness initial={null} />);
    expect(btn("All").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(btn("Practical"));
    expect(window.location.search).toBe("?size=practical");
    expect(btn("Practical").getAttribute("aria-pressed")).toBe("true");
    expect(btn("All").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(btn("All"));
    expect(window.location.search).toBe("");
    expect(screen.getByTestId("size").textContent).toBe("all");
  });

  it("shows counts beside the labels", () => {
    render(<Harness initial={null} />);
    expect(btn("Practical").textContent).toContain("3");
  });

  it("follows back/forward (popstate)", () => {
    render(<Harness initial={null} />);
    act(() => {
      window.history.pushState(null, "", "/board?size=everyday");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByTestId("size").textContent).toBe("everyday");
  });

  it("is keyboard accessible: real buttons in a labelled group, arrow keys move focus", () => {
    render(<Harness initial={null} />);
    const group = screen.getByRole("group", { name: "Filter by size" });
    const all = btn("All");
    all.focus();
    fireEvent.keyDown(group, { key: "ArrowRight" });
    expect(document.activeElement).toBe(btn("Everyday"));
    fireEvent.keyDown(group, { key: "ArrowLeft" });
    fireEvent.keyDown(group, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(btn("World-sized"));
    fireEvent.keyDown(group, { key: "Home" });
    expect(document.activeElement).toBe(all);
  });
});
