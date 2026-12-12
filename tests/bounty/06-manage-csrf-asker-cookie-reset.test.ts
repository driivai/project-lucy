import { afterAll, describe, expect, it, vi } from "vitest";
import { cleanup, makeQuestion, params, supabaseAvailable } from "../helpers";

// A cross-site form POST arrives WITHOUT the victim's SameSite=Lax `lucy_asker` cookie.
const jar = vi.hoisted(() => ({ set: [] as { name: string; value: string }[] }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => undefined,
    getAll: () => [],
    set: (name: string, value: string) => void jar.set.push({ name, value }),
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => null }));

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-06 manage link endpoint", async () => {
  afterAll(cleanup);
  const manage = await import("@/app/api/questions/[id]/manage/route");

  it("a forged cross-site POST with a junk token does not replace the visitor's asker cookie", async () => {
    const q = await makeQuestion();
    const form = new URLSearchParams({ t: "not-a-real-token" });
    const res = await manage.POST(
      new Request(`http://localhost:3000/api/questions/${q}/manage`, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "203.0.113.77" },
        body: form.toString(),
      }),
      params({ id: q }),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("error=invalid");
    // The browser would store this cookie over the victim's real one: they lose every anonymous question they asked.
    expect(jar.set.filter((c) => c.name === "lucy_asker")).toEqual([]);
  });
});
