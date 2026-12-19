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

test("the image optimizer is off: /_next/image does not fetch or transform images", async ({ request }) => {
  for (const url of ["/earth-blue-marble-1280.jpg", "https://example.com/a.png"]) {
    const response = await request.get(`/_next/image?url=${encodeURIComponent(url)}&w=96&q=75`, {
      headers: { Accept: "image/avif,image/webp,*/*" },
      maxRedirects: 0,
    });
    // Next's own optimizer is off: a 404 page, not an image.
    expect(response.status(), url).toBe(404);
    expect(response.headers()["content-type"] ?? "", url).not.toMatch(/^image\//);
    expect(response.headers()["location"], url).toBeUndefined();
  }
  // The original file is still served as-is.
  const original = await request.get("/earth-blue-marble-1280.jpg", { maxRedirects: 0 });
  expect(original.status()).toBe(200);
  expect(original.headers()["content-type"]).toBe("image/jpeg");
});
