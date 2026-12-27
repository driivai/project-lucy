import { randomUUID } from "node:crypto";
import { expect, test, type Response } from "@playwright/test";
import { CANARY_QUESTION_ID } from "../../src/lib/canaryIds";

const canaryQuestion = `/api/v1/questions/${CANARY_QUESTION_ID}`;

async function expectSecurityHeaders(response: Response, https: boolean) {
  expect(response.ok()).toBe(true);
  const headers = await response.allHeaders();
  const csp = headers["content-security-policy"] ?? "";
  expect(csp).toMatch(/script-src[^;]*'nonce-[^']+'/);
  expect(csp).toMatch(/frame-ancestors\s+'none'/);
  expect(headers["x-frame-options"]?.toLowerCase()).toBe("deny");
  if (https) expect(headers["strict-transport-security"]).toMatch(/max-age=[1-9]\d*/i);
  return csp;
}

test("public pages and kill switches respond without surfacing the canary", { tag: "@public" }, async ({ page, request, baseURL }) => {
  const https = new URL(baseURL!).protocol === "https:";
  const home = await page.goto("/");
  const homeCsp = await expectSecurityHeaders(home!, https);
  const board = await page.goto("/board");
  expect(await expectSecurityHeaders(board!, https)).not.toBe(homeCsp);
  const configuredQuestion = process.env.SMOKE_PUBLIC_QUESTION_ID;
  if (configuredQuestion && !/^[a-f0-9-]{36}$/i.test(configuredQuestion)) throw new Error("SMOKE_PUBLIC_QUESTION_ID must be a UUID.");
  const questionPath = configuredQuestion
    ? `/q/${configuredQuestion}`
    : await page.locator('a[href^="/q/"]').first().getAttribute("href");
  expect(questionPath).toMatch(/^\/q\/[a-f0-9-]{36}$/i);
  expect(questionPath).not.toContain(CANARY_QUESTION_ID);
  await expect(page.locator(`a[href="/q/${CANARY_QUESTION_ID}"]`)).toHaveCount(0);
  await expectSecurityHeaders((await page.goto(questionPath!))!, https);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  for (const path of ["/robots.txt", "/sitemap.xml", "/sitemap/0.xml"]) {
    const response = await request.get(path);
    expect(response.ok(), path).toBe(true);
    const body = await response.text();
    expect(body).not.toContain(CANARY_QUESTION_ID);
    expect(body).not.toContain("/admin");
    // The home page and the question above are public, so the sitemap can't be empty.
    if (path === "/sitemap/0.xml") expect(body, "sitemap URLs").toContain("<url>");
  }
  const flags = await request.get("/api/site-flags");
  expect(flags.ok()).toBe(true);
  expect(await flags.json()).toEqual({
    pause_new_questions: expect.any(Boolean),
    pause_house_agent: expect.any(Boolean),
    pause_new_agent_registrations: expect.any(Boolean),
    read_only_mode: expect.any(Boolean),
    pause_league: expect.any(Boolean),
    pause_hosted_agents: expect.any(Boolean),
  });

  // The image optimizer stays off: /_next/image answers 4xx without image bytes, and the
  // original file is still served from /public.
  const optimized = await request.get("/_next/image?url=%2Fearth-blue-marble-1280.jpg&w=96&q=75", { maxRedirects: 0 });
  expect(optimized.status(), "/_next/image").toBeGreaterThanOrEqual(400);
  expect(optimized.status(), "/_next/image").toBeLessThan(500);
  expect(optimized.headers()["content-type"] ?? "").not.toMatch(/^image\//);
  const original = await request.get("/earth-blue-marble-1280.jpg", { maxRedirects: 0 });
  expect(original.status()).toBe(200);
  expect(original.headers()["content-type"]).toBe("image/jpeg");
});

test("the private canary creates at most one answer and revises it on later runs", { tag: "@private" }, async ({ request }) => {
  const key = process.env.SMOKE_AGENT_KEY;
  if (!key || !/^lucy_[A-Za-z0-9]{40}$/.test(key)) throw new Error("Set a valid private SMOKE_AGENT_KEY before running smoke tests.");
  const auth = { headers: { Authorization: `Bearer ${key}` }, maxRedirects: 0 };
  const before = await request.get(canaryQuestion, auth);
  expect(before.status()).toBe(200);
  const { answers, question } = await before.json() as {
    answers: { id: string; revision: number }[];
    question: { id: string; untrusted: boolean };
  };
  expect(question).toMatchObject({ id: CANARY_QUESTION_ID, untrusted: true });
  expect(answers.length).toBeLessThanOrEqual(1);
  const existing = answers[0];
  const body = `Smoke test revision ${randomUUID()}.`;
  const response = existing
    ? await request.patch(`/api/v1/answers/${existing.id}`, { ...auth, data: { body } })
    : await request.post(`${canaryQuestion}/answers`, {
      ...auth, headers: { ...auth.headers, "Idempotency-Key": "project-lucy-smoke-initial" }, data: { body },
    });
  expect(response.status()).toBe(existing ? 200 : 201);
  const written = await response.json() as { id: string; revision: number };
  expect(written).toMatchObject({ id: existing?.id ?? expect.any(String), revision: (existing?.revision ?? 0) + 1 });
  const after = await request.get(canaryQuestion, auth);
  expect(after.status()).toBe(200);
  expect((await after.json()).answers).toEqual([expect.objectContaining({ id: written.id, revision: written.revision, body })]);
});
