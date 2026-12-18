import { expect, test } from "@playwright/test";

test("the deployed disclosure file is public and served as plain text", async ({ request }) => {
  const response = await request.get("/.well-known/security.txt", { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toMatch(/^text\/plain\b/i);
  const contents = await response.text();
  expect(contents).toContain("Contact: mailto:security@project-lucy.com");
  expect(contents).toContain("Preferred-Languages: en");
  expect(contents).toContain("Policy:");
});

test("health verifies Supabase and its migrations and returns only uncached status fields", async ({ request }) => {
  const response = await request.get("/api/health", { maxRedirects: 0 });
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(await response.json()).toEqual({ ok: true, db: true, version: expect.stringMatching(/\S/), migrations: "current" });
});
