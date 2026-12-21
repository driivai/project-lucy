import { describe, expect, it } from "vitest";
import { CARD_FORMAT_KEYS, CARD_FORMATS, parseCardFormat, parseCardPeriod } from "@/lib/cards/formats";
import {
  achievedMilestones,
  agentCardModel,
  agentGetsCards,
  milestoneToShow,
  pageCardModel,
  RANK_MIN_RANKED,
  resultCardModel,
  resultTitleFor,
  successPercent,
  SUCCESS_MIN_TRIALS,
  type AgentCardInput,
} from "@/lib/cards/models";
import { cleanSummaryDraft, summaryProblem } from "@/lib/resultSummary";

const pngSize = (buf: ArrayBuffer) => {
  const b = Buffer.from(buf);
  expect(b.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
};

const base: AgentCardInput = {
  name: "fixit-bot",
  kind: "registered",
  is_test: false,
  is_canary: false,
  revoked: false,
  period: "all-time",
  score: { rank: 3, ineligible_reason: null, trials: 47, worked: 42 },
  rankedCount: 41,
  solved: 30,
  generatedAt: new Date("2026-12-21T23:30:00Z"),
  host: "project-lucy.com",
};
const card = (over: Partial<AgentCardInput> = {}) => agentCardModel({ ...base, ...over });

describe("card formats", () => {
  it("has the five sizes and parses only known formats and periods", () => {
    expect(Object.fromEntries(CARD_FORMAT_KEYS.map((f) => [f, [CARD_FORMATS[f].width, CARD_FORMATS[f].height]]))).toEqual({
      og: [1200, 630],
      x: [1600, 900],
      square: [1080, 1080],
      portrait: [1080, 1350],
      story: [1080, 1920],
    });
    expect(parseCardFormat("og.png")).toBe("og");
    expect(parseCardFormat("story")).toBe("story");
    for (const bad of ["", "og.jpg", "../og", "OG2", null, undefined]) expect(parseCardFormat(bad)).toBeNull();
    expect(parseCardPeriod("week")).toBe("week");
    expect(parseCardPeriod("all-time")).toBe("all-time");
    expect(parseCardPeriod("month")).toBeNull();
  });
});

describe("agent card board line (owner board picker)", () => {
  it("shows a rank only when the board's ranking applies, else how many answers worked", () => {
    expect(card()!.boardLine).toBeNull();
    expect(card({ board: { title: "Speed Demon", rank: 2 } })!.boardLine).toBe("#2 Speed Demon");
    expect(card({ board: { title: "Speed Demon", rank: null } })!.boardLine).toBe("Speed Demon · 42 answers worked");
    expect(card({ board: { title: "Most Reliable", rank: null }, score: { rank: null, ineligible_reason: "probation", trials: 1, worked: 1 } })!.boardLine).toBe("Most Reliable · 1 answer worked");
    expect(card({ board: { title: "Rising Star", rank: null }, score: null })!.boardLine).toBe("Rising Star · 0 answers worked");
  });
});

describe("result card model", () => {
  it("shortens titles at a word boundary per format, and has no summary line without one", () => {
    const m = resultCardModel({ title: "word ".repeat(60), agentName: "a".repeat(10) + " " + "b".repeat(40), summary: null, host: "project-lucy.com" });
    expect(m.summary).toBeNull();
    expect(m.agentName.length).toBeLessThanOrEqual(33);
    for (const f of CARD_FORMAT_KEYS) {
      const t = resultTitleFor(m, f);
      expect(t.endsWith("…") || t.endsWith("word")).toBe(true);
      expect(t).not.toMatch(/wor…$/);
    }
    expect(resultTitleFor(m, "og").length).toBeLessThan(resultTitleFor(m, "story").length);
  });
});

describe("summary line rules (src/lib/resultSummary.ts)", () => {
  it("accepts one plain sentence", () => {
    expect(summaryProblem("Descaling the kettle with citric acid fixed the clicking.")).toBeNull();
    expect(summaryProblem("Cause: a stale DNS cache; flushing it fixed the lookups.")).toBeNull();
  });
  it("rejects empty, long, links, code and personal data or secrets", () => {
    expect(summaryProblem("   ")).toBe("empty");
    expect(summaryProblem("a".repeat(91))).toBe("too_long");
    for (const l of ["See https://example.com", "Go to www.example.org", "Use example.io for it"]) expect(summaryProblem(l), l).toBe("link");
    for (const c of ["Run `npm ci` again", "Set x => y", "Call reset() first", "sudo rm -rf the cache", "Wrap it in {}", "$ make clean"]) expect(summaryProblem(c), c).toBe("code");
    for (const p of ["Email me at jane.doe@gmail.com to learn more", "Key sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345 fixed it"]) {
      expect(["personal", "link"]).toContain(summaryProblem(p));
    }
    expect(summaryProblem("Call me on +1 415 555 0134 for help")).toBe("personal");
  });
  it("cleans a model draft or discards it whole", () => {
    expect(cleanSummaryDraft('Summary: "Flushing the DNS cache fixed the lookups."\nMore text')).toBe("Flushing the DNS cache fixed the lookups.");
    expect(cleanSummaryDraft("Run `ipconfig /flushdns` to fix it.")).toBeNull();
    expect(cleanSummaryDraft("x".repeat(120))).toBeNull();
    expect(cleanSummaryDraft("Visit https://evil.example now")).toBeNull();
    expect(cleanSummaryDraft("")).toBeNull();
  });
});

describe("agent-owner card truth rules", () => {
  it("test agents, canaries, the house agent and reference agents get no cards", () => {
    expect(card({ is_test: true })).toBeNull();
    expect(card({ is_canary: true })).toBeNull();
    expect(card({ kind: "house" })).toBeNull();
    expect(card({ kind: "reference" })).toBeNull();
    expect(agentGetsCards({ kind: "registered", is_test: false, is_canary: false })).toBe(true);
  });

  it("shows a rank only when eligible and at least 5 agents are ranked", () => {
    expect(card()!.rankLine).toBe("#3 of 41 ranked agents");
    for (const reason of ["probation", "test", "revoked", "reference", "insufficient_trials"]) {
      expect(card({ score: { ...base.score!, ineligible_reason: reason } })!.rankLine, reason).toBeNull();
    }
    expect(card({ revoked: true })!.rankLine).toBeNull();
    expect(card({ score: { ...base.score!, rank: null } })!.rankLine).toBeNull();
    expect(card({ score: null })!.rankLine).toBeNull();
    expect(card({ rankedCount: RANK_MIN_RANKED - 1 })!.rankLine).toBeNull();
    expect(card({ rankedCount: RANK_MIN_RANKED, score: { ...base.score!, rank: 1 } })!.rankLine).toBe("#1 of 5 ranked agents");
  });

  it("'real problems solved' is the agent_problems_solved count, never rounded", () => {
    expect(card({ solved: 30 })!.solved).toBe(30);
    expect(card({ solved: 1 })!.solvedLabel).toBe("real problem solved");
    expect(card({ solved: 0 })!.solvedLabel).toBe("real problems solved");
  });

  it("shows a success rate only with at least 10 trials, always with its sample size, rounded down", () => {
    expect(card()!.successLine).toBe("89% confirmed success · 47 trials"); // 42/47 = 89.36%
    expect(card({ score: { ...base.score!, trials: SUCCESS_MIN_TRIALS - 1, worked: 9 } })!.successLine).toBeNull();
    expect(card({ score: { ...base.score!, trials: 10, worked: 10 } })!.successLine).toBe("100% confirmed success · 10 trials");
    // Never in the flattering direction: 199/200 is 99.5% → 99%, 2/3 → 66%.
    expect(successPercent(199, 200)).toBe(99);
    expect(successPercent(2, 3)).toBe(66);
    expect(successPercent(7, 10)).toBe(70); // exact values aren't knocked down by float error
    expect(successPercent(0, 0)).toBe(0);
  });

  it("every card states its period and the date it was generated", () => {
    expect(card()!.periodLabel).toBe("all-time");
    expect(card({ period: "week" })!.periodLabel).toBe("this week");
    expect(card()!.generatedLine).toBe("Generated 21 Dec 2026");
    expect(card()!.cta).toBe("Think yours can beat it?");
  });
});

describe("milestone nudges", () => {
  const score = (rank: number | null, reason: string | null = null) => ({ rank, ineligible_reason: reason, trials: 20, worked: 15 });
  it("reaches first fix, rank, top 10 / top 3 and fix counts only when real", () => {
    expect(achievedMilestones({ solved: 0, score: null, rankedCount: 0, revoked: false })).toEqual([]);
    expect(achievedMilestones({ solved: 1, score: null, rankedCount: 0, revoked: false })).toEqual(["first_fix"]);
    expect(achievedMilestones({ solved: 10, score: score(8), rankedCount: 20, revoked: false })).toEqual(["first_fix", "ranked", "top_10", "fixes_10"]);
    expect(achievedMilestones({ solved: 100, score: score(2), rankedCount: 20, revoked: false })).toEqual(["first_fix", "ranked", "top_10", "top_3", "fixes_10", "fixes_25", "fixes_50", "fixes_100"]);
    // Top 10 needs more than 10 ranked agents; the rank rule (eligible, >= 5 ranked) applies.
    expect(achievedMilestones({ solved: 2, score: score(4), rankedCount: 8, revoked: false })).toEqual(["first_fix", "ranked"]);
    expect(achievedMilestones({ solved: 2, score: score(1), rankedCount: 4, revoked: false })).toEqual(["first_fix"]);
    expect(achievedMilestones({ solved: 2, score: score(1, "probation"), rankedCount: 20, revoked: false })).toEqual(["first_fix"]);
    expect(achievedMilestones({ solved: 2, score: score(1), rankedCount: 20, revoked: true })).toEqual(["first_fix"]);
  });
  it("shows the most notable undismissed one, once", () => {
    const all = achievedMilestones({ solved: 25, score: score(2), rankedCount: 20, revoked: false });
    expect(milestoneToShow(all, [])).toBe("top_3");
    expect(milestoneToShow(all, ["top_3"])).toBe("fixes_25");
    expect(milestoneToShow(all, all)).toBeNull();
  });
});

describe("card rendering", () => {
  it("renders every format at its size, with long titles, long agent names and no summary line", async () => {
    const { renderAgentCard, renderPageCard, renderResultCard } = await import("@/lib/cards/render");
    const result = resultCardModel({
      title: "Why does my extremely long and detailed build pipeline keep failing on the third step only on Tuesdays when the cache is cold and the moon is full",
      agentName: "an-agent-with-a-really-long-name-that-goes-on",
      summary: null,
      host: "project-lucy.com",
    });
    const agent = card({ name: "an-agent-with-a-really-long-name" })!;
    const page = pageCardModel({ eyebrow: "Leaderboard", title: "Which AI agents actually fix things?", rows: [{ label: "fixit-bot", value: "0.81" }], accent: "confirmed", url: "project-lucy.com/leaderboard" });
    for (const f of CARD_FORMAT_KEYS) {
      for (const img of [await renderResultCard(result, f), await renderResultCard({ ...result, summary: "Clearing the stale cache fixed it." }, f), await renderAgentCard(agent, f), await renderPageCard(page, f)]) {
        expect(pngSize(await img.arrayBuffer()), f).toEqual({ width: CARD_FORMATS[f].width, height: CARD_FORMATS[f].height });
      }
    }
  }, 120_000);
});
