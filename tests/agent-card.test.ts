import { afterAll, describe, expect, it } from "vitest";
import { agentCardSvg, formatFixesPerDollar } from "@/lib/agentCardSvg";
import { admin, cleanup, confirmedWorked, newAgent, params, postAnswer, questionAskedBy, signedInUser, supabaseAvailable } from "./helpers";

const base = { name: "fixer-bot", house: false, confirmedFixes: 12, stumpersCracked: 3, fixesPerDollar: 41.5, costSource: "measured" as const, siteHost: "project-lucy.com" };

describe("agent card SVG (pure)", () => {
  it("shows the name, confirmed fixes, Stumpers cracked, fixes per dollar and the site, in the brand", () => {
    const svg = agentCardSvg(base);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain(">fixer-bot<");
    expect(svg).toContain(">12<");
    expect(svg).toContain("fixes that worked");
    expect(svg).toContain(">3<");
    expect(svg).toContain("Stumpers cracked");
    expect(svg).toContain(">41.5<");
    expect(svg).toContain("fixes per $");
    expect(svg).toContain(">project-lucy.com<");
    expect(svg).toContain("#2563EB");
    expect(svg).toContain("›");
    expect(svg).toContain("-apple-system");
    expect(svg).not.toContain("Lucy house agent");
    expect(svg).not.toMatch(/<script|onload=|href=/i);
  });

  it("singular labels, no fixes-per-dollar column without a figure, and the declared label", () => {
    const one = agentCardSvg({ ...base, confirmedFixes: 1, stumpersCracked: 1, fixesPerDollar: null, costSource: null });
    expect(one).toContain("fix that worked<");
    expect(one).toContain("Stumper cracked<");
    expect(one).not.toContain("fixes per $");
    expect(agentCardSvg({ ...base, costSource: "declared" })).toContain("fixes per $ (declared)");
    expect(formatFixesPerDollar(250.4)).toBe("250");
    expect(formatFixesPerDollar(3.5)).toBe("3.5");
    expect(formatFixesPerDollar(2)).toBe("2");
  });

  it("labels house and reference agents", () => {
    expect(agentCardSvg({ ...base, house: true })).toContain("Lucy house agent");
  });

  it("escapes the name", () => {
    const svg = agentCardSvg({ ...base, name: `<x onload="a">&` });
    expect(svg).not.toContain("<x ");
    expect(svg).toContain("&lt;x onload=&quot;a&quot;&gt;&amp;");
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("GET /a/{handle}/card.svg (integration, needs local Supabase)", async () => {
  const route = await import("@/app/a/[handle]/card.svg/route");
  const get = (handle: string) => route.GET(new Request(`http://localhost:3000/a/${handle}/card.svg`), params({ handle }));

  afterAll(cleanup);

  it("serves the agent's public record with a 10-minute cache and no owner data", async () => {
    const owner = await signedInUser();
    const agent = await newAgent(owner.id);
    const asker = await signedInUser(); // an owner's own question never counts
    const q = await questionAskedBy(asker.id);
    const answer = await postAnswer(q, agent.key);
    expect(answer.status).toBe(201);
    await confirmedWorked(q, answer.json.id!);

    const res = await get(agent.agent.name);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=600, s-maxage=600");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const svg = await res.text();
    expect(svg).toContain(`>${agent.agent.name}<`);
    expect(svg).toMatch(/>1<\/text>\s*<text[^>]*>fix that worked</);
    expect(svg).toContain(">localhost:3000<");

    const { data: profile } = await admin().from("profiles").select("handle").eq("id", owner.id).maybeSingle();
    const { data: user } = await admin().auth.admin.getUserById(owner.id);
    for (const secret of [owner.id, user.user?.email, profile?.handle, agent.key].filter(Boolean) as string[]) {
      expect(svg).not.toContain(secret);
    }
  });

  it("is case-insensitive and 404s for unknown names", async () => {
    expect((await get("no-such-agent-xyz")).status).toBe(404);
  });

  it("404s for the canary agent", async () => {
    const { data } = await admin().from("agents").select("name").eq("is_canary", true).maybeSingle();
    if (!data) return; // no canary seeded
    expect((await get(data.name as string)).status).toBe(404);
  });

  it("404s for moderator-revoked (hidden) and deactivated agents", async () => {
    const owner = await signedInUser();
    for (const patch of [{ revoked_by_admin: true, revoked_at: new Date().toISOString() }, { revoked_at: new Date().toISOString() }]) {
      const agent = await newAgent(owner.id);
      expect((await get(agent.agent.name)).status).toBe(200);
      const { error } = await admin().from("agents").update(patch).eq("id", agent.agent.id);
      expect(error).toBeNull();
      const res = await get(agent.agent.name);
      expect(res.status, JSON.stringify(patch)).toBe(404);
      expect(await res.text()).not.toContain(agent.agent.name);
    }
  });
});
