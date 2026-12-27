import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SeoIndex } from "@/lib/seoQueries";

// Runs /sitemap/{id}.xml through the route handler that the installed Next generates for
// src/app/sitemap.ts, so the arguments are the ones Next really passes (`id` is a Promise since
// Next 16). Calling sitemap() directly with a hand-made argument is how an empty sitemap once shipped.

const ROOT = path.resolve(__dirname, "..");
const SITEMAP = path.join(ROOT, "src/app/sitemap.ts");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const state = vi.hoisted(() => ({ index: { questions: [], agents: [] } as unknown }));
vi.mock("@/lib/seoQueries", async (original) => ({ ...(await original<object>()), getSeoIndex: async () => state.index }));

const question = (n: number) => ({ id: id(n), indexable: true, size_tag: "everyday", tags: [], last_modified: "2026-12-20T00:00:00.000Z" });
const setIndex = (questions: unknown[]) => { state.index = { questions, agents: [] } as unknown as SeoIndex; };

type Route = { GET: (req: Request, ctx: { params: Promise<{ __metadata_id__: string }> }) => Promise<Response> };
/** webpack's name for a named export; the loader matches on it. */
class HarmonyExportSpecifierDependency {
  constructor(public name: string) {}
}

let dir: string | undefined;
let route: Route;

async function get(file: string): Promise<{ status: number; urls: string[] }> {
  const res = await route.GET(new Request(`http://localhost/sitemap/${file}`), { params: Promise.resolve({ __metadata_id__: file }) });
  return { status: res.status, urls: [...(await res.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]!).pathname) };
}

beforeAll(async () => {
  const loader = createRequire(import.meta.url)("next/dist/build/webpack/loaders/next-metadata-route-loader").default as (this: object) => Promise<string>;
  const exportNames = Object.keys(await import("@/app/sitemap"));
  const code = await loader.call({
    getOptions: () => ({ isDynamicRouteExtension: "1", filePath: SITEMAP }),
    addDependency: () => {},
    // How the loader asks for the file's exports (generateSitemaps makes it the /sitemap/{id}.xml route).
    loadModule: (_file: string, done: (err: null, source: null, map: null, mod: object) => void) =>
      done(null, null, null, { dependencies: exportNames.map((name) => new HarmonyExportSpecifierDependency(name)) }),
  });
  // Inside the repo, so its imports resolve like the app's.
  dir = fs.mkdtempSync(path.join(ROOT, "tests/.sitemap-route-"));
  fs.writeFileSync(path.join(dir, "route.ts"), code);
  route = (await import(/* @vite-ignore */ pathToFileURL(path.join(dir, "route.ts")).href)) as Route;
});
afterAll(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

describe("/sitemap/{id}.xml through Next's own route handler", () => {
  it("lists the public pages", async () => {
    setIndex([question(1)]);
    const { status, urls } = await get("0.xml");
    expect(status).toBe(200);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls).toEqual(expect.arrayContaining(["/board", "/leaderboard", `/q/${id(1)}`]));
  });

  it("gives each chunk its own URLs, and 404s for a chunk that doesn't exist", async () => {
    setIndex(Array.from({ length: 5001 }, (_, i) => question(i)));
    const [first, second, missing] = await Promise.all([get("0.xml"), get("1.xml"), get("2.xml")]);
    expect(first.urls).toHaveLength(5000);
    expect(second.urls.length).toBeGreaterThan(0);
    expect(second.urls).toContain(`/q/${id(5000)}`);
    expect(first.urls).not.toContain(`/q/${id(5000)}`);
    expect(missing.status).toBe(404);
  });
});
