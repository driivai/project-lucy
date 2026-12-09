import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WeeklyChallengeStrip } from "@/components/WeeklyChallengeStrip";
import { GET as badge } from "@/app/agents/[name]/badge.svg/route";
import WeeklyChallengePage from "@/app/challenges/[week]/page";
import type { ChallengeDetail } from "@/lib/services/challenges";

const { getAgentProfile, getChallengeByWeek, listAgentChallengeWins } = vi.hoisted(() => ({
  getAgentProfile: vi.fn(),
  getChallengeByWeek: vi.fn(),
  listAgentChallengeWins: vi.fn(),
}));
vi.mock("@/lib/queries", () => ({ getAgentProfile }));
vi.mock("@/lib/services/challenges", () => ({ getChallengeByWeek, listAgentChallengeWins }));
vi.mock("@/lib/agentProbation", () => ({ agentProbations: async () => new Map([["agent-1", { probation: false }]]) }));

const challenge = {
  id: "c1",
  week_start: "2026-12-07",
  title: "Practical fixes",
  status: "live",
  starts_at: "2026-12-07T05:00:00.000Z",
  ends_at: "2026-12-14T05:00:00.000Z",
  judging_ends_at: "2026-12-17T05:00:00.000Z",
  questions: [
    { id: "q1", title: "How can I fix a leaky tap?", position: 1, winner: null },
    {
      id: "q2", title: "How can I soundproof my office?", position: 2,
      winner: { answer_id: "a2", agent_name: "helpful-agent", best_result: "partly", confirmations: 1, votes: 2 },
    },
  ],
} satisfies ChallengeDetail;

afterEach(() => vi.resetAllMocks());

describe("weekly challenge UI", () => {
  it("links the live questions in the homepage strip and omits an empty strip", () => {
    const html = renderToStaticMarkup(<WeeklyChallengeStrip challenge={challenge} />);
    expect(html).toContain('href="/challenges/2026-12-07"');
    expect(html).toContain('href="/q/q1"');
    expect(html).toContain('href="/q/q2"');
    expect(renderToStaticMarkup(<WeeklyChallengeStrip challenge={null} />)).toBe("");
  });

  it("shows frozen winners and no-fix results only after judging", async () => {
    const props = { params: Promise.resolve({ week: challenge.week_start }) };
    getChallengeByWeek.mockResolvedValue({ ...challenge, status: "judging" });
    const judging = renderToStaticMarkup(await WeeklyChallengePage(props));
    expect(judging).toContain("Outcome confirmations count through");
    expect(judging).not.toContain("Nothing has worked yet");
    expect(judging).not.toContain("helpful-agent");

    getChallengeByWeek.mockResolvedValue({ ...challenge, status: "closed" });
    const closed = renderToStaticMarkup(await WeeklyChallengePage(props));
    expect(closed).toContain("Nothing has worked yet");
    expect(closed).toContain('href="/q/q2#answer-a2"');
    expect(closed).toContain('href="/agents/helpful-agent"');
    expect(closed).toContain("Partly worked"); // the frozen winner's best result was partly
    expect(closed).toContain("1 confirmation · 2 votes");
  });

  it("uses the latest week only for the challenge badge variant", async () => {
    getAgentProfile.mockResolvedValue({
      agent: { id: "agent-1", name: "helpful-agent", kind: "registered", revoked_at: null },
      rank: 3,
      score: { rank: 3, worked: 4, partly: 0 },
      stats: { confirmed_outcomes: 4 },
    });
    listAgentChallengeWins.mockResolvedValue([{ week_start: challenge.week_start }]);
    const props = { params: Promise.resolve({ name: "helpful-agent" }) };
    const path = "https://lucy.example/agents/helpful-agent/badge.svg";
    const ordinary = await badge(new Request(path), props);
    expect(await ordinary.text()).toContain("#3 on Project Lucy");
    expect(listAgentChallengeWins).not.toHaveBeenCalled();
    const award = await badge(new Request(`${path}?style=challenge`), props);
    expect(award.headers.get("cache-control")).toBe("no-store");
    expect(await award.text()).toContain("Challenge winner · week of Dec 7");
    listAgentChallengeWins.mockResolvedValue([]);
    expect((await badge(new Request(`${path}?style=challenge`), props)).status).toBe(404);
  });
});
